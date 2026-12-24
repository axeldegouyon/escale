import type { ID } from '../ids.ts';

export interface PrivacyRequest {
  id: ID;
  kind: 'export' | 'erasure';
  status: 'queued' | 'done' | 'failed';
  customerId: ID | null;
  requestedByApiKeyId: ID | null;
  archiveStorageKey: string | null;
  archiveKeyEncrypted: Buffer | null;
  archiveExpiresAt: Date | null;
  createdAt: Date;
  completedAt: Date | null;
}

/** Everything Escale holds about a customer, as rows ready for JSON. */
export interface CustomerData {
  customer: Record<string, unknown>;
  tickets: Record<string, unknown>[];
  messages: Record<string, unknown>[];
  ticketEvents: Record<string, unknown>[];
  actions: Record<string, unknown>[];
  toolCalls: Record<string, unknown>[];
  files: Record<string, unknown>[];
  ratings: Record<string, unknown>[];
  emails: Record<string, unknown>[];
}

export interface PrivacyRepository {
  insert(request: PrivacyRequest): Promise<void>;
  find(id: ID): Promise<PrivacyRequest | null>;
  update(id: ID, changes: Partial<PrivacyRequest>): Promise<void>;
  /** Archives whose time is over. */
  expired(now: Date): Promise<PrivacyRequest[]>;
  /** Reads what is kept about a customer; internal notes about them included. */
  dataOf(customerId: ID): Promise<CustomerData | null>;
  /** Deletes the customer and the content of their tickets, which keep their dates and category. */
  erase(customerId: ID, now: Date): Promise<void>;
}

export interface RetentionRepository {
  /** Tickets solved or closed before a date, with a limit so that one run never holds the database. */
  ticketsOverBefore(date: Date, limit: number): Promise<ID[]>;
  /** Deletes what is only useful for a while. @returns the number of rows, by table. */
  deleteOld(limits: {
    /** Runs, finished actions, jobs, deliveries and emails older than this date go. */
    before: Date;
    now: Date;
  }): Promise<Record<string, number>>;
}
