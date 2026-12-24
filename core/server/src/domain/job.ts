import type { ID } from './ids.ts';

export const JOB_KINDS = [
  'email.event',
  'email.send',
  'email.ticket_reply',
  'webhook.event',
  'webhook.deliver',
  'action.expire',
  'ticket.autosolve',
  'ticket.close',
  'ticket.overdue',
  'agent.ticket',
  'attachment.expire',
  'knowledge.embed',
  'knowledge.reindex',
  'privacy.run',
  'nightly',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/** Background work. Its payload holds IDs, never personal data. */
export interface Job {
  id: ID;
  kind: JobKind;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
}

export interface NewJob {
  kind: JobKind;
  payload: Record<string, unknown>;
  runAt?: Date;
  maxAttempts?: number;
  /** At most one queued job has a given key; a second one is dropped. */
  dedupeKey?: string;
}

/** Seconds before the next try: exponential, with a ceiling. */
export function retryDelay(kind: JobKind, attempts: number): number {
  const [base, ceiling] = kind === 'webhook.deliver' ? [30, 3 * 3600] : [10, 3600];
  return Math.min(base * 2 ** Math.max(0, attempts - 1), ceiling);
}

/** Tries that cover 24 hours of webhook retries with {@link retryDelay}. */
export const WEBHOOK_MAX_ATTEMPTS = 17;
export const DEFAULT_MAX_ATTEMPTS = 6;
