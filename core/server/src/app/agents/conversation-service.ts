import { gunzipSync, gzipSync } from 'node:zlib';
import type { AgentEvent } from '../../domain/agent-event.ts';
import {
  compact,
  CONVERSATION_TTL_HOURS,
  hasAnswer,
  newConversation,
  openCalls,
  settleCall,
  type Conversation,
  type Resolution,
} from '../../domain/conversation.ts';
import { conflict, DomainError, forbidden, notFound } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import { supportedLanguage } from '../../domain/language.ts';
import type { ProfileRepository } from '../../domain/ports/agents.ts';
import type { CounterRepository } from '../../domain/ports/admin.ts';
import type { Clock, EventPublisher, SecretBox, UnitOfWork } from '../../domain/ports/platform.ts';
import type { TicketRepository } from '../../domain/ports/tickets.ts';
import {
  audienceOf,
  principalKey,
  type Audience,
  type CustomerPrincipal,
  type Principal,
} from '../../domain/principal.ts';
import type { ActionCard } from '../../domain/pending-action.ts';
import type { SettingsReader } from '../admin/settings-reader.ts';
import type { AttachmentService } from '../files/attachment-service.ts';
import {
  customerPrincipal,
  type CustomerIdentityService,
} from '../identity/customer-identity-service.ts';
import type { HandoverService } from '../tickets/handover-service.ts';
import type { TicketService } from '../tickets/ticket-service.ts';
import type { ToolGateway } from '../tools/tool-gateway.ts';
import type { ToolOutcome } from '../tools/tool-call.ts';
import type { ActionDecisionService } from './action-decision-service.ts';
import { outcomeText } from './agent-runner.ts';
import type { AgentService } from './agent-service.ts';
import { loadHistory } from './ticket-history.ts';

const MAX_STATE_BYTES = 20 * 1024 * 1024;

export interface ConversationInfo {
  id: ID;
  audience: Audience;
  agentName: string;
  language: string;
  status: Conversation['status'];
  resolution: Resolution | null;
  ticketId: ID | null;
  expiresAt: Date;
}

/** What a client gets from a turn: the events, then the state to send back next time. */
export type TurnEvent =
  AgentEvent | { type: 'state'; state: string; conversation: ConversationInfo } | { type: 'done' };

export interface ConversationOptions {
  /** Messages a conversation keeps: the oldest ones are dropped past this number. */
  maxMessages: number;
}

interface Dependencies {
  agents: AgentService;
  gateway: ToolGateway;
  profiles: ProfileRepository;
  decisions: ActionDecisionService;
  handover: HandoverService;
  tickets: TicketService;
  ticketRows: TicketRepository;
  customers: CustomerIdentityService;
  attachments: AttachmentService;
  settings: SettingsReader;
  counters: CounterRepository;
  events: EventPublisher;
  box: SecretBox;
  tx: UnitOfWork;
  clock: Clock;
}

/**
 * Chats between a principal and their agent. The conversation is sealed and handed to the client:
 * the server keeps nothing of it, so any instance can go on and nothing remains afterwards.
 */
export class ConversationService {
  readonly #deps: Dependencies;
  readonly #options: ConversationOptions;

  constructor(dependencies: Dependencies, options: ConversationOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  /**
   * Opens a conversation with the agent of the principal, or with a draft to try.
   * @param options.ticketId a ticket of the customer to go on with in the chat.
   */
  async start(
    principal: Principal,
    options: {
      language?: string | undefined;
      ticketId?: ID | undefined;
      preview?: { profileVersionId: ID; customerId?: ID | undefined } | undefined;
    },
  ): Promise<{ state: string; conversation: ConversationInfo }> {
    const { profiles, settings, clock } = this.#deps;
    if (principal.kind === 'api_key') throw forbidden();
    const { preview, ticketId } = options;
    if (preview && (principal.kind !== 'staff' || principal.role !== 'admin')) throw forbidden();
    const profile = preview
      ? await profiles.find(preview.profileVersionId)
      : await profiles.published(audienceOf(principal));
    if (!profile) throw notFound('Agent');
    const { languages, defaultLanguage } = await settings.current();
    const conversation = newConversation(
      newId(),
      profile.id,
      supportedLanguage(options.language ?? principal.language, languages, defaultLanguage),
      clock.now(),
      preview ? { audience: profile.audience, customerId: preview.customerId ?? null } : null,
    );
    if (preview) await this.#actingPrincipal(principal, conversation);
    if (ticketId) {
      if (principal.kind !== 'customer') throw forbidden();
      await this.#loadTicket(principal, conversation, ticketId);
    }
    return this.#sealed(principal, conversation);
  }

  /**
   * Sends a message to the agent.
   * @returns the events of the answer; the new state comes just before the end.
   */
  async *send(
    principal: Principal,
    state: string,
    text: string,
    attachmentIds: ID[],
    signal?: AbortSignal,
  ): AsyncGenerator<TurnEvent> {
    const conversation = this.#open(principal, state);
    if (conversation.status === 'closed') {
      throw conflict('This conversation is closed', conversation.resolution ?? 'closed');
    }
    const files = await Promise.all(
      attachmentIds.map((id) => this.#deps.attachments.find(principal, id)),
    );
    // The person went on without deciding: the model must know that those calls did not run
    for (const call of openCalls(conversation)) {
      settleCall(conversation, call.id, 'Not done: the person has not confirmed it yet.', false);
    }
    conversation.clientCalls = [];
    conversation.status = 'active';
    conversation.messages.push({
      role: 'user',
      id: newId(),
      text,
      at: this.#deps.clock.now().getTime(),
      ...(files.length > 0
        ? { files: files.map((file) => ({ id: file.id, name: file.fileName })) }
        : {}),
    });
    await this.#storeOnTicket(principal, conversation, text, attachmentIds);
    yield* this.#turn(principal, conversation, text, attachmentIds, signal);
  }

  /** Confirms or cancels an action of the chat, then lets the agent tell what happened. */
  async *decide(
    principal: Principal,
    actionId: ID,
    decision: 'confirm' | 'cancel',
    state: string | undefined,
    signal?: AbortSignal,
  ): AsyncGenerator<TurnEvent> {
    const { decisions } = this.#deps;
    const conversation = state === undefined ? null : this.#open(principal, state);
    const call = conversation?.actions[actionId];
    const { card, outcome } = await decisions[decision](principal, actionId, conversation);
    yield { type: 'action', action: card };
    if (!conversation || !call) {
      yield { type: 'done' };
      return;
    }
    const { [actionId]: _done, ...others } = conversation.actions;
    conversation.actions = others;
    const content = this.#decisionText(conversation, call.toolName, card, decision, outcome);
    settleCall(conversation, call.callId, content, outcome?.status === 'ok');
    if (outcome?.status === 'ok') conversation.results[call.toolName] = outcome.data as never;
    yield* this.#resume(principal, conversation, signal);
  }

  /** Gives the agent what a tool of the host page returned. */
  async *clientToolResult(
    principal: Principal,
    state: string,
    callId: string,
    result: { ok: boolean; data?: unknown },
    signal?: AbortSignal,
  ): AsyncGenerator<TurnEvent> {
    const conversation = this.#open(principal, state);
    if (!conversation.clientCalls.includes(callId)) throw notFound('Tool call');
    conversation.clientCalls = conversation.clientCalls.filter((id) => id !== callId);
    const call = openCalls(conversation).find((item) => item.id === callId);
    if (!call) throw notFound('Tool call');
    const outcome: ToolOutcome = result.ok
      ? await this.#deps.gateway.clientResult(principal, call.name, call.args, result.data ?? null)
      : {
          status: 'failed',
          reason: 'This tool is unavailable on this page',
          failure: 'unavailable',
        };
    const text = outcomeText(conversation, call.name, outcome);
    settleCall(conversation, callId, text, outcome.status === 'ok');
    yield* this.#resume(principal, conversation, signal);
  }

  /** Records the answer to "Did this solve it?". A yes closes the conversation and its ticket. */
  async resolve(
    principal: Principal,
    state: string,
    solved: boolean,
  ): Promise<{ state: string; conversation: ConversationInfo }> {
    const { agents, tickets, events, clock } = this.#deps;
    const conversation = this.#open(principal, state);
    if (conversation.status !== 'asking_resolution') {
      throw conflict('Nothing was asked', conversation.status);
    }
    if (!solved) {
      conversation.status = 'active';
      conversation.messages.push({
        role: 'notice',
        text: 'The person says that their problem is not solved yet.',
      });
      return this.#sealed(principal, conversation);
    }
    conversation.status = 'closed';
    conversation.resolution = 'confirmed';
    if (!conversation.preview) {
      const { ticketId } = conversation;
      if (ticketId) await tickets.solve(ticketId, { kind: 'customer', id: null });
      await agents.countResolved(conversation, audienceOf(principal));
      const data = {
        status: 'confirmed',
        ...(ticketId ? { ticketId } : {}),
        ...(principal.kind === 'customer' ? { customerId: principal.id } : {}),
      };
      await events.publish([{ name: 'conversation.resolved', occurredAt: clock.now(), data }]);
    }
    return this.#sealed(principal, conversation);
  }

  /** Passes the conversation to a person because the customer asked for one, with or without a model. */
  async handOver(
    principal: Principal,
    state: string,
    reason: string | undefined,
  ): Promise<{
    state: string;
    conversation: ConversationInfo;
    ticketId: ID;
    ticketLabel: string;
  }> {
    if (principal.kind !== 'customer') throw forbidden();
    const conversation = this.#open(principal, state);
    if (conversation.status === 'closed') throw conflict('This conversation is closed');
    if (conversation.messages.length === 0) throw conflict('Say first what you need');
    const actor = { kind: 'customer' as const, id: null };
    const why = reason ?? 'The customer asked for a person';
    const { ticketId, label } = await this.#deps.handover.handOver(
      principal,
      conversation,
      why,
      actor,
    );
    return { ...(await this.#sealed(principal, conversation)), ticketId, ticketLabel: label };
  }

  /** Stores the customer's opinion on one answer, without the conversation. */
  async rate(
    customer: CustomerPrincipal,
    state: string,
    messageId: ID,
    input: { helpful: boolean; comment?: string | undefined },
  ): Promise<void> {
    const conversation = this.#open(customer, state);
    if (!hasAnswer(conversation, messageId)) throw notFound('Message');
    const { ticketRows, counters, tx, clock } = this.#deps;
    await tx.withinTx(async () => {
      const isNew = await ticketRows.saveRating({
        id: newId(),
        customerId: customer.id,
        messageId,
        ticketId: null,
        helpful: input.helpful,
        comment: input.comment ?? null,
        createdAt: clock.now(),
      });
      if (!isNew) return;
      await counters.add('ratings', `answer:${input.helpful ? 'helpful' : 'not_helpful'}`);
    });
  }

  /** Runs the agent, stores the turn on the ticket if there is one, and gives the new state. */
  async *#turn(
    principal: Principal,
    conversation: Conversation,
    newMessage: string | null,
    attachmentIds: ID[],
    signal: AbortSignal | undefined,
  ): AsyncGenerator<TurnEvent> {
    const { agents, handover } = this.#deps;
    const acting = await this.#actingPrincipal(principal, conversation);
    yield* agents.turn({
      conversation,
      principal: acting,
      newMessage,
      attachmentIds,
      rehearsal: conversation.preview ? { results: null } : null,
      offline: false,
      signal,
    });
    await handover.saveNewMessages(conversation);
    yield { type: 'state', ...(await this.#sealed(principal, conversation)) };
    yield { type: 'done' };
  }

  /** Lets the agent go on once every call of its last answer has a result. */
  async *#resume(
    principal: Principal,
    conversation: Conversation,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<TurnEvent> {
    if (openCalls(conversation).length === 0 && conversation.status !== 'closed') {
      yield* this.#turn(principal, conversation, null, [], signal);
      return;
    }
    yield { type: 'state', ...(await this.#sealed(principal, conversation)) };
    yield { type: 'done' };
  }

  /** Stores the customer's message on the ticket of the conversation, which may reopen it. */
  async #storeOnTicket(
    principal: Principal,
    conversation: Conversation,
    text: string,
    attachmentIds: ID[],
  ): Promise<void> {
    const { ticketId } = conversation;
    if (!ticketId || principal.kind !== 'customer') return;
    try {
      const { tickets } = this.#deps;
      await tickets.replyAsCustomer(principal, ticketId, text, attachmentIds, 'chat');
      conversation.savedUpTo = newId();
    } catch (error) {
      if (!(error instanceof DomainError) || error.code !== 'conflict') throw error;
      // The ticket is over: the chat goes on without it
      conversation.ticketId = null;
    }
  }

  /** Puts the public history of a ticket into a new conversation. */
  async #loadTicket(
    customer: CustomerPrincipal,
    conversation: Conversation,
    ticketId: ID,
  ): Promise<void> {
    const { ticket, messages, label } = await this.#deps.tickets.details(customer, ticketId);
    if (ticket.status === 'closed') throw conflict('This ticket is closed', 'closed');
    loadHistory(conversation, { id: ticket.id, label, status: ticket.status, messages });
    conversation.savedUpTo = newId();
  }

  /** Writes for the model what the person decided and what came out of it. */
  #decisionText(
    conversation: Conversation,
    tool: string,
    card: ActionCard,
    decision: 'confirm' | 'cancel',
    outcome: ToolOutcome | null,
  ): string {
    if (decision === 'cancel') return 'The person cancelled this action. It was not done.';
    if (card.status === 'awaiting_approval') {
      return 'Confirmed, but not done yet: it now waits for the approval of the support team, on a request the person can follow.';
    }
    return outcome ? outcomeText(conversation, tool, outcome) : 'Done';
  }

  /** Gives who the tools act for: a chosen customer or a visitor during a preview. */
  async #actingPrincipal(principal: Principal, conversation: Conversation): Promise<Principal> {
    const { preview, language, id } = conversation;
    if (!preview) return principal;
    if (preview.audience === 'admin') return principal;
    if (preview.audience === 'visitor') return { kind: 'visitor', id, language };
    const customer = preview.customerId
      ? await this.#deps.customers.find(preview.customerId)
      : null;
    if (preview.customerId && !customer) throw notFound('Customer');
    if (customer) return customerPrincipal(customer);
    return {
      kind: 'customer',
      id,
      externalId: `preview-${id}`,
      email: 'preview@example.com',
      name: 'Preview',
      attributes: {},
      language,
    };
  }

  /** Opens a state sent back by a client. @throws DomainError when it is altered, old or not theirs. */
  #open(principal: Principal, state: string): Conversation {
    let conversation: Conversation;
    try {
      const sealed = Buffer.from(state, 'base64url');
      const packed = this.#deps.box.open(sealed, stateContext(principal));
      const json = gunzipSync(packed, { maxOutputLength: MAX_STATE_BYTES }).toString();
      conversation = JSON.parse(json) as Conversation;
    } catch {
      throw new DomainError('invalid', 'The conversation state is not valid', {
        reason: 'invalid_state',
      });
    }
    if (conversation.expiresAt <= this.#deps.clock.now().getTime()) {
      throw new DomainError('invalid', 'The conversation has expired', { reason: 'expired_state' });
    }
    return conversation;
  }

  async #sealed(
    principal: Principal,
    conversation: Conversation,
  ): Promise<{ state: string; conversation: ConversationInfo }> {
    const { box, clock, profiles, settings } = this.#deps;
    compact(conversation, this.#options.maxMessages);
    const { conversationAutocloseHours } = await settings.current();
    const hours = Math.min(conversationAutocloseHours, CONVERSATION_TTL_HOURS);
    conversation.expiresAt = clock.now().getTime() + hours * 3_600_000;
    const packed = gzipSync(JSON.stringify(conversation));
    const profile = await profiles.find(conversation.profileVersionId);
    return {
      state: box.seal(packed, stateContext(principal)).toString('base64url'),
      conversation: {
        id: conversation.id,
        audience: profile?.audience ?? audienceOf(principal),
        agentName: profile?.name ?? '',
        language: conversation.language,
        status: conversation.status,
        resolution: conversation.resolution,
        ticketId: conversation.ticketId,
        expiresAt: new Date(conversation.expiresAt),
      },
    };
  }
}

/** Ties a sealed conversation to the one it belongs to. */
function stateContext(principal: Principal): string {
  return `conversation:${principalKey(principal)}`;
}
