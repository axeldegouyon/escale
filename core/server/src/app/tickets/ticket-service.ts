import { conflict, forbidden, invalid, notFound } from '../../domain/errors.ts';
import type { AgentRunSummary } from '../../domain/conversation.ts';
import type { EventName } from '../../domain/events.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type { Page, PageRequest } from '../../domain/page.ts';
import type { Customer } from '../../domain/ports/identity.ts';
import type { CounterRepository } from '../../domain/ports/admin.ts';
import type { StaffRepository } from '../../domain/ports/identity.ts';
import type { Clock, EventPublisher, JobQueue, UnitOfWork } from '../../domain/ports/platform.ts';
import type {
  SavedReply,
  TicketFilter,
  TicketRepository,
  TicketView,
} from '../../domain/ports/tickets.ts';
import type { ApiKeyPrincipal, CustomerPrincipal, StaffPrincipal } from '../../domain/principal.ts';
import {
  canMoveTo,
  canReopen,
  SYSTEM_ACTOR,
  ticketLabel,
  type Actor,
  type AnswerSource,
  type Ticket,
  type TicketCategory,
  type TicketEvent,
  type TicketEventKind,
  type TicketMessage,
  type TicketStatus,
} from '../../domain/ticket.ts';
import type { Attachment } from '../../domain/attachment.ts';
import type { SettingsReader } from '../admin/settings-reader.ts';
import type { AttachmentService } from '../files/attachment-service.ts';
import { auditActor, type AuditService } from '../tools/audit-service.ts';

export type TicketReader = CustomerPrincipal | StaffPrincipal | ApiKeyPrincipal;

export interface TranscriptMessage {
  author: 'customer' | 'ai_agent';
  body: string;
  at: Date;
  runId?: ID | null;
  sources?: AnswerSource[] | null;
}

export interface NewTicketInput {
  customer: Pick<Customer, 'id' | 'language'>;
  /** Key of the category; an unknown one falls back to "other". */
  category: string;
  subject: string;
  /** First message of the customer, when they wrote one. */
  description?: string | undefined;
  channel: Ticket['channel'];
  actor: Actor;
  language?: string | undefined;
  summary?: string | undefined;
  handoverReason?: string | undefined;
  topicId?: ID | null | undefined;
  transcript?: TranscriptMessage[] | undefined;
  runs?: AgentRunSummary[] | undefined;
  attachmentIds?: ID[] | undefined;
  previousTicketId?: ID | undefined;
}

export interface TicketDetails {
  ticket: TicketView;
  label: string;
  messages: TicketMessage[];
  attachments: Attachment[];
  events: TicketEvent[];
  rating: { helpful: boolean; comment: string | null } | null;
  runs: AgentRunSummary[];
}

type MessageInput = Partial<TicketMessage> & Pick<TicketMessage, 'authorKind' | 'origin' | 'body'>;

/** Events of a ticket the customer may see: the others describe the work of the staff. */
const PUBLIC_EVENTS: ReadonlySet<TicketEventKind> = new Set([
  'created',
  'status_changed',
  'merged',
  'handover',
  'action_executed',
  'action_rejected',
  'action_failed',
  'rated',
]);

interface Dependencies {
  tickets: TicketRepository;
  staff: StaffRepository;
  attachments: AttachmentService;
  settings: SettingsReader;
  counters: CounterRepository;
  events: EventPublisher;
  jobs: JobQueue;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
}

/** Follows the problems of customers: one lifecycle for every screen, email, agent and webhook. */
export class TicketService {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  /** Creates a ticket that waits for support, with the conversation it comes from. */
  async create(input: NewTicketInput): Promise<TicketView> {
    const { tickets, tx, clock, attachments, counters } = this.#deps;
    const { customer, actor } = input;
    const now = clock.now();
    const id = newId();
    const category = await this.#category(input);
    return tx.withinTx(async () => {
      await tickets.insert(
        {
          id,
          customerId: customer.id,
          categoryId: category.id,
          status: 'open',
          subject: input.subject.slice(0, 200),
          language: input.language ?? customer.language,
          channel: input.channel,
          topicId: input.topicId ?? null,
          summary: input.summary?.slice(0, 5_000) ?? null,
          handoverReason: input.handoverReason?.slice(0, 500) ?? null,
          previousTicketId: input.previousTicketId ?? null,
          lastReplyBy: 'customer',
          waitingSince: now,
        },
        now,
      );
      await this.addTranscript(id, input.transcript ?? [], input.runs ?? []);
      let messageId: ID | null = null;
      if (input.description) {
        messageId = await this.#addMessage(id, {
          authorKind: 'customer',
          origin: 'reply',
          body: input.description,
        });
      }
      const files = input.attachmentIds ?? [];
      await attachments.attach({ customerId: customer.id }, files, id, messageId);
      await this.addEvent(id, 'created', actor, { channel: input.channel });
      if (input.handoverReason) {
        await this.addEvent(id, 'handover', actor, { reason: input.handoverReason });
      }
      await this.#publish('ticket.created', id, { customerId: customer.id });
      if (input.handoverReason) {
        await this.#publish('handover.requested', id, { customerId: customer.id });
      }
      await this.#watchOverdue(id, now);
      // A chat has already had its agent; the other tickets get an answer or a draft
      if (input.channel !== 'chat' && !input.handoverReason) await this.#askAgent(id);
      await counters.add('tickets_created', `channel:${input.channel}`);
      return (await tickets.find(id))!;
    });
  }

  /** Stores the messages and the runs of a conversation on a ticket. */
  async addTranscript(
    ticketId: ID,
    messages: TranscriptMessage[],
    runs: AgentRunSummary[],
  ): Promise<void> {
    const { tickets } = this.#deps;
    await tickets.saveRuns(ticketId, runs);
    const saved = new Set(runs.map((run) => run.id));
    await tickets.insertMessages(
      messages.map((message) =>
        this.#message(ticketId, {
          authorKind: message.author,
          origin: 'chat',
          body: message.body,
          createdAt: message.at,
          runId: message.runId && saved.has(message.runId) ? message.runId : null,
          aiSources: message.sources ?? null,
        }),
      ),
    );
  }

  /**
   * Finds a ticket for a reader. A merged ticket leads to the one that replaced it.
   * @throws DomainError when it does not exist or belongs to another customer.
   */
  async find(reader: TicketReader, id: ID): Promise<TicketView> {
    let ticket = await this.#deps.tickets.find(id);
    for (let hops = 0; ticket?.mergedIntoId && hops < 10; hops += 1) {
      ticket = await this.#deps.tickets.find(ticket.mergedIntoId);
    }
    if (!ticket || ticket.erasedAt) throw notFound('Ticket');
    if (reader.kind === 'customer' && ticket.customerId !== reader.id) throw notFound('Ticket');
    return ticket;
  }

  /** Finds a ticket by its number, with or without its prefix. */
  async findByNumber(reader: TicketReader, number: string): Promise<TicketView> {
    const digits = /(\d{1,12})$/.exec(number.trim())?.[1];
    const ticket = digits ? await this.#deps.tickets.findByNumber(Number(digits)) : null;
    if (!ticket) throw notFound('Ticket');
    return this.find(reader, ticket.id);
  }

  /** Reads a ticket with its history. The customer never gets the notes nor the agent trace. */
  async details(reader: TicketReader, id: ID): Promise<TicketDetails> {
    const { tickets, attachments } = this.#deps;
    const ticket = await this.find(reader, id);
    const isCustomer = reader.kind === 'customer';
    const [messages, events, rating, runs, label] = await Promise.all([
      tickets.messages(ticket.id, isCustomer ? 'public' : 'all'),
      tickets.events(ticket.id),
      tickets.rating(ticket.id),
      isCustomer ? [] : tickets.runs(ticket.id),
      this.labelOf(ticket),
    ]);
    const visible = new Set(messages.map((message) => message.id));
    return {
      ticket,
      label,
      messages,
      attachments: await attachments.ofTicket(ticket.id, visible, !isCustomer),
      events: isCustomer ? events.filter((event) => PUBLIC_EVENTS.has(event.kind)) : events,
      rating,
      runs,
    };
  }

  list(reader: TicketReader, filter: TicketFilter, page: PageRequest): Promise<Page<TicketView>> {
    const own = reader.kind === 'customer' ? { customerId: reader.id } : {};
    return this.#deps.tickets.list({ ...filter, ...own }, page);
  }

  counts(): Promise<Record<'waiting' | 'approvals' | 'overdue', number>> {
    return this.#deps.tickets.counts();
  }

  /** Writes the number of a ticket for people. */
  async labelOf(ticket: Pick<Ticket, 'number'>): Promise<string> {
    return ticketLabel((await this.#deps.settings.current()).ticketNumberPrefix, ticket.number);
  }

  /** Adds a customer's message. The ticket then waits for support again. */
  async replyAsCustomer(
    customer: CustomerPrincipal,
    id: ID,
    body: string,
    attachmentIds: ID[] = [],
    origin: 'reply' | 'chat' = 'reply',
  ): Promise<TicketMessage> {
    const { tickets, tx, clock, attachments, settings } = this.#deps;
    const found = await this.find(customer, id);
    return tx.withinTx(async () => {
      const ticket = (await tickets.lock(found.id))!;
      const now = clock.now();
      if (ticket.status === 'closed') throw conflict('This ticket is closed', 'closed');
      if (ticket.status === 'solved') {
        const { ticketReopenDays } = await settings.current();
        if (!canReopen(ticket, ticketReopenDays, now)) {
          throw conflict('This ticket can no longer be reopened', 'closed');
        }
      }
      const messageId = await this.#addMessage(ticket.id, {
        authorKind: 'customer',
        origin,
        body,
      });
      await attachments.attach({ customerId: customer.id }, attachmentIds, ticket.id, messageId);
      const actor: Actor = { kind: 'customer', id: null };
      if (ticket.status !== 'open') await this.#move(ticket, 'open', actor, now);
      await tickets.update(ticket.id, { lastReplyBy: 'customer' }, now);
      await this.#publish('ticket.replied', ticket.id, { messageId, authorKind: 'customer' });
      if (origin === 'reply') await this.#askAgent(ticket.id);
      return (await tickets.findMessage(messageId))!;
    });
  }

  /** Adds a reply or an internal note of a staff member. */
  async replyAsStaff(
    staff: StaffPrincipal,
    id: ID,
    input: { body: string; internal?: boolean | undefined; attachmentIds?: ID[] | undefined },
  ): Promise<TicketMessage> {
    const { tickets, tx, attachments } = this.#deps;
    const found = await this.find(staff, id);
    return tx.withinTx(async () => {
      const ticket = (await tickets.lock(found.id))!;
      if (!input.internal && ticket.status === 'closed') {
        throw conflict('This ticket is closed', 'closed');
      }
      const messageId = await this.#addMessage(ticket.id, {
        authorKind: 'support',
        authorStaffId: staff.id,
        visibility: input.internal ? 'internal' : 'public',
        origin: input.internal ? 'note' : 'reply',
        body: input.body,
      });
      await attachments.attach(
        { staffId: staff.id },
        input.attachmentIds ?? [],
        ticket.id,
        messageId,
      );
      if (input.internal) await this.#publish('ticket.updated', ticket.id);
      else await this.#answered(ticket, messageId, 'support', { kind: 'staff', id: staff.id });
      return (await tickets.findMessage(messageId))!;
    });
  }

  /** Adds an answer of the agent on a ticket, public or as a draft for the staff. */
  async replyAsAgent(
    ticketId: ID,
    input: { body: string; runId: ID; sources: AnswerSource[]; draft: boolean },
  ): Promise<TicketMessage> {
    const { tickets, tx } = this.#deps;
    return tx.withinTx(async () => {
      const ticket = await tickets.lock(ticketId);
      if (!ticket) throw notFound('Ticket');
      const messageId = await this.#addMessage(ticketId, {
        authorKind: 'ai_agent',
        visibility: input.draft ? 'internal' : 'public',
        origin: input.draft ? 'draft' : 'reply',
        body: input.body,
        runId: input.runId,
        aiSources: input.sources,
      });
      if (input.draft) await this.#publish('ticket.updated', ticketId);
      else await this.#answered(ticket, messageId, 'ai_agent', { kind: 'agent', id: null });
      return (await tickets.findMessage(messageId))!;
    });
  }

  /** Sends a draft of the agent, as a person edited it. */
  async sendDraft(
    staff: StaffPrincipal,
    id: ID,
    messageId: ID,
    body: string,
  ): Promise<TicketMessage> {
    const { tickets, tx } = this.#deps;
    const found = await this.find(staff, id);
    return tx.withinTx(async () => {
      const ticket = (await tickets.lock(found.id))!;
      const draft = await this.#draft(ticket.id, messageId);
      if (ticket.status === 'closed') throw conflict('This ticket is closed', 'closed');
      // A text a person changed is theirs; an unchanged one stays labelled as AI
      const edited = body.trim() !== draft.body.trim();
      await tickets.updateMessage(draft.id, {
        body,
        visibility: 'public',
        origin: 'reply',
        authorKind: edited ? 'support' : 'ai_agent',
        authorStaffId: staff.id,
        createdAt: this.#deps.clock.now(),
      });
      const author = edited ? 'support' : 'ai_agent';
      await this.#answered(ticket, draft.id, author, { kind: 'staff', id: staff.id });
      return (await tickets.findMessage(draft.id))!;
    });
  }

  /** Deletes a draft of the agent. @returns the run that wrote it, whose actions go too. */
  async dropDraft(staff: StaffPrincipal, id: ID, messageId: ID): Promise<ID | null> {
    const { tickets, tx } = this.#deps;
    const found = await this.find(staff, id);
    return tx.withinTx(async () => {
      // The lock keeps a draft that someone else sends at this moment
      await tickets.lock(found.id);
      const draft = await this.#draft(found.id, messageId);
      await tickets.deleteMessage(draft.id);
      await this.#publish('ticket.updated', found.id);
      return draft.runId;
    });
  }

  /** Posts a message written by Escale, such as the outcome of an approved action. */
  postSystemMessage(ticketId: ID, body: string, author: 'support' | 'ai_agent'): Promise<void> {
    return this.#deps.tx.withinTx(async () => {
      const messageId = await this.#addMessage(ticketId, {
        authorKind: author,
        origin: 'system',
        body,
      });
      await this.#publish('ticket.replied', ticketId, { messageId, authorKind: author });
    });
  }

  /**
   * Moves a ticket to a status.
   * @returns the ticket, or a new linked one when it was too late to reopen it.
   * @throws DomainError when the change is not allowed.
   */
  async transition(
    principal: CustomerPrincipal | StaffPrincipal,
    id: ID,
    to: TicketStatus,
  ): Promise<TicketView> {
    const { tickets, tx, clock, settings } = this.#deps;
    const found = await this.find(principal, id);
    const actor = actorOf(principal);
    const { ticketReopenDays } = await settings.current();
    return tx.withinTx(async () => {
      const ticket = (await tickets.lock(found.id))!;
      const now = clock.now();
      if (ticket.status === to) return found;
      const late =
        ticket.status === 'closed' ||
        (ticket.status === 'solved' && !canReopen(ticket, ticketReopenDays, now));
      if (to === 'open' && late && ticket.customerId) {
        return this.create({
          customer: { id: ticket.customerId, language: ticket.language },
          category: found.categoryKey,
          subject: ticket.subject ?? '',
          channel: ticket.channel,
          actor,
          previousTicketId: ticket.id,
          topicId: ticket.topicId,
        });
      }
      if (!canMoveTo(ticket.status, to, actor.kind)) {
        throw conflict(`A ticket cannot go from ${ticket.status} to ${to}`, ticket.status);
      }
      await this.#move(ticket, to, actor, now);
      return (await tickets.find(ticket.id))!;
    });
  }

  /** Marks a ticket as solved on behalf of the system or the customer's answer in the chat. */
  async solve(ticketId: ID, actor: Actor): Promise<void> {
    const { tickets, tx, clock } = this.#deps;
    await tx.withinTx(async () => {
      const ticket = await tickets.lock(ticketId);
      if (!ticket || !canMoveTo(ticket.status, 'solved', actor.kind)) return;
      await this.#move(ticket, 'solved', actor, clock.now());
    });
  }

  /** Gives the reason why a person is needed on a ticket that already exists. */
  async handOver(
    ticketId: ID,
    reason: string,
    summary: string | null,
    actor: Actor,
  ): Promise<void> {
    const { tickets, tx, clock } = this.#deps;
    await tx.withinTx(async () => {
      const ticket = await tickets.lock(ticketId);
      if (!ticket) throw notFound('Ticket');
      const now = clock.now();
      if (ticket.status !== 'open') await this.#move(ticket, 'open', actor, now);
      await tickets.update(
        ticketId,
        {
          handoverReason: reason.slice(0, 500),
          ...(summary ? { summary: summary.slice(0, 5_000) } : {}),
          waitingSince: ticket.waitingSince ?? now,
        },
        now,
      );
      await this.addEvent(ticketId, 'handover', actor, { reason: reason.slice(0, 500) });
      await this.#publish('handover.requested', ticketId);
      await this.#watchOverdue(ticketId, ticket.waitingSince ?? now);
    });
  }

  /** Gives a ticket to a staff member, or to nobody. */
  async assign(staff: StaffPrincipal, id: ID, assigneeId: ID | null): Promise<TicketView> {
    const { tickets, staff: people, tx, clock } = this.#deps;
    const ticket = await this.find(staff, id);
    if (assigneeId && !(await people.find(assigneeId))?.active) {
      throw invalid('assigneeId', 'This staff member does not exist');
    }
    await tx.withinTx(async () => {
      await tickets.update(ticket.id, { assigneeId }, clock.now());
      await this.addEvent(ticket.id, 'assigned', actorOf(staff), { assigneeId });
      await this.#publish('ticket.updated', ticket.id);
    });
    return (await tickets.find(ticket.id))!;
  }

  /** Changes the category or the subject of a ticket. */
  async update(
    staff: StaffPrincipal,
    id: ID,
    changes: { categoryId?: ID; subject?: string },
  ): Promise<TicketView> {
    const { tickets, tx, clock } = this.#deps;
    const ticket = await this.find(staff, id);
    if (changes.categoryId && !(await tickets.findCategory(changes.categoryId))) {
      throw invalid('categoryId', 'This category does not exist');
    }
    await tx.withinTx(async () => {
      await tickets.update(ticket.id, changes, clock.now());
      await this.#publish('ticket.updated', ticket.id);
    });
    return (await tickets.find(ticket.id))!;
  }

  /**
   * Merges a ticket into another one of the same customer. It cannot be undone.
   * @throws DomainError when the customers differ, a ticket was already merged or the target is
   * closed: nobody could answer there any more.
   */
  async merge(staff: StaffPrincipal, fromId: ID, intoId: ID): Promise<TicketView> {
    if (staff.role !== 'admin') throw forbidden('Only administrators merge tickets');
    const { tickets, tx, clock, audit } = this.#deps;
    if (fromId === intoId) throw invalid('intoId', 'Choose another ticket');
    return tx.withinTx(async () => {
      // Always in the same order, so two merges never wait for each other
      const locked = new Map<ID, Ticket | null>();
      for (const id of [fromId, intoId].sort()) locked.set(id, await tickets.lock(id));
      const [from, into] = [locked.get(fromId), locked.get(intoId)];
      if (!from || !into || from.mergedIntoId || into.mergedIntoId) throw notFound('Ticket');
      if (from.customerId === null || from.customerId !== into.customerId) {
        throw conflict('The tickets belong to different customers');
      }
      if (into.status === 'closed') {
        throw conflict('A ticket cannot be merged into a closed one', 'closed');
      }
      const now = clock.now();
      const actor = actorOf(staff);
      await tickets.moveContent(from.id, into.id);
      await tickets.update(
        from.id,
        { mergedIntoId: into.id, status: 'closed', closedAt: now, waitingSince: null },
        now,
      );
      await this.addEvent(from.id, 'merged', actor, { intoId: into.id });
      await this.addEvent(into.id, 'merged', actor, { from: await this.labelOf(from) });
      if (from.status === 'open' && into.status !== 'open') {
        await this.#move(into, 'open', actor, now);
      }
      await audit.record(
        auditActor(staff),
        'ticket.merged',
        { kind: 'ticket', id: from.id },
        {
          intoId: into.id,
        },
      );
      const [fromLabel, intoLabel] = [await this.labelOf(from), await this.labelOf(into)];
      await this.postSystemMessage(
        into.id,
        into.language.startsWith('fr')
          ? `Votre demande ${fromLabel} a été réunie avec celle-ci (${intoLabel}).`
          : `Your request ${fromLabel} was merged with this one (${intoLabel}).`,
        'support',
      );
      return (await tickets.find(into.id))!;
    });
  }

  /** Stores the customer's opinion on a solved ticket. */
  async rate(
    customer: CustomerPrincipal,
    id: ID,
    input: { helpful: boolean; comment?: string | undefined },
  ): Promise<void> {
    const { tickets, tx, clock, counters } = this.#deps;
    const ticket = await this.find(customer, id);
    if (ticket.status !== 'solved' && ticket.status !== 'closed') {
      throw conflict('Only a solved ticket can be rated');
    }
    await tx.withinTx(async () => {
      const isNew = await tickets.saveRating({
        id: newId(),
        customerId: customer.id,
        messageId: null,
        ticketId: ticket.id,
        helpful: input.helpful,
        comment: input.comment ?? null,
        createdAt: clock.now(),
      });
      if (isNew) {
        await counters.add('ratings', `ticket:${input.helpful ? 'helpful' : 'not_helpful'}`);
      }
      await this.addEvent(ticket.id, 'rated', actorOf(customer), { helpful: input.helpful });
    });
  }

  /** Solves a ticket the customer has not answered for the time set by the administrator. */
  async autoSolve(ticketId: ID, since: Date): Promise<void> {
    const { tickets, tx, clock } = this.#deps;
    await tx.withinTx(async () => {
      const ticket = await tickets.lock(ticketId);
      // A reply since then has moved the date, and has its own deadline
      if (ticket?.status !== 'waiting_for_customer') return;
      const last = await tickets.lastReplyAt(ticketId);
      if (last && last > since) return;
      await this.#move(ticket, 'solved', SYSTEM_ACTOR, clock.now());
      await this.#publish('ticket.autosolved', ticketId);
    });
  }

  /** Closes a ticket that was not reopened in time. */
  async autoClose(ticketId: ID, solvedAt: Date): Promise<void> {
    const { tickets, tx, clock } = this.#deps;
    await tx.withinTx(async () => {
      const ticket = await tickets.lock(ticketId);
      if (ticket?.status !== 'solved' || ticket.solvedAt?.getTime() !== solvedAt.getTime()) return;
      await this.#move(ticket, 'closed', SYSTEM_ACTOR, clock.now());
    });
  }

  /** Marks a ticket overdue, once for each wait. */
  async markOverdue(ticketId: ID, waitingSince: Date): Promise<void> {
    const { tickets, tx, clock } = this.#deps;
    await tx.withinTx(async () => {
      const ticket = await tickets.lock(ticketId);
      if (ticket?.status !== 'open' || ticket.overdueAlertedAt) return;
      if (ticket.waitingSince?.getTime() !== waitingSince.getTime()) return;
      await tickets.update(ticketId, { overdueAlertedAt: clock.now() }, clock.now());
      await this.addEvent(ticketId, 'overdue', SYSTEM_ACTOR);
      await this.#publish('ticket.overdue', ticketId);
    });
  }

  categories(): Promise<TicketCategory[]> {
    return this.#deps.tickets.categories();
  }

  /** Creates or changes a category. Its key never changes, since procedures and rules use it. */
  async saveCategory(
    staff: StaffPrincipal,
    id: ID | null,
    input: Omit<TicketCategory, 'id'>,
  ): Promise<TicketCategory> {
    const { tickets, clock, audit } = this.#deps;
    const existing = id ? await tickets.findCategory(id) : null;
    if (id && !existing) throw notFound('Category');
    const categoryId = existing?.id ?? newId();
    if (existing) {
      const { key: _key, ...changes } = input;
      if (existing.key === 'other' && !input.active) {
        throw conflict('This category receives the requests that fit no other one');
      }
      await tickets.updateCategory(existing.id, changes);
    } else {
      if ((await tickets.categories()).some((category) => category.key === input.key)) {
        throw conflict('Another category has this key');
      }
      await tickets.insertCategory({ ...input, id: categoryId }, clock.now());
    }
    const target = { kind: 'category', id: categoryId };
    await audit.record(auditActor(staff), 'category.saved', target, { key: input.key });
    return (await tickets.findCategory(categoryId))!;
  }

  savedReplies(): Promise<SavedReply[]> {
    return this.#deps.tickets.savedReplies();
  }

  async saveReply(
    staff: StaffPrincipal,
    id: ID | null,
    input: Pick<SavedReply, 'title' | 'body' | 'language'>,
  ): Promise<SavedReply> {
    const { tickets, clock } = this.#deps;
    if (id && !(await tickets.savedReplies()).some((reply) => reply.id === id)) {
      throw notFound('Saved reply');
    }
    const reply = { ...input, id: id ?? newId(), updatedAt: clock.now() };
    await tickets.saveReply(reply, staff.id);
    return reply;
  }

  async deleteReply(id: ID): Promise<void> {
    if (!(await this.#deps.tickets.deleteReply(id))) throw notFound('Saved reply');
  }

  /** Fills the placeholders of a saved reply for a ticket. */
  async renderReply(staff: StaffPrincipal, replyId: ID, ticketId: ID): Promise<string> {
    const reply = (await this.savedReplies()).find((item) => item.id === replyId);
    if (!reply) throw notFound('Saved reply');
    const ticket = await this.find(staff, ticketId);
    const values: Record<string, string> = {
      customer_name: ticket.customerName ?? '',
      ticket_number: await this.labelOf(ticket),
      staff_name: staff.name,
    };
    return reply.body.replaceAll(
      /\{\{\s*([a-z_]+)\s*\}\}/g,
      (mark, name: string) => values[name] ?? mark,
    );
  }

  /** Stores an event of a ticket. */
  async addEvent(
    ticketId: ID,
    kind: TicketEventKind,
    actor: Actor,
    data: Record<string, unknown> = {},
  ): Promise<void> {
    await this.#deps.tickets.insertEvent({
      id: newId(),
      ticketId,
      kind,
      actorKind: actor.kind,
      actorStaffId: actor.kind === 'staff' ? actor.id : null,
      actorApiKeyId: actor.kind === 'api_key' ? actor.id : null,
      data,
      createdAt: this.#deps.clock.now(),
    });
  }

  /** Applies what follows a public answer of support or of an agent. */
  async #answered(
    ticket: Ticket,
    messageId: ID,
    author: 'support' | 'ai_agent',
    actor: Actor,
  ): Promise<void> {
    const { tickets, clock, jobs, settings } = this.#deps;
    const now = clock.now();
    if (ticket.status === 'open') await this.#move(ticket, 'waiting_for_customer', actor, now);
    await tickets.update(
      ticket.id,
      { lastReplyBy: author, firstResponseAt: ticket.firstResponseAt ?? now },
      now,
    );
    const { ticketWaitingAutosolveDays } = await settings.current();
    await jobs.enqueue({
      kind: 'ticket.autosolve',
      payload: { ticketId: ticket.id, since: now.toISOString() },
      runAt: new Date(now.getTime() + ticketWaitingAutosolveDays * 86_400_000),
    });
    await this.#publish('ticket.replied', ticket.id, { messageId, authorKind: author });
  }

  /** Applies an allowed change of status, with its dates, its event and its deadlines. */
  async #move(ticket: Ticket, to: TicketStatus, actor: Actor, now: Date): Promise<void> {
    const { tickets, jobs, settings, counters } = this.#deps;
    const { ticketReopenDays } = await settings.current();
    const changes: Partial<Ticket> = { status: to, overdueAlertedAt: null };
    if (to === 'open') {
      Object.assign(changes, { waitingSince: now, solvedAt: null, solvedBy: null });
      if (ticket.solvedAt && now.getTime() - ticket.solvedAt.getTime() <= 7 * 86_400_000) {
        await counters.add('tickets_reopened', ticket.solvedBy ?? 'system');
        if (ticket.topicId) await counters.add('topic_reopened', ticket.topicId);
      }
    } else {
      changes.waitingSince = null;
    }
    if (to === 'solved') {
      const by = actor.kind === 'api_key' ? 'staff' : actor.kind;
      Object.assign(changes, { solvedAt: now, solvedBy: by });
      await jobs.enqueue({
        kind: 'ticket.close',
        payload: { ticketId: ticket.id, solvedAt: now.toISOString() },
        runAt: new Date(now.getTime() + ticketReopenDays * 86_400_000),
      });
    }
    if (to === 'closed') changes.closedAt = now;
    await tickets.update(ticket.id, changes, now);
    await this.addEvent(ticket.id, 'status_changed', actor, { from: ticket.status, to });
    if (to === 'solved') {
      await this.#publish('ticket.solved', ticket.id, { status: to, authorKind: actor.kind });
    } else {
      await this.#publish('ticket.updated', ticket.id, { status: to });
    }
    if (to === 'open') await this.#watchOverdue(ticket.id, now);
  }

  async #watchOverdue(ticketId: ID, waitingSince: Date): Promise<void> {
    const { ticketOverdueHours } = await this.#deps.settings.current();
    if (ticketOverdueHours === null) return;
    await this.#deps.jobs.enqueue({
      kind: 'ticket.overdue',
      payload: { ticketId, waitingSince: waitingSince.toISOString() },
      runAt: new Date(waitingSince.getTime() + ticketOverdueHours * 3_600_000),
    });
  }

  /** Lets the agent work on a ticket in the background; two messages in a row make one job. */
  async #askAgent(ticketId: ID): Promise<void> {
    await this.#deps.jobs.enqueue({
      kind: 'agent.ticket',
      payload: { ticketId },
      maxAttempts: 3,
      dedupeKey: `agent.ticket:${ticketId}`,
    });
  }

  async #addMessage(ticketId: ID, message: MessageInput): Promise<ID> {
    const row = this.#message(ticketId, message);
    await this.#deps.tickets.insertMessages([row]);
    return row.id;
  }

  /** Completes a message with what most of them have in common. */
  #message(ticketId: ID, message: MessageInput): Omit<TicketMessage, 'authorName'> {
    return {
      authorStaffId: null,
      visibility: 'public',
      runId: null,
      aiSources: null,
      createdAt: this.#deps.clock.now(),
      ...message,
      body: message.body.slice(0, 20_000),
      id: newId(),
      ticketId,
    };
  }

  async #draft(ticketId: ID, messageId: ID): Promise<TicketMessage> {
    const message = await this.#deps.tickets.findMessage(messageId);
    if (message?.ticketId !== ticketId || message.origin !== 'draft') throw notFound('Draft');
    return message;
  }

  async #category(input: NewTicketInput): Promise<TicketCategory> {
    const { category: key, channel, previousTicketId } = input;
    const active = (await this.#deps.tickets.categories()).filter((category) => category.active);
    const chosen = active.find((item) => item.key === key);
    // A person chooses in a list, while a model may write a key that does not exist, and a
    // reopened ticket may have a category that was turned off since
    if (!chosen && channel !== 'chat' && !previousTicketId) {
      throw invalid('category', 'This category does not exist');
    }
    const category = chosen ?? active.find((item) => item.key === 'other');
    if (!category) throw conflict('The installation has no ticket category');
    return category;
  }

  async #publish(
    name: EventName,
    ticketId: ID,
    data: { messageId?: ID; customerId?: ID; authorKind?: string; status?: string } = {},
  ): Promise<void> {
    const occurredAt = this.#deps.clock.now();
    await this.#deps.events.publish([{ name, occurredAt, data: { ticketId, ...data } }]);
  }
}

/** Names who acts on a ticket. */
export function actorOf(principal: TicketReader): Actor {
  return { kind: principal.kind, id: principal.kind === 'customer' ? null : principal.id };
}
