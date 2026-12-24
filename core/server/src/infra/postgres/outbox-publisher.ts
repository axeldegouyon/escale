import {
  EMAIL_EVENTS,
  INBOX_CHANNEL,
  ticketChannel,
  WEBHOOK_EVENTS,
  type DomainEvent,
} from '../../domain/events.ts';
import type { EventPublisher, JobQueue, RealtimeBroker } from '../../domain/ports/platform.ts';

const FOR_WEBHOOKS: ReadonlySet<string> = new Set(WEBHOOK_EVENTS);
const FOR_EMAILS: ReadonlySet<string> = new Set(EMAIL_EVENTS);

/**
 * Writes the follow-up work of events in the caller's transaction.
 * Emails and webhooks are two jobs, so a retry of one never repeats the other.
 */
export class PgOutboxPublisher implements EventPublisher {
  readonly #jobs: JobQueue;
  readonly #broker: RealtimeBroker;

  constructor(jobs: JobQueue, broker: RealtimeBroker) {
    this.#jobs = jobs;
    this.#broker = broker;
  }

  async publish(events: readonly DomainEvent[]): Promise<void> {
    for (const { name, occurredAt, data } of events) {
      const payload = { name, occurredAt: occurredAt.toISOString(), data };
      if (FOR_EMAILS.has(name)) await this.#jobs.enqueue({ kind: 'email.event', payload });
      if (FOR_WEBHOOKS.has(name)) await this.#jobs.enqueue({ kind: 'webhook.event', payload });
      if (data.ticketId) {
        const update = { event: name, ticketId: data.ticketId };
        await this.#broker.notify(ticketChannel(data.ticketId), update);
        await this.#broker.notify(INBOX_CHANNEL, update);
      }
    }
  }
}

/** Reads an event back from the payload of its job. */
export function eventOf(payload: Record<string, unknown>): DomainEvent {
  return {
    name: payload['name'] as DomainEvent['name'],
    occurredAt: new Date(payload['occurredAt'] as string),
    data: payload['data'] as DomainEvent['data'],
  };
}
