import type { AgentRunSummary } from '../conversation.ts';
import type { ID } from '../ids.ts';
import type { Language } from '../language.ts';
import type { Page, PageRequest } from '../page.ts';
import type {
  Ticket,
  TicketCategory,
  TicketEvent,
  TicketMessage,
  TicketStatus,
} from '../ticket.ts';

export type InboxTab = 'waiting' | 'approvals' | 'overdue' | 'all';

export interface TicketFilter {
  tab?: InboxTab | undefined;
  customerId?: ID | undefined;
  status?: TicketStatus | undefined;
  /** An ID, or `null` for the tickets nobody has taken. */
  assigneeId?: ID | null | undefined;
  categoryId?: ID | undefined;
  topicId?: ID | undefined;
  language?: Language | undefined;
  query?: string | undefined;
}

/** A ticket with what a list shows beside it. */
export interface TicketView extends Ticket {
  categoryKey: string;
  assigneeName: string | null;
  customerName: string | null;
  customerEmail: string | null;
  pendingApprovals: number;
}

export interface SavedReply {
  id: ID;
  title: string;
  body: string;
  language: Language;
  updatedAt: Date;
}

export type NewTicket = Pick<
  Ticket,
  | 'id'
  | 'customerId'
  | 'categoryId'
  | 'status'
  | 'subject'
  | 'language'
  | 'channel'
  | 'topicId'
  | 'summary'
  | 'handoverReason'
  | 'previousTicketId'
  | 'lastReplyBy'
  | 'waitingSince'
>;

export interface TicketRepository {
  insert(ticket: NewTicket, now: Date): Promise<void>;
  find(id: ID): Promise<TicketView | null>;
  findByNumber(number: number): Promise<TicketView | null>;
  /** Reads the row and keeps it locked until the end of the transaction. */
  lock(id: ID): Promise<Ticket | null>;
  update(id: ID, changes: Partial<Ticket>, now: Date): Promise<void>;
  list(filter: TicketFilter, page: PageRequest): Promise<Page<TicketView>>;
  /** Tickets a person solved since a date, for what their answers can teach. */
  solvedByStaff(since: Date, limit: number): Promise<TicketView[]>;
  counts(): Promise<Record<'waiting' | 'approvals' | 'overdue', number>>;
  delete(id: ID): Promise<void>;

  messages(ticketId: ID, visibility: 'public' | 'all'): Promise<TicketMessage[]>;
  findMessage(id: ID): Promise<TicketMessage | null>;
  insertMessage(message: Omit<TicketMessage, 'authorName'>): Promise<void>;
  updateMessage(id: ID, changes: Partial<TicketMessage>): Promise<void>;
  deleteMessage(id: ID): Promise<void>;
  events(ticketId: ID): Promise<TicketEvent[]>;
  insertEvent(event: TicketEvent): Promise<void>;
  /** Moves the messages, files and actions of a ticket to another one. */
  moveContent(from: ID, to: ID): Promise<void>;

  runs(ticketId: ID): Promise<AgentRunSummary[]>;
  saveRun(ticketId: ID, run: AgentRunSummary): Promise<void>;
  findRunTicket(runId: ID): Promise<ID | null>;

  categories(): Promise<TicketCategory[]>;
  findCategory(id: ID): Promise<TicketCategory | null>;
  insertCategory(category: TicketCategory, now: Date): Promise<void>;
  updateCategory(id: ID, changes: Partial<TicketCategory>): Promise<void>;

  savedReplies(): Promise<SavedReply[]>;
  saveReply(reply: SavedReply, staffId: ID | null): Promise<void>;
  deleteReply(id: ID): Promise<boolean>;

  /** Stores a rating, or replaces the one given before on the same answer or ticket. */
  saveRating(rating: {
    id: ID;
    customerId: ID;
    messageId: ID | null;
    ticketId: ID | null;
    helpful: boolean;
    comment: string | null;
    createdAt: Date;
  }): Promise<void>;
  rating(ticketId: ID): Promise<{ helpful: boolean; comment: string | null } | null>;
}
