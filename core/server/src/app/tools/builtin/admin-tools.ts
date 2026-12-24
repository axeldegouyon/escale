import { conflict, forbidden, invalid, notFound } from '../../../domain/errors.ts';
import type { ID } from '../../../domain/ids.ts';
import type { JsonObject } from '../../../domain/json.ts';
import type { ConnectorCall } from '../../../domain/ports/tools.ts';
import type { CustomerRepository } from '../../../domain/ports/identity.ts';
import type { InboxTab, TicketView } from '../../../domain/ports/tickets.ts';
import type { ApiKeyPrincipal, Role, StaffPrincipal } from '../../../domain/principal.ts';
import type { TicketStatus } from '../../../domain/ticket.ts';
import type { ReportService } from '../../admin/report-service.ts';
import type { InsightService } from '../../admin/insight-service.ts';
import type { ActionDecisionService } from '../../agents/action-decision-service.ts';
import type { NotificationService } from '../../events/notification-service.ts';
import type { StaffService } from '../../identity/staff-service.ts';
import type { KnowledgeService } from '../../knowledge/knowledge-service.ts';
import type { ModelRouter } from '../../llm/model-router.ts';
import type { TicketService } from '../../tickets/ticket-service.ts';
import type { ActionService } from '../action-service.ts';
import type { AuditService } from '../audit-service.ts';
import { builtinSpec, type BuiltinTool } from './builtin-connector.ts';

/** Most items one call may change. */
const BULK_LIMIT = 50;
const EVERY_STAFF: Role[] = ['admin', 'support'];
const ADMIN: Role[] = ['admin'];

export const text = (title: string, maxLength: number, description?: string): JsonObject => ({
  type: 'string',
  title,
  minLength: 1,
  maxLength,
  ...(description ? { description } : {}),
});
const choice = (title: string, values: readonly string[]): JsonObject => ({
  type: 'string',
  title,
  enum: [...values],
});
const DAY: JsonObject = { type: 'string', format: 'date', description: 'Day such as 2026-01-31' };
const TICKETS: JsonObject = {
  type: 'array',
  title: 'Tickets',
  minItems: 1,
  maxItems: BULK_LIMIT,
  items: { type: 'string', maxLength: 20 },
  description: 'Numbers such as ESC-1042',
};

interface Dependencies {
  tickets: TicketService;
  actions: ActionService;
  decisions: ActionDecisionService;
  audit: AuditService;
  staff: StaffService;
  customers: CustomerRepository;
  knowledge: KnowledgeService;
  reports: ReportService;
  insights: InsightService;
  models: ModelRouter;
  notifications: NotificationService;
}

/** Gives the staff or the API key behind a call. */
function readerOf({ principal }: ConnectorCall): StaffPrincipal | ApiKeyPrincipal {
  if (principal.kind !== 'staff' && principal.kind !== 'api_key') throw forbidden();
  return principal;
}

/** Gives the person behind a call. @throws DomainError for a program, which has no such right. */
export function staffOf({ principal }: ConnectorCall): StaffPrincipal {
  if (principal.kind !== 'staff') throw forbidden('Only a person of the staff can do this');
  return principal;
}

/** Builds the tools that let the staff ask questions and run the support by chat. */
export function adminTools(services: Dependencies): BuiltinTool[] {
  const { tickets, actions, decisions, audit, staff, customers } = services;
  const { knowledge, reports, insights, models, notifications } = services;

  const summaryOf = async (ticket: TicketView): Promise<Record<string, unknown>> => ({
    ticket: await tickets.labelOf(ticket),
    subject: ticket.subject,
    status: ticket.status,
    category: ticket.categoryKey,
    customer: ticket.customerName ?? ticket.customerEmail,
    customer_id: ticket.customerId,
    assignee: ticket.assigneeName,
    waiting_since: ticket.waitingSince?.toISOString() ?? null,
    pending_approvals: ticket.pendingApprovals,
    created_at: ticket.createdAt.toISOString(),
  });

  /** Runs a change on several tickets and tells which ones it could not do. */
  const onEach = async (
    call: ConnectorCall,
    change: (id: ID, principal: StaffPrincipal) => Promise<unknown>,
  ): Promise<{ done: string[]; failed: { ticket: string; reason: string }[] }> => {
    const principal = staffOf(call);
    const done: string[] = [];
    const failed: { ticket: string; reason: string }[] = [];
    for (const number of call.args['tickets'] as string[]) {
      try {
        const ticket = await tickets.findByNumber(principal, number);
        await change(ticket.id, principal);
        done.push(number);
      } catch (error) {
        failed.push({ ticket: number, reason: (error as Error).message.slice(0, 200) });
      }
    }
    if (done.length === 0) throw conflict(failed[0]?.reason ?? 'Nothing was changed');
    return { done, failed };
  };

  const reads: BuiltinTool[] = [
    {
      name: 'list_tickets',
      untrusted: true,
      spec: builtinSpec({
        title: 'Read the inbox',
        description:
          'Lists tickets: "waiting" for a person (longest wait first), with "approvals" to give, "overdue", or "all".',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        input: {
          tab: choice('List', ['waiting', 'approvals', 'overdue', 'all']),
          search: text('Search', 200, 'Words, a ticket number, a customer name or email'),
          customer_id: { type: 'string', format: 'uuid' },
        },
        optional: ['search', 'customer_id'],
      }),
      async run(call) {
        const { args } = call;
        const { items } = await tickets.list(
          readerOf(call),
          {
            tab: args['tab'] as InboxTab,
            query: args['search'] as string | undefined,
            customerId: args['customer_id'] as string | undefined,
          },
          { limit: 20 },
        );
        return { counts: await tickets.counts(), tickets: await Promise.all(items.map(summaryOf)) };
      },
    },
    {
      name: 'get_ticket_details',
      untrusted: true,
      spec: builtinSpec({
        title: 'Read a ticket',
        description: 'Reads a ticket with its messages, notes and history.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        input: { ticket: text('Ticket', 20, 'Number such as ESC-1042') },
      }),
      async run(call) {
        const reader = readerOf(call);
        const found = await tickets.findByNumber(reader, call.args['ticket'] as string);
        const { ticket, messages, events } = await tickets.details(reader, found.id);
        return {
          ...(await summaryOf(ticket)),
          summary: ticket.summary,
          handover_reason: ticket.handoverReason,
          messages: messages.slice(-20).map((message) => ({
            from: message.authorName ?? message.authorKind,
            internal: message.visibility === 'internal',
            text: message.body.slice(0, 1_500),
            at: message.createdAt.toISOString(),
          })),
          events: events.slice(-20).map((event) => ({
            kind: event.kind,
            by: event.actorKind,
            at: event.createdAt.toISOString(),
          })),
        };
      },
    },
    {
      name: 'list_approvals',
      untrusted: true,
      spec: builtinSpec({
        title: 'Read the approvals',
        description: 'Lists the actions that wait for the approval of the staff.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
      }),
      async run(call) {
        readerOf(call);
        const { items } = await actions.list({ status: 'awaiting_approval' }, { limit: 20 });
        const cards = await Promise.all(items.map((item) => decisions.card(item, 'en')));
        return {
          actions: cards.map((card) => ({
            action_id: card.id,
            title: card.title,
            text: card.body,
            details: card.details,
            requested_by: card.requestedBy,
            since: card.createdAt.toISOString(),
          })),
        };
      },
    },
    {
      name: 'list_failed_actions',
      spec: builtinSpec({
        title: 'Read the failed calls',
        description: 'Lists the latest tool calls that failed or were refused, with the reason.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        input: { outcome: choice('Outcome', ['failed', 'refused']) },
      }),
      async run({ args }) {
        const outcome = args['outcome'] as 'failed' | 'refused';
        const { items } = await audit.listToolCalls({ outcome }, { limit: 30 });
        return {
          calls: items.map((item) => ({
            tool: item.toolName,
            audience: item.audience,
            refused_by: item.refusedBy,
            host_status: item.connectorStatus,
            test: item.test,
            at: item.createdAt.toISOString(),
          })),
        };
      },
    },
    {
      name: 'find_customers',
      untrusted: true,
      spec: builtinSpec({
        title: 'Find a customer',
        description: 'Finds customers by name, email or external ID, and gives their ID.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        input: { search: text('Search', 200) },
      }),
      async run({ args }) {
        const { items } = await customers.search(args['search'] as string, { limit: 10 });
        return {
          customers: items.map((item) => ({
            customer_id: item.id,
            external_id: item.externalId,
            name: item.name,
            email: item.email,
            attributes: item.attributes,
            last_seen_at: item.lastSeenAt.toISOString(),
          })),
        };
      },
    },
    {
      name: 'list_staff',
      spec: builtinSpec({
        title: 'Read the staff',
        description: 'Lists the staff members with their role and their ID.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
      }),
      async run() {
        return {
          staff: (await staff.list()).map((member) => ({
            staff_id: member.id,
            name: member.name,
            email: member.email,
            role: member.role,
            active: member.active,
          })),
        };
      },
    },
    {
      name: 'get_report',
      spec: builtinSpec({
        title: 'Read the reports',
        description:
          'Gives the resolution rate, the handovers, the actions, the response times and the ratings of a period.',
        audiences: ['admin'],
        roles: ADMIN,
        input: { from: { ...DAY, title: 'From' }, to: { ...DAY, title: 'To' } },
      }),
      async run({ args }) {
        const { gaps, ...report } = await reports.report(
          args['from'] as string,
          args['to'] as string,
        );
        return { ...report, knowledgeGaps: gaps.length };
      },
    },
    {
      name: 'get_topics',
      spec: builtinSpec({
        title: 'Read the topics',
        description:
          'Gives the topics of the conversations with their volume, resolution and handover rates, the lowest resolution first.',
        audiences: ['admin'],
        roles: ADMIN,
        input: { from: { ...DAY, title: 'From' }, to: { ...DAY, title: 'To' } },
      }),
      async run({ args }) {
        const topics = await insights.figures(args['from'] as string, args['to'] as string);
        return { topics: topics.slice(0, 20) };
      },
    },
    {
      name: 'get_usage',
      spec: builtinSpec({
        title: 'Read the AI usage',
        description:
          'Gives the calls, tokens and cost (in millionths of the currency) of the models.',
        audiences: ['admin'],
        roles: ADMIN,
        input: { from: { ...DAY, title: 'From' }, to: { ...DAY, title: 'To' } },
      }),
      async run({ args }) {
        const rows = await models.usage(args['from'] as string, args['to'] as string);
        const byModel = new Map<string, Record<string, string | number>>();
        for (const row of rows) {
          const key = `${row.task}:${row.provider}:${row.model}`;
          const line = byModel.get(key) ?? {
            task: row.task,
            provider: row.provider,
            model: row.model,
            calls: 0,
            tokens: 0,
            cost_micros: 0,
          };
          line['calls'] = Number(line['calls']) + row.calls;
          line['tokens'] = Number(line['tokens']) + row.inputTokens + row.outputTokens;
          line['cost_micros'] = Number(line['cost_micros']) + row.costMicros;
          byModel.set(key, line);
        }
        return { usage: [...byModel.values()] };
      },
    },
    {
      name: 'list_knowledge_gaps',
      untrusted: true,
      spec: builtinSpec({
        title: 'Read the unanswered questions',
        description: 'Lists the questions the knowledge base does not answer, most asked first.',
        audiences: ['admin'],
        roles: ADMIN,
      }),
      async run() {
        const gaps = await knowledge.gaps(30);
        return {
          gaps: gaps.map(({ query, count, language, lastSeenAt }) => ({
            question: query,
            count,
            language,
            last_seen_at: lastSeenAt.toISOString(),
          })),
        };
      },
    },
  ];

  const operations: BuiltinTool[] = [
    {
      name: 'assign_tickets',
      spec: builtinSpec({
        title: 'Assign tickets',
        description: 'Gives tickets to a staff member, or to nobody when staff_id is left out.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        risk: 'write',
        confirmation: 'requester',
        input: { tickets: TICKETS, staff_id: { type: 'string', format: 'uuid', title: 'Staff' } },
        optional: ['staff_id'],
        card: {
          en: { title: 'Assign tickets', body: 'Assign {tickets}.' },
          fr: { title: 'Attribuer des tickets', body: 'Attribuer {tickets}.' },
        },
      }),
      run: (call) => {
        const assignee = (call.args['staff_id'] as string | undefined) ?? null;
        return onEach(call, (id, principal) => tickets.assign(principal, id, assignee));
      },
      async preview({ args }) {
        const id = args['staff_id'] as string | undefined;
        const member = id ? await staff.find(id) : null;
        if (id && !member) throw notFound('Staff member');
        const after = member?.name ?? null;
        return { changes: [{ field: 'assignee', before: null, after }], rowHash: null };
      },
    },
    {
      name: 'change_ticket_status',
      spec: builtinSpec({
        title: 'Change the status of tickets',
        description: 'Moves tickets to another status.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        risk: 'write',
        confirmation: 'requester',
        input: {
          tickets: TICKETS,
          status: choice('Status', ['open', 'waiting_for_customer', 'solved', 'closed']),
        },
        card: {
          en: { title: 'Change the status', body: 'Move {tickets} to "{status}".' },
          fr: { title: 'Changer le statut', body: 'Passer {tickets} à « {status} ».' },
        },
      }),
      run: (call) => {
        const status = call.args['status'] as TicketStatus;
        return onEach(call, (id, principal) => tickets.transition(principal, id, status));
      },
    },
    {
      name: 'approve_action',
      spec: builtinSpec({
        title: 'Approve an action',
        description:
          'Approves an action that waits for the staff: it then runs. Find its ID with list_approvals.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        risk: 'write',
        confirmation: 'requester',
        input: { action_id: { type: 'string', format: 'uuid', title: 'Action' } },
        card: {
          en: { title: 'Approve an action', body: 'Approve and run the action below.' },
          fr: { title: 'Approuver une action', body: 'Approuver et lancer l’action ci-dessous.' },
        },
      }),
      async run(call) {
        const { outcome } = await decisions.approve(
          staffOf(call),
          call.args['action_id'] as string,
        );
        if (outcome?.status !== 'ok') {
          throw conflict(outcome && 'reason' in outcome ? outcome.reason : 'The action failed');
        }
        return { done: true };
      },
      preview: (call) => previewDecision(call),
    },
    {
      name: 'reject_action',
      spec: builtinSpec({
        title: 'Reject an action',
        description:
          'Rejects an action that waits for the staff. The customer reads the reason. Find its ID with list_approvals.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        risk: 'write',
        confirmation: 'requester',
        input: {
          action_id: { type: 'string', format: 'uuid', title: 'Action' },
          reason: text('Reason', 500),
        },
        card: {
          en: { title: 'Reject an action', body: 'Reject the action below: {reason}' },
          fr: { title: 'Refuser une action', body: 'Refuser l’action ci-dessous : {reason}' },
        },
      }),
      async run(call) {
        const { args } = call;
        await decisions.reject(
          staffOf(call),
          args['action_id'] as string,
          args['reason'] as string,
        );
        return { done: true };
      },
      preview: (call) => previewDecision(call),
    },
    {
      name: 'merge_tickets',
      spec: builtinSpec({
        title: 'Merge two tickets',
        description:
          'Merges a ticket into another one of the same customer, for good. The customer is told.',
        audiences: ['admin'],
        roles: ADMIN,
        risk: 'destructive',
        confirmation: 'requester',
        input: { ticket: text('Ticket', 20), into: text('Into', 20) },
        card: {
          en: {
            title: 'Merge tickets',
            body: 'Merge {ticket} into {into}. This cannot be undone.',
          },
          fr: { title: 'Fusionner', body: 'Fusionner {ticket} dans {into}. C’est définitif.' },
        },
      }),
      async run(call) {
        const principal = staffOf(call);
        const from = await tickets.findByNumber(principal, call.args['ticket'] as string);
        const into = await tickets.findByNumber(principal, call.args['into'] as string);
        return { ticket: await tickets.labelOf(await tickets.merge(principal, from.id, into.id)) };
      },
      async preview(call) {
        const reader = staffOf(call);
        const from = await tickets.findByNumber(reader, call.args['ticket'] as string);
        const into = await tickets.findByNumber(reader, call.args['into'] as string);
        if (from.customerId !== into.customerId) {
          throw conflict('The tickets belong to different customers');
        }
        const changes = [{ field: 'subject', before: from.subject, after: into.subject }];
        return { changes, rowHash: null };
      },
    },
    {
      name: 'invite_staff',
      spec: builtinSpec({
        title: 'Invite a staff member',
        description:
          'Creates the account of a staff member. The invitation link is then on the Staff screen, never in the chat.',
        audiences: ['admin'],
        roles: ADMIN,
        risk: 'write',
        confirmation: 'requester',
        input: {
          email: { ...text('Email', 254), format: 'email' },
          name: text('Name', 100),
          role: choice('Role', ['support', 'admin']),
        },
        card: {
          en: {
            title: 'Invite {name}',
            body: 'Create an account for {email} with the role {role}.',
          },
          fr: {
            title: 'Inviter {name}',
            body: 'Créer un compte pour {email} avec le rôle {role}.',
          },
        },
      }),
      async run(call) {
        const principal = staffOf(call);
        const { args } = call;
        const { staff: member } = await staff.create(principal, {
          email: args['email'] as string,
          name: args['name'] as string,
          role: args['role'] as Role,
          language: principal.language,
        });
        return { staff_id: member.id, next: 'Open the Staff screen to copy the invitation link.' };
      },
    },
    {
      name: 'send_customer_email',
      spec: builtinSpec({
        title: 'Email a customer',
        description: 'Sends an email to a customer, chosen by ID. Find the ID with find_customers.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        risk: 'write',
        confirmation: 'requester',
        input: {
          customer_id: { type: 'string', format: 'uuid', title: 'Customer' },
          subject: text('Subject', 150),
          body: text('Message', 5_000, 'Plain text or simple Markdown'),
        },
        redactedFields: ['subject', 'body'],
        rateLimitPerMinute: 10,
        card: {
          en: { title: 'Email: {subject}', body: 'Send this email to the customer below.' },
          fr: { title: 'Email : {subject}', body: 'Envoyer cet email au client ci-dessous.' },
        },
      }),
      async run(call) {
        staffOf(call);
        const { args, ticketId } = call;
        const to = { customerId: args['customer_id'] as string };
        const [subject, body] = [args['subject'] as string, args['body'] as string];
        await notifications.sendFromTool(to, subject, body, ticketId);
        return { sent: true };
      },
      async preview({ args }) {
        const customer = await customers.find(args['customer_id'] as string);
        if (!customer) throw notFound('Customer');
        if (!customer.email) throw invalid('customer_id', 'This customer has no email address');
        const after = `${customer.name ?? ''} <${customer.email}>`.trim();
        return { changes: [{ field: 'to', before: null, after }], rowHash: null };
      },
    },
    {
      name: 'send_staff_email',
      spec: builtinSpec({
        title: 'Email a colleague',
        description: 'Sends an email to a staff member, chosen by ID. Find the ID with list_staff.',
        audiences: ['admin'],
        roles: EVERY_STAFF,
        risk: 'write',
        confirmation: 'requester',
        input: {
          staff_id: { type: 'string', format: 'uuid', title: 'Staff' },
          subject: text('Subject', 150),
          body: text('Message', 5_000, 'Plain text or simple Markdown'),
        },
        redactedFields: ['subject', 'body'],
        rateLimitPerMinute: 10,
        card: {
          en: { title: 'Email: {subject}', body: 'Send this email to the colleague below.' },
          fr: { title: 'Email : {subject}', body: 'Envoyer cet email à la personne ci-dessous.' },
        },
      }),
      async run(call) {
        staffOf(call);
        const { args } = call;
        const to = { staffId: args['staff_id'] as string };
        await notifications.sendFromTool(
          to,
          args['subject'] as string,
          args['body'] as string,
          null,
        );
        return { sent: true };
      },
      async preview({ args }) {
        const member = await staff.find(args['staff_id'] as string);
        if (!member?.active) throw notFound('Staff member');
        const after = `${member.name} <${member.email}>`;
        return { changes: [{ field: 'to', before: null, after }], rowHash: null };
      },
    },
  ];

  /** Shows on the card what the approval or the refusal is about. */
  async function previewDecision(call: ConnectorCall) {
    const card = await decisions.get(staffOf(call), call.args['action_id'] as string);
    if (card.status !== 'awaiting_approval') {
      throw conflict('This action does not wait for an approval', card.status);
    }
    const changes = [
      { field: card.title, before: null, after: card.body },
      ...card.details.map(({ label, value }) => ({ field: label, before: null, after: value })),
      ...card.changes,
    ];
    return { changes, rowHash: null };
  }

  return [...reads, ...operations];
}
