import type { ID } from './ids.ts';

/** Events the host app can receive through webhooks. */
export const WEBHOOK_EVENTS = [
  'conversation.resolved',
  'handover.requested',
  'ticket.created',
  'ticket.solved',
  'ticket.overdue',
  'action.executed',
  'action.rejected',
  'email.sent',
] as const;
export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number];

export type EventName =
  | WebhookEventName
  | 'ticket.replied'
  | 'ticket.updated'
  | 'ticket.autosolved'
  | 'action.awaiting_approval'
  | 'budget.reached';

/** Events that someone may get an email about. */
export const EMAIL_EVENTS = [
  'ticket.created',
  'ticket.replied',
  'ticket.autosolved',
  'ticket.overdue',
  'handover.requested',
  'action.awaiting_approval',
  'budget.reached',
] as const satisfies readonly EventName[];

/** Something that happened, described by IDs, names and statuses, never by content. */
export interface DomainEvent {
  readonly name: EventName;
  readonly occurredAt: Date;
  readonly data: {
    ticketId?: ID;
    messageId?: ID;
    actionId?: ID;
    customerId?: ID;
    assigneeId?: ID;
    emailId?: ID;
    toolName?: string;
    status?: string;
    authorKind?: string;
    ticketNumber?: string;
  };
}

/** Channel of the live updates of one ticket. */
export const ticketChannel = (ticketId: ID): string => `ticket:${ticketId}`;
/** Channel of the live updates of the staff inbox. */
export const INBOX_CHANNEL = 'inbox';
