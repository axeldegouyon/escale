import { createHmac, randomBytes } from 'node:crypto';
import { invalid, notFound } from '../../domain/errors.ts';
import { WEBHOOK_EVENTS, type DomainEvent, type WebhookEventName } from '../../domain/events.ts';
import { newId, type ID } from '../../domain/ids.ts';
import { WEBHOOK_MAX_ATTEMPTS, type Job } from '../../domain/job.ts';
import type { Page, PageRequest } from '../../domain/page.ts';
import type {
  WebhookDelivery,
  WebhookEndpoint,
  WebhookRepository,
  WebhookSender,
} from '../../domain/ports/communication.ts';
import type { Clock, JobQueue, SecretBox, UnitOfWork } from '../../domain/ports/platform.ts';
import type { JobHandler } from '../jobs/job-runner.ts';
import type { AuditActor, AuditService } from '../tools/audit-service.ts';

interface Dependencies {
  webhooks: WebhookRepository;
  sender: WebhookSender;
  jobs: JobQueue;
  box: SecretBox;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
}

/**
 * Signs the body of a webhook.
 * The time is part of what is signed, so an old request cannot be sent again.
 */
export function signWebhook(secret: string, body: string, time: Date): string {
  const seconds = Math.floor(time.getTime() / 1000);
  const signature = createHmac('sha256', secret).update(`${seconds}.${body}`).digest('hex');
  return `t=${seconds},v1=${signature}`;
}

/** Tells the host app what happened, through signed requests retried for a day. */
export class WebhookService implements JobHandler {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  list(): Promise<WebhookEndpoint[]> {
    return this.#deps.webhooks.endpoints();
  }

  /** Saves a new endpoint. Its signing secret is shown once. */
  async create(
    actor: AuditActor,
    input: { url: string; events: string[] },
  ): Promise<{ endpoint: WebhookEndpoint; secret: string }> {
    const { webhooks, box, audit, clock } = this.#deps;
    const id = newId();
    const secret = `whsec_${randomBytes(32).toString('base64url')}`;
    const now = clock.now();
    const endpoint: WebhookEndpoint = {
      id,
      url: assertUrl(input.url),
      events: assertEvents(input.events),
      secretEncrypted: box.seal(secret, secretContext(id)),
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    await webhooks.insertEndpoint(endpoint, actor.kind === 'staff' ? actor.id : null);
    await audit.record(actor, 'webhook.created', { kind: 'webhook', id }, { url: endpoint.url });
    return { endpoint, secret };
  }

  async update(
    actor: AuditActor,
    id: ID,
    input: { url?: string; events?: string[]; active?: boolean },
  ): Promise<WebhookEndpoint> {
    const { webhooks, audit, clock } = this.#deps;
    await this.#endpoint(id);
    const changes = {
      ...(input.url === undefined ? {} : { url: assertUrl(input.url) }),
      ...(input.events === undefined ? {} : { events: assertEvents(input.events) }),
      ...(input.active === undefined ? {} : { active: input.active }),
    };
    await webhooks.updateEndpoint(id, changes, clock.now());
    await audit.record(actor, 'webhook.updated', { kind: 'webhook', id }, changes);
    return this.#endpoint(id);
  }

  async delete(actor: AuditActor, id: ID): Promise<void> {
    await this.#endpoint(id);
    await this.#deps.webhooks.deleteEndpoint(id);
    await this.#deps.audit.record(actor, 'webhook.deleted', { kind: 'webhook', id });
  }

  /** Sends an event without meaning, to check the endpoint and its signature check. */
  async sendTest(id: ID): Promise<WebhookDelivery> {
    const endpoint = await this.#endpoint(id);
    return this.#deps.tx.withinTx(() => this.#queue(endpoint, 'test', this.#deps.clock.now(), {}));
  }

  async deliveries(id: ID, page: PageRequest): Promise<Page<WebhookDelivery>> {
    await this.#endpoint(id);
    return this.#deps.webhooks.deliveries(id, page);
  }

  async handle(job: Job): Promise<void> {
    if (job.kind === 'webhook.deliver') return this.#deliver(job);
    const name = job.payload['name'] as DomainEvent['name'];
    const occurredAt = new Date(job.payload['occurredAt'] as string);
    const data = job.payload['data'] as DomainEvent['data'];
    await this.#deps.tx.withinTx(async () => {
      for (const endpoint of await this.list()) {
        if (!endpoint.active || !endpoint.events.some((event) => event === name)) continue;
        await this.#queue(endpoint, name, occurredAt, data);
      }
    });
  }

  async #queue(
    endpoint: WebhookEndpoint,
    event: string,
    occurredAt: Date,
    data: Record<string, unknown>,
  ): Promise<WebhookDelivery> {
    const id = newId();
    const delivery: WebhookDelivery = {
      id,
      endpointId: endpoint.id,
      event,
      // The ID stays the same for every try, so the host can ignore a second one
      payload: { id, event, occurredAt: occurredAt.toISOString(), data },
      status: 'queued',
      attempts: 0,
      lastStatusCode: null,
      lastError: null,
      createdAt: this.#deps.clock.now(),
      deliveredAt: null,
    };
    await this.#deps.webhooks.insertDelivery(delivery);
    await this.#deps.jobs.enqueue({
      kind: 'webhook.deliver',
      payload: { deliveryId: id },
      maxAttempts: WEBHOOK_MAX_ATTEMPTS,
    });
    return delivery;
  }

  async #deliver(job: Job): Promise<void> {
    const { webhooks, sender, box, clock } = this.#deps;
    const delivery = await webhooks.findDelivery(job.payload['deliveryId'] as ID);
    const endpoint = delivery ? await webhooks.findEndpoint(delivery.endpointId) : null;
    if (!delivery || !endpoint || delivery.status !== 'queued') return;
    if (!endpoint.active) {
      await webhooks.updateDelivery(delivery.id, {
        status: 'failed',
        lastError: 'The endpoint is turned off',
      });
      return;
    }
    const body = JSON.stringify(delivery.payload);
    const secret = box.open(endpoint.secretEncrypted, secretContext(endpoint.id)).toString();
    let status: number | null = null;
    let problem: string | null = null;
    try {
      status = await sender.send(
        endpoint.url,
        {
          'content-type': 'application/json',
          'user-agent': 'Escale',
          'escale-event': delivery.event,
          'escale-signature': signWebhook(secret, body, clock.now()),
        },
        body,
      );
      if (status < 200 || status >= 300) problem = `The endpoint answered ${status}`;
    } catch (error) {
      problem = (error as Error).message.slice(0, 200);
    }
    const last = job.attempts >= job.maxAttempts;
    await webhooks.updateDelivery(delivery.id, {
      attempts: job.attempts,
      lastStatusCode: status,
      lastError: problem,
      ...(problem === null ? { status: 'delivered' as const, deliveredAt: clock.now() } : {}),
      ...(problem !== null && last ? { status: 'failed' as const } : {}),
    });
    if (problem !== null) throw new Error(problem);
  }

  async #endpoint(id: ID): Promise<WebhookEndpoint> {
    const endpoint = await this.#deps.webhooks.findEndpoint(id);
    if (!endpoint) throw notFound('Webhook');
    return endpoint;
  }
}

/** Context the secret of an endpoint is sealed with. */
function secretContext(id: ID): string {
  return `webhook_endpoints.secret_encrypted:${id}`;
}

function assertUrl(value: string): string {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw invalid('url', 'An HTTP or HTTPS address without credentials is needed');
  }
  return url.href;
}

function assertEvents(events: string[]): WebhookEventName[] {
  const known = new Set(events);
  const chosen = WEBHOOK_EVENTS.filter((event) => known.has(event));
  if (chosen.length === 0 || chosen.length < known.size) {
    throw invalid('events', `Choose among: ${WEBHOOK_EVENTS.join(', ')}`);
  }
  return chosen;
}
