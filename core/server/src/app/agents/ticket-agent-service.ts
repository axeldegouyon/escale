import { newConversation, type Conversation } from '../../domain/conversation.ts';
import { conflict, notFound } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type { Job } from '../../domain/job.ts';
import type { ActionCard } from '../../domain/pending-action.ts';
import type { ProfileRepository } from '../../domain/ports/agents.ts';
import type { CustomerRepository } from '../../domain/ports/identity.ts';
import type { Clock, JobQueue, Logger } from '../../domain/ports/platform.ts';
import type { TicketRepository, TicketView } from '../../domain/ports/tickets.ts';
import type { StaffPrincipal } from '../../domain/principal.ts';
import type { AgentProfile } from '../../domain/profile.ts';
import type { TicketMessage } from '../../domain/ticket.ts';
import { customerPrincipal } from '../identity/customer-identity-service.ts';
import type { JobHandler } from '../jobs/job-runner.ts';
import type { ModelRouter } from '../llm/model-router.ts';
import type { TicketReader, TicketService } from '../tickets/ticket-service.ts';
import type { ActionService } from '../tools/action-service.ts';
import type { ActionDecisionService } from './action-decision-service.ts';
import type { RunEnd } from './agent-runner.ts';
import type { AgentService } from './agent-service.ts';
import { loadHistory } from './ticket-history.ts';

/** Sorts after every ID, so nothing of a ticket run is stored as a chat message. */
const NOTHING_TO_SAVE = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

interface Dependencies {
  agents: AgentService;
  profiles: ProfileRepository;
  tickets: TicketService;
  ticketRows: TicketRepository;
  customers: CustomerRepository;
  actions: ActionService;
  decisions: ActionDecisionService;
  models: ModelRouter;
  jobs: JobQueue;
  clock: Clock;
  logger: Logger;
}

/**
 * Lets the customer agent work on tickets: it answers on its own in the categories the
 * administrator chose, and prepares a draft for the staff in the others.
 */
export class TicketAgentService implements JobHandler {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  /** Asks for a draft on a ticket. It appears on the ticket once it is ready. */
  async requestDraft(staff: StaffPrincipal, id: ID): Promise<void> {
    const { tickets, models, jobs } = this.#deps;
    const ticket = await tickets.find(staff, id);
    if (ticket.status === 'closed' || !ticket.customerId) throw conflict('This ticket is closed');
    // Fails now rather than in the background
    await models.forTask('agent');
    await jobs.enqueue({
      kind: 'agent.ticket',
      payload: { ticketId: ticket.id, draft: true },
      maxAttempts: 3,
      dedupeKey: `agent.ticket:${ticket.id}`,
    });
  }

  /** Deletes a draft with the actions it proposed. */
  async dropDraft(staff: StaffPrincipal, id: ID, messageId: ID): Promise<void> {
    const { tickets, actions } = this.#deps;
    const ticket = await tickets.find(staff, id);
    const runId = await tickets.dropDraft(staff, id, messageId);
    if (!runId) return;
    const { items } = await actions.list(
      { ticketId: ticket.id, status: 'proposed' },
      { limit: 50 },
    );
    for (const action of items.filter((item) => item.runId === runId)) {
      await actions.withdraw(staff, action.id, 'The draft was dropped');
    }
  }

  /**
   * Lists the actions of a ticket. The ones of a draft stay hidden from the customer until a
   * person sends it.
   */
  async actionsOf(reader: TicketReader, id: ID): Promise<ActionCard[]> {
    const { tickets, ticketRows, actions, decisions } = this.#deps;
    const ticket = await tickets.find(reader, id);
    const { items } = await actions.list({ ticketId: ticket.id }, { limit: 50 });
    let visible = items;
    if (reader.kind === 'customer') {
      const messages = await ticketRows.messages(ticket.id, 'all');
      const drafted = new Set(
        messages.filter((item) => item.origin === 'draft').map((item) => item.runId),
      );
      visible = items.filter(
        (item) => item.customerId === reader.id && !(item.runId && drafted.has(item.runId)),
      );
    }
    return Promise.all(visible.map((action) => decisions.card(action, reader.language)));
  }

  async handle(job: Job): Promise<void> {
    const { ticketRows, profiles, models } = this.#deps;
    const ticket = await ticketRows.find(job.payload['ticketId'] as ID);
    const requested = job.payload['draft'] === true;
    if (!ticket?.customerId || ticket.status === 'closed' || ticket.erasedAt) return;
    if (!(await models.taskModel('agent'))) return;
    const messages = await ticketRows.messages(ticket.id, 'public');
    const last = messages.at(-1);
    // Somebody answered in the meantime
    if (!last || (!requested && last.authorKind !== 'customer')) return;
    const profile = await profiles.published('customer');
    if (!profile) return;
    const autonomous = !requested && (await this.#isAutonomous(ticket, profile));
    await this.#work(ticket, messages, profile, autonomous);
  }

  /** The agent answers alone only where it was allowed to, and until a person is on the ticket. */
  async #isAutonomous(ticket: TicketView, profile: AgentProfile): Promise<boolean> {
    if (ticket.handoverReason || ticket.assigneeId) return false;
    if (!profile.autonomousTicketCategories.includes(ticket.categoryKey)) return false;
    const category = await this.#deps.ticketRows.findCategory(ticket.categoryId);
    return category !== null && !category.sensitive;
  }

  async #work(
    ticket: TicketView,
    messages: TicketMessage[],
    profile: AgentProfile,
    autonomous: boolean,
  ): Promise<void> {
    const { agents, tickets, customers, clock, logger } = this.#deps;
    const customer = await customers.find(ticket.customerId!);
    if (!customer) throw notFound('Customer');
    const conversation = newConversation(newId(), profile.id, ticket.language, clock.now());
    const label = await tickets.labelOf(ticket);
    loadHistory(conversation, { id: ticket.id, label, status: ticket.status, messages });
    conversation.savedUpTo = NOTHING_TO_SAVE;
    conversation.topicId = ticket.topicId;
    const last = messages.findLast((message) => message.authorKind === 'customer');
    const files = (await tickets.details(customerPrincipal(customer), ticket.id)).attachments;
    const turn = agents.turn({
      conversation,
      principal: customerPrincipal(customer),
      newMessage: last?.body ?? '',
      attachmentIds: files.filter((file) => file.messageId === last?.id).map((file) => file.id),
      rehearsal: null,
      offline: true,
      draft: !autonomous,
    });
    let step = await turn.next();
    while (!step.done) step = await turn.next();
    await this.#store(ticket, conversation, step.value, autonomous);
    logger.info('ticket run', { ticketId: ticket.id, autonomous, answered: step.value !== null });
  }

  /** Puts the answer on the ticket: for the customer, or as a draft for the staff. */
  async #store(
    ticket: TicketView,
    conversation: Conversation,
    end: RunEnd | null,
    autonomous: boolean,
  ): Promise<void> {
    const { tickets, ticketRows } = this.#deps;
    for (const run of conversation.runs) await ticketRows.saveRun(ticket.id, run);
    const answers = conversation.messages.flatMap((message) =>
      message.role === 'assistant' && message.runId === end?.run.id && message.text.trim() !== ''
        ? [message.text]
        : [],
    );
    if (conversation.resolution === 'handed_over') {
      const text = conversation.messages.findLast((message) => message.role === 'assistant')?.text;
      if (autonomous && text) await tickets.postSystemMessage(ticket.id, text, 'ai_agent');
      return;
    }
    if (!end || end.stop === 'failed' || answers.length === 0) return;
    await tickets.replyAsAgent(ticket.id, {
      body: answers.join('\n\n'),
      runId: end.run.id,
      sources: end.sources,
      draft: !autonomous,
    });
  }
}
