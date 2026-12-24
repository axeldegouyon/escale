import type { SettingsReader } from '../../app/admin/settings-reader.ts';
import type { TicketAgentService } from '../../app/agents/ticket-agent-service.ts';
import type { LiveUpdateService } from '../../app/events/live-update-service.ts';
import type { AttachmentService } from '../../app/files/attachment-service.ts';
import type { CustomerIdentityService } from '../../app/identity/customer-identity-service.ts';
import { actorOf, type TicketService } from '../../app/tickets/ticket-service.ts';
import type { AuditService } from '../../app/tools/audit-service.ts';
import { forbidden, invalid, notFound } from '../../domain/errors.ts';
import type { ID } from '../../domain/ids.ts';
import type { CustomerRepository } from '../../domain/ports/identity.ts';
import type { ToolCallView } from '../../domain/ports/admin.ts';
import type { StaffPrincipal } from '../../domain/principal.ts';
import { customerOf, requester, staffOf, ticketReaderOf } from '../access.ts';
import type { HandlersOf } from '../types.ts';
import { attachmentView, customerView, messageView, runView, ticketViewer } from '../views.ts';

/** Most tool calls shown with a ticket. */
const CALLS_SHOWN = 100;

interface Dependencies {
  tickets: TicketService;
  agent: TicketAgentService;
  live: LiveUpdateService;
  attachments: AttachmentService;
  audit: AuditService;
  identity: CustomerIdentityService;
  customers: CustomerRepository;
  settings: SettingsReader;
}

/** Tickets, the inbox, attachments and customers. */
export function ticketHandlers(
  services: Dependencies,
): HandlersOf<
  | 'listTickets'
  | 'createTicket'
  | 'getTicket'
  | 'updateTicket'
  | 'replyToTicket'
  | 'setTicketStatus'
  | 'assignTicket'
  | 'mergeTicket'
  | 'rateTicket'
  | 'requestDraft'
  | 'sendDraft'
  | 'dropDraft'
  | 'followTicket'
  | 'getInboxCounts'
  | 'followInbox'
  | 'listCategories'
  | 'createCategory'
  | 'updateCategory'
  | 'listSavedReplies'
  | 'createSavedReply'
  | 'updateSavedReply'
  | 'deleteSavedReply'
  | 'renderSavedReply'
  | 'uploadAttachment'
  | 'createFileLink'
  | 'listCustomers'
  | 'getCustomer'
> {
  const { tickets, agent, live, attachments, audit, identity, customers, settings } = services;

  const callsOf = async (runIds: ID[]): Promise<Map<ID, ToolCallView[]>> => {
    const calls = new Map<ID, ToolCallView[]>();
    if (runIds.length === 0) return calls;
    const { items } = await audit.listToolCalls({ runIds }, { limit: CALLS_SHOWN });
    for (const call of items) calls.set(call.runId!, [...(calls.get(call.runId!) ?? []), call]);
    return calls;
  };
  const viewForStaff = () => ticketViewer(settings, true);

  return {
    async listTickets(request) {
      const reader = ticketReaderOf(request);
      const { limit = 50, cursor, q, assignee, ...filter } = request.query;
      const isCustomer = reader.kind === 'customer';
      if (assignee === 'me' && reader.kind !== 'staff') {
        throw invalid('assignee', 'Only a staff member may ask for "me"');
      }
      const assigneeId = { none: null, me: reader.id }[assignee ?? ''];
      const { items, nextCursor } = await tickets.list(
        reader,
        {
          ...filter,
          query: q,
          ...(assignee === undefined
            ? {}
            : { assigneeId: assigneeId === undefined ? assignee : assigneeId }),
        },
        { limit, cursor },
      );
      return { items: items.map(await ticketViewer(settings, !isCustomer)), nextCursor };
    },
    async createTicket(request) {
      const principal = ticketReaderOf(request);
      const { category, subject, description, attachmentIds, customerExternalId } = request.body;
      const isApi = principal.kind === 'api_key';
      if (principal.kind === 'staff') throw forbidden();
      if (isApi !== (customerExternalId !== undefined)) {
        throw invalid('customerExternalId', 'An API key, and only one, names the customer');
      }
      const customer = isApi ? await customers.findByExternalId(customerExternalId!) : principal;
      if (!customer) throw notFound('Customer');
      const ticket = await tickets.create({
        customer,
        category,
        subject,
        description,
        attachmentIds,
        channel: isApi ? 'api' : 'form',
        actor: actorOf(principal),
      });
      return (await ticketViewer(settings, isApi))(ticket);
    },
    async getTicket(request) {
      const reader = ticketReaderOf(request);
      const forStaff = reader.kind !== 'customer';
      const [details, actions, view] = await Promise.all([
        tickets.details(reader, request.path.id),
        agent.actionsOf(reader, request.path.id),
        ticketViewer(settings, forStaff),
      ]);
      const calls = await callsOf(details.runs.map((run) => run.id));
      return {
        ticket: view(details.ticket),
        messages: details.messages.map((message) => messageView(message, forStaff)),
        attachments: details.attachments.map(attachmentView),
        events: details.events.map(({ id, kind, actorKind, data, createdAt }) => ({
          ...{ id, kind, data, createdAt },
          actor: actorKind,
        })),
        actions,
        rating: details.rating,
        ...(forStaff
          ? { runs: details.runs.map((run) => runView(run, calls.get(run.id) ?? [])) }
          : {}),
      };
    },
    async updateTicket(request) {
      const ticket = await tickets.update(staffOf(request), request.path.id, request.body);
      return (await viewForStaff())(ticket);
    },
    async replyToTicket(request) {
      const principal = ticketReaderOf(request);
      const { body, internal, attachmentIds } = request.body;
      if (principal.kind === 'customer') {
        if (internal) throw forbidden();
        const id = request.path.id;
        const reply = await tickets.replyAsCustomer(principal, id, body, attachmentIds);
        return messageView(reply, false);
      }
      const input = { body, internal, attachmentIds };
      const staff = staffOf(request);
      return messageView(await tickets.replyAsStaff(staff, request.path.id, input), true);
    },
    async setTicketStatus(request) {
      const principal = ticketReaderOf(request);
      if (principal.kind === 'api_key') throw forbidden();
      const ticket = await tickets.transition(principal, request.path.id, request.body.status);
      return (await ticketViewer(settings, principal.kind === 'staff'))(ticket);
    },
    async assignTicket(request) {
      const { path, body } = request;
      return (await viewForStaff())(await tickets.assign(staffOf(request), path.id, body.staffId));
    },
    async mergeTicket(request) {
      const { path, body } = request;
      return (await viewForStaff())(await tickets.merge(staffOf(request), path.id, body.intoId));
    },
    rateTicket: (request) => tickets.rate(customerOf(request), request.path.id, request.body),
    requestDraft: (request) => agent.requestDraft(staffOf(request), request.path.id),
    async sendDraft(request) {
      const { id, messageId } = request.path;
      const staff = staffOf(request);
      return messageView(await tickets.sendDraft(staff, id, messageId, request.body.body), true);
    },
    dropDraft: (request) =>
      agent.dropDraft(staffOf(request), request.path.id, request.path.messageId),
    followTicket: (request) =>
      live.ticket(ticketReaderOf(request), request.path.id, request.signal),
    getInboxCounts: () => tickets.counts(),
    async followInbox(request) {
      return live.inbox(requester(request), request.signal);
    },
    async listCategories() {
      return { items: await tickets.categories() };
    },
    createCategory: (request) => tickets.saveCategory(staffOf(request), null, request.body),
    updateCategory: (request) =>
      tickets.saveCategory(staffOf(request), request.path.id, request.body),
    async listSavedReplies() {
      return { items: await tickets.savedReplies() };
    },
    createSavedReply: (request) => tickets.saveReply(staffOf(request), null, request.body),
    updateSavedReply: (request) =>
      tickets.saveReply(staffOf(request), request.path.id, request.body),
    deleteSavedReply: ({ path }) => tickets.deleteReply(path.id),
    async renderSavedReply(request) {
      const staff: StaffPrincipal = staffOf(request);
      const { path, body } = request;
      return { body: await tickets.renderReply(staff, path.id, body.ticketId) };
    },
    async uploadAttachment(request) {
      const { name, data } = request.file!;
      return attachmentView(await attachments.upload(requester(request), name, data));
    },
    async createFileLink(request) {
      const link = await attachments.createLink(requester(request), request.path.id);
      const { token, expiresAt } = link;
      return { path: `/v1/files/${token}`, expiresAt };
    },
    async listCustomers({ query: { q, limit = 50, cursor } }) {
      const { items, nextCursor } = await identity.search(q, { limit, cursor });
      return { items: items.map(customerView), nextCursor };
    },
    async getCustomer({ path }) {
      const customer = await identity.find(path.id);
      if (!customer) throw notFound('Customer');
      return customerView(customer);
    },
  };
}
