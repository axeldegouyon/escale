import type { Conversation } from '../../domain/conversation.ts';
import { conflict, notFound } from '../../domain/errors.ts';
import type { ID } from '../../domain/ids.ts';
import type { ActionCard, PendingAction } from '../../domain/pending-action.ts';
import type {
  ApiKeyRepository,
  CustomerRepository,
  StaffRepository,
} from '../../domain/ports/identity.ts';
import type { CounterRepository } from '../../domain/ports/admin.ts';
import type { UnitOfWork } from '../../domain/ports/platform.ts';
import type { Principal, StaffPrincipal } from '../../domain/principal.ts';
import type { AuthService } from '../identity/auth-service.ts';
import { customerPrincipal } from '../identity/customer-identity-service.ts';
import { attachmentsOf, markSaved, transcriptOf } from '../tickets/handover-service.ts';
import { actorOf, type TicketService } from '../tickets/ticket-service.ts';
import type { ActionService } from '../tools/action-service.ts';
import type { ToolOutcome } from '../tools/tool-call.ts';
import type { ToolGateway } from '../tools/tool-gateway.ts';
import { fixedText } from './texts.ts';

export interface Decision {
  action: PendingAction;
  card: ActionCard;
  /** Outcome of the action, or `null` while it waits for an approval. */
  outcome: ToolOutcome | null;
}

interface Dependencies {
  actions: ActionService;
  gateway: ToolGateway;
  tickets: TicketService;
  auth: AuthService;
  staff: StaffRepository;
  customers: CustomerRepository;
  apiKeys: ApiKeyRepository;
  counters: CounterRepository;
  tx: UnitOfWork;
}

/** Applies what people decide on actions: confirm or cancel one's own, approve or reject others'. */
export class ActionDecisionService {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  /** Reads an action with its card, in the language of the reader. */
  async get(principal: Principal, id: ID): Promise<ActionCard> {
    const action = await this.#deps.actions.get(principal, id);
    return this.card(action, principal.language);
  }

  /** Renders the card of an action, with current values read as its requester. */
  async card(action: PendingAction, language: string): Promise<ActionCard> {
    const requester = await this.#requester(action);
    return this.#deps.gateway.card(action, requester, language);
  }

  /**
   * Confirms an action of the requester. It runs at once, or waits on a ticket for an approval.
   * @throws DomainError when it is not theirs, is over, or needs a new proof of identity.
   */
  async confirm(
    principal: Principal,
    id: ID,
    conversation: Conversation | null,
  ): Promise<Decision> {
    const { actions, gateway, auth, tx, counters } = this.#deps;
    const action = await actions.get(principal, id);
    this.#assertInConversation(principal, id, conversation);
    if (action.needsStepUp && principal.kind === 'staff') await auth.assertStepUp(principal);
    // Rendered now, since the arguments are deleted once the action has run
    const card = await gateway.card(action, principal, principal.language);
    const confirmed = await tx.withinTx(async () => {
      const ticketId = action.needsApproval
        ? await this.#carrier(principal, action, card, conversation)
        : null;
      return actions.confirm(principal, id, ticketId);
    });
    await counters.add('actions_confirmed', card.toolName);
    if (confirmed.status === 'awaiting_approval') {
      if (confirmed.ticketId) {
        await this.#deps.tickets.addEvent(
          confirmed.ticketId,
          'action_proposed',
          { kind: 'customer', id: null },
          { actionId: id, title: card.title },
        );
      }
      return { action: confirmed, card: updated(card, confirmed), outcome: null };
    }
    const outcome = await gateway.execute(confirmed, principal, conversation);
    return this.#concluded(confirmed, card, outcome, false);
  }

  /** Cancels an action of the requester. */
  async cancel(principal: Principal, id: ID, conversation: Conversation | null): Promise<Decision> {
    const { actions, gateway, counters } = this.#deps;
    const action = await actions.get(principal, id);
    this.#assertInConversation(principal, id, conversation);
    const card = await gateway.card(action, principal, principal.language);
    const rejected = await actions.cancel(principal, id);
    await counters.add('actions_rejected', card.toolName);
    return { action: rejected, card: updated(card, rejected), outcome: null };
  }

  /** Approves an action that waits for a person, and runs it as the one who asked for it. */
  async approve(staff: StaffPrincipal, id: ID): Promise<Decision> {
    const { actions, gateway } = this.#deps;
    const waiting = await actions.get(staff, id);
    const requester = await this.#requester(waiting);
    const card = await gateway.card(waiting, requester, requester.language);
    const approved = await actions.approve(staff, id);
    const outcome = await gateway.execute(approved, requester);
    return this.#concluded(approved, card, outcome, true);
  }

  /** Refuses an action that waits for a person, and tells the customer why. */
  async reject(staff: StaffPrincipal, id: ID, reason: string): Promise<Decision> {
    const { actions, gateway, tickets, counters } = this.#deps;
    const waiting = await actions.get(staff, id);
    const requester = await this.#requester(waiting);
    const card = await gateway.card(waiting, requester, requester.language);
    const rejected = await actions.reject(staff, id, reason);
    await counters.add('actions_rejected', card.toolName);
    if (rejected.ticketId) {
      const { title } = card;
      const { ticketId } = rejected;
      await tickets.addEvent(ticketId, 'action_rejected', actorOf(staff), { actionId: id, title });
      const text = fixedText('actionRejected', requester.language, { title, reason });
      await tickets.postSystemMessage(ticketId, text, 'support');
    }
    return { action: rejected, card: updated(card, rejected), outcome: null };
  }

  /** Records on the ticket how an action ended, and tells the customer when they were away. */
  async #concluded(
    action: PendingAction,
    card: ActionCard,
    outcome: ToolOutcome,
    tellCustomer: boolean,
  ): Promise<Decision> {
    const { tickets, actions } = this.#deps;
    const ok = outcome.status === 'ok';
    const final = (await actions.find(action.id)) ?? action;
    if (action.ticketId) {
      await tickets.addEvent(
        action.ticketId,
        ok ? 'action_executed' : 'action_failed',
        { kind: 'system', id: null },
        { actionId: action.id, title: card.title },
      );
      if (tellCustomer) {
        const language = (await this.#requester(action)).language;
        const text = fixedText(ok ? 'actionDone' : 'actionFailed', language, { title: card.title });
        await tickets.postSystemMessage(action.ticketId, text, 'support');
      }
    }
    return { action: final, card: updated(card, final), outcome };
  }

  /** Gives the ticket that carries an action while it waits: the open one, or a new one. */
  async #carrier(
    principal: Principal,
    action: PendingAction,
    card: ActionCard,
    conversation: Conversation | null,
  ): Promise<ID | null> {
    const known = conversation?.ticketId ?? action.ticketId;
    if (known || principal.kind !== 'customer') return known;
    const ticket = await this.#deps.tickets.create({
      customer: principal,
      category: 'other',
      subject: card.title,
      channel: 'chat',
      actor: { kind: 'agent', id: null },
      topicId: conversation?.topicId ?? null,
      transcript: conversation ? transcriptOf(conversation) : [],
      runs: conversation?.runs ?? [],
      attachmentIds: conversation ? attachmentsOf(conversation) : [],
    });
    if (conversation) {
      conversation.ticketId = ticket.id;
      markSaved(conversation);
    }
    return ticket.id;
  }

  /** A visitor has no identity: only their sealed conversation proves the action is theirs. */
  #assertInConversation(principal: Principal, id: ID, conversation: Conversation | null): void {
    if (principal.kind !== 'visitor') return;
    if (!conversation || !Object.hasOwn(conversation.actions, id)) throw notFound('Action');
  }

  /** Rebuilds the principal who asked for an action, for the time it runs without them. */
  async #requester(action: PendingAction): Promise<Principal> {
    const { customers, staff, apiKeys } = this.#deps;
    if (action.customerId) {
      const customer = await customers.find(action.customerId);
      if (!customer) throw notFound('Customer');
      return customerPrincipal(customer);
    }
    if (action.staffId) {
      const user = await staff.find(action.staffId);
      if (!user?.active) throw conflict('The person who asked for this action left');
      const { id, language, role, email, name } = user;
      return { kind: 'staff', id, language, role, email, name, authTime: 0 };
    }
    if (action.apiKeyId) {
      const key = await apiKeys.find(action.apiKeyId);
      if (!key || key.revokedAt) throw conflict('The API key that asked for this was revoked');
      return { kind: 'api_key', id: key.id, language: 'en', name: key.name, scopes: key.scopes };
    }
    return { kind: 'visitor', id: action.id, language: 'en' };
  }
}

/** Gives a card the new state of its action. */
function updated(card: ActionCard, action: PendingAction): ActionCard {
  return {
    ...card,
    status: action.status,
    ticketId: action.ticketId,
    rejectedReason: action.rejectedReason,
    expiresAt: action.expiresAt,
  };
}
