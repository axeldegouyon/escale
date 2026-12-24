import { randomUUID } from 'node:crypto';
import { conflict, notFound } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type { Job } from '../../domain/job.ts';
import type { AttachmentRepository, EncryptedFileStorage } from '../../domain/ports/files.ts';
import type { CustomerRepository } from '../../domain/ports/identity.ts';
import type { Clock, JobQueue, UnitOfWork } from '../../domain/ports/platform.ts';
import type { PrivacyRepository, PrivacyRequest } from '../../domain/ports/privacy.ts';
import type { Principal } from '../../domain/principal.ts';
import type { TicketRepository } from '../../domain/ports/tickets.ts';
import type { AttachmentService } from '../files/attachment-service.ts';
import type { JobHandler } from '../jobs/job-runner.ts';
import { auditActor, SYSTEM, type AuditService } from '../tools/audit-service.ts';

export interface PrivacyOptions {
  /** Days the archive of an access request can be downloaded. */
  exportDays: number;
}

interface Dependencies {
  privacy: PrivacyRepository;
  customers: CustomerRepository;
  tickets: TicketRepository;
  attachmentRows: AttachmentRepository;
  attachments: AttachmentService;
  storage: EncryptedFileStorage;
  jobs: JobQueue;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
}

/** Answers the access and erasure requests of the host app, for one customer at a time. */
export class PrivacyService implements JobHandler {
  readonly #deps: Dependencies;
  readonly #options: PrivacyOptions;

  constructor(dependencies: Dependencies, options: PrivacyOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  /** Records a request and runs it in the background. */
  async request(
    principal: Principal,
    kind: PrivacyRequest['kind'],
    externalId: string,
  ): Promise<PrivacyRequest> {
    const { privacy, customers, jobs, audit, tx, clock } = this.#deps;
    const customer = await customers.findByExternalId(externalId);
    if (!customer) throw notFound('Customer');
    const request: PrivacyRequest = {
      id: newId(),
      kind,
      status: 'queued',
      customerId: customer.id,
      requestedByApiKeyId: principal.kind === 'api_key' ? principal.id : null,
      archiveStorageKey: null,
      archiveKeyEncrypted: null,
      archiveExpiresAt: null,
      createdAt: clock.now(),
      completedAt: null,
    };
    await tx.withinTx(async () => {
      await privacy.insert(request);
      await jobs.enqueue({ kind: 'privacy.run', payload: { requestId: request.id } });
      const target = { kind: 'customer', id: customer.id };
      await audit.record(auditActor(principal), `privacy.${kind}_requested`, target, {
        requestId: request.id,
      });
    });
    return request;
  }

  async get(id: ID): Promise<PrivacyRequest> {
    const request = await this.#deps.privacy.find(id);
    if (!request) throw notFound('Request');
    return request;
  }

  /** Reads the archive of a finished export. @throws DomainError when it is not ready or is gone. */
  async archive(principal: Principal, id: ID): Promise<Buffer> {
    const request = await this.get(id);
    const { archiveStorageKey, archiveKeyEncrypted } = request;
    if (request.kind !== 'export' || request.status !== 'done') {
      throw conflict('The archive is not ready', request.status);
    }
    const data =
      archiveStorageKey && archiveKeyEncrypted
        ? await this.#deps.storage.read(archiveStorageKey, archiveKeyEncrypted, keyContext(id))
        : null;
    if (!data) throw notFound('Archive');
    await this.#deps.audit.record(auditActor(principal), 'privacy.archive_read', {
      kind: 'privacy_request',
      id,
    });
    return data;
  }

  async handle(job: Job): Promise<void> {
    const { privacy, clock, audit } = this.#deps;
    const request = await privacy.find(job.payload['requestId'] as ID);
    if (!request || request.status === 'done') return;
    try {
      if (request.kind === 'export') await this.#export(request);
      else await this.#erase(request);
    } catch (error) {
      if (job.attempts >= job.maxAttempts) await privacy.update(request.id, { status: 'failed' });
      throw error;
    }
    await privacy.update(request.id, { status: 'done', completedAt: clock.now() });
    await audit.record(SYSTEM, `privacy.${request.kind}_done`, {
      kind: 'privacy_request',
      id: request.id,
    });
  }

  /** Deletes the archives whose time is over. @returns their number. */
  async deleteExpiredArchives(): Promise<number> {
    const { privacy, storage, clock } = this.#deps;
    const expired = await privacy.expired(clock.now());
    for (const { id, archiveStorageKey } of expired) {
      await storage.delete(archiveStorageKey!);
      await privacy.update(id, { archiveStorageKey: null, archiveKeyEncrypted: null });
    }
    return expired.length;
  }

  async #export(request: PrivacyRequest): Promise<void> {
    const { privacy, storage, clock } = this.#deps;
    const data = request.customerId ? await privacy.dataOf(request.customerId) : null;
    // The customer was erased before the export ran: there is nothing left to give
    if (!data) return;
    const archive = JSON.stringify({ exportedAt: clock.now().toISOString(), ...data }, null, 2);
    const key = `exports/${randomUUID()}.json`;
    const sealed = await storage.store(key, Buffer.from(archive), keyContext(request.id));
    await privacy.update(request.id, {
      archiveStorageKey: key,
      archiveKeyEncrypted: sealed,
      archiveExpiresAt: new Date(clock.now().getTime() + this.#options.exportDays * 86_400_000),
    });
  }

  async #erase({ customerId }: PrivacyRequest): Promise<void> {
    if (!customerId) return;
    const { privacy, attachmentRows, attachments, tickets, clock } = this.#deps;
    // The files go first: if this stops here, the next try still finds the customer
    const files = await attachmentRows.ofCustomer(customerId);
    let cursor: string | undefined;
    do {
      const page = await tickets.list({ customerId }, { limit: 100, cursor });
      for (const ticket of page.items) files.push(...(await attachmentRows.ofTicket(ticket.id)));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    const unique = new Map(files.map((file) => [file.id, file]));
    for (const file of unique.values()) await attachments.delete(file);
    await privacy.erase(customerId, clock.now());
  }
}

/** Context the key of an archive is sealed with. */
function keyContext(id: ID): string {
  return `privacy_requests.archive_key_encrypted:${id}`;
}
