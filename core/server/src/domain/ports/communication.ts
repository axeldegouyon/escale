import type { WebhookEventName } from '../events.ts';
import type { ID } from '../ids.ts';
import type { Language } from '../language.ts';
import type { Page, PageRequest } from '../page.ts';
import type { EmailDnsCheck, EmailSettings } from '../settings.ts';

export const EMAIL_KINDS = [
  'ticket_reply',
  'ticket_autosolved',
  'staff_new_ticket',
  'staff_handover',
  'staff_approval',
  'staff_overdue',
  'contact',
  'budget',
  'tool',
  'test',
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

/** One email in the log. Its content is written when it is sent, and never kept. */
export interface EmailMessage {
  id: ID;
  kind: EmailKind;
  status: 'queued' | 'sent' | 'failed';
  recipientCustomerId: ID | null;
  recipientStaffId: ID | null;
  recipientAddress: string | null;
  language: Language;
  ticketId: ID | null;
  pendingActionId: ID | null;
  contactRequestId: ID | null;
  attempts: number;
  providerMessageId: string | null;
  lastError: string | null;
  createdAt: Date;
  sentAt: Date | null;
  failedAt: Date | null;
}

export interface ContactRequest {
  id: ID;
  email: string;
  language: Language;
  message: string;
  createdAt: Date;
}

export interface EmailRepository {
  insert(email: EmailMessage): Promise<void>;
  find(id: ID): Promise<EmailMessage | null>;
  update(id: ID, changes: Partial<EmailMessage>): Promise<void>;
  list(
    filter: { status?: EmailMessage['status'] | undefined; ticketId?: ID | undefined },
    page: PageRequest,
  ): Promise<Page<EmailMessage>>;
  /** Emails the agents sent to a person since a time. */
  countFromTool(to: { customerId: ID } | { staffId: ID }, since: Date): Promise<number>;
  insertContact(contact: ContactRequest): Promise<void>;
  findContact(id: ID): Promise<ContactRequest | null>;
  /** Deletes a message left by a visitor once no email has to carry it any more. */
  deleteDeliveredContact(id: ID): Promise<void>;
  countContacts(email: string, since: Date): Promise<number>;
}

export interface OutgoingEmail {
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailSender {
  /**
   * Sends one email from the no-reply address.
   * @returns the ID the mail server gave it.
   * @throws Error when no server is set or it refuses the email.
   */
  send(settings: EmailSettings, email: OutgoingEmail): Promise<string>;
}

export interface EmailDnsChecker {
  check(domain: string, dkimSelector: string | undefined): Promise<EmailDnsCheck>;
}

export interface WebhookEndpoint {
  id: ID;
  url: string;
  secretEncrypted: Buffer;
  events: WebhookEventName[];
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookDelivery {
  id: ID;
  endpointId: ID;
  event: string;
  payload: Record<string, unknown>;
  status: 'queued' | 'delivered' | 'failed';
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  createdAt: Date;
  deliveredAt: Date | null;
}

export interface WebhookRepository {
  endpoints(): Promise<WebhookEndpoint[]>;
  findEndpoint(id: ID): Promise<WebhookEndpoint | null>;
  insertEndpoint(endpoint: WebhookEndpoint, staffId: ID | null): Promise<void>;
  updateEndpoint(id: ID, changes: Partial<WebhookEndpoint>, now: Date): Promise<void>;
  deleteEndpoint(id: ID): Promise<void>;
  insertDelivery(delivery: WebhookDelivery): Promise<void>;
  findDelivery(id: ID): Promise<WebhookDelivery | null>;
  updateDelivery(id: ID, changes: Partial<WebhookDelivery>): Promise<void>;
  deliveries(endpointId: ID, page: PageRequest): Promise<Page<WebhookDelivery>>;
}

export interface WebhookSender {
  /** @returns the HTTP status of the endpoint. @throws Error when it cannot be reached. */
  send(url: string, headers: Record<string, string>, body: string): Promise<number>;
}
