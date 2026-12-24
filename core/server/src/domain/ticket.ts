import type { ID } from './ids.ts';
import type { Language, Localized } from './language.ts';

export const TICKET_STATUSES = ['open', 'waiting_for_customer', 'solved', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const AUTHOR_KINDS = ['customer', 'support', 'ai_agent'] as const;
export type AuthorKind = (typeof AUTHOR_KINDS)[number];

export type ActorKind = 'customer' | 'staff' | 'agent' | 'system' | 'api_key';

export interface Actor {
  kind: ActorKind;
  id: ID | null;
}

export const SYSTEM_ACTOR: Actor = { kind: 'system', id: null };

export type MessageVisibility = 'public' | 'internal';
export type MessageOrigin = 'chat' | 'reply' | 'note' | 'draft' | 'system';

export interface TicketMessage {
  id: ID;
  ticketId: ID;
  authorKind: AuthorKind;
  authorStaffId: ID | null;
  authorName?: string | null;
  visibility: MessageVisibility;
  origin: MessageOrigin;
  body: string;
  runId: ID | null;
  aiSources: AnswerSource[] | null;
  createdAt: Date;
}

export interface AnswerSource {
  documentId: ID;
  title: string;
  url?: string | null;
}

export type TicketEventKind =
  | 'created'
  | 'status_changed'
  | 'assigned'
  | 'merged'
  | 'handover'
  | 'overdue'
  | 'action_proposed'
  | 'action_executed'
  | 'action_rejected'
  | 'action_failed'
  | 'rated';

export interface TicketEvent {
  id: ID;
  ticketId: ID;
  kind: TicketEventKind;
  actorKind: ActorKind;
  actorStaffId: ID | null;
  actorApiKeyId: ID | null;
  data: Record<string, unknown>;
  createdAt: Date;
}

export interface TicketCategory {
  id: ID;
  key: string;
  labels: Localized;
  sensitive: boolean;
  agentHint: string | null;
  position: number;
  active: boolean;
}

/** A customer's problem followed by support. */
export interface Ticket {
  id: ID;
  number: number;
  customerId: ID | null;
  categoryId: ID;
  status: TicketStatus;
  subject: string | null;
  language: Language;
  channel: 'chat' | 'form' | 'api';
  assigneeId: ID | null;
  topicId: ID | null;
  summary: string | null;
  handoverReason: string | null;
  previousTicketId: ID | null;
  mergedIntoId: ID | null;
  lastReplyBy: AuthorKind | null;
  waitingSince: Date | null;
  firstResponseAt: Date | null;
  overdueAlertedAt: Date | null;
  solvedAt: Date | null;
  solvedBy: 'agent' | 'staff' | 'customer' | 'system' | null;
  closedAt: Date | null;
  erasedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ['waiting_for_customer', 'solved'],
  waiting_for_customer: ['open', 'solved'],
  solved: ['open', 'closed'],
  closed: [],
};

/** Tells whether an actor may move a ticket to a status, whatever the screen or the agent asks. */
export function canMoveTo(from: TicketStatus, to: TicketStatus, actor: ActorKind): boolean {
  if (!TRANSITIONS[from].includes(to)) return false;
  if (actor === 'customer') return to === 'open' || to === 'solved';
  if (actor === 'agent') return to !== 'closed';
  return true;
}

/** Tells whether a solved ticket can still be reopened. */
export function canReopen(ticket: Ticket, reopenDays: number, now: Date): boolean {
  if (ticket.status !== 'solved' || !ticket.solvedAt) return false;
  return now.getTime() - ticket.solvedAt.getTime() <= reopenDays * 86_400_000;
}

/** Writes a ticket number for people, such as ESC-1042. */
export function ticketLabel(prefix: string, number: number): string {
  return `${prefix}-${number}`;
}
