import type { Conversation } from '../../../domain/conversation.ts';
import { conflict, forbidden } from '../../../domain/errors.ts';
import type { JsonObject } from '../../../domain/json.ts';
import type { ConnectorCall } from '../../../domain/ports/tools.ts';
import type { CustomerPrincipal } from '../../../domain/principal.ts';
import type { CustomerRepository } from '../../../domain/ports/identity.ts';
import type { NotificationService } from '../../events/notification-service.ts';
import { customerPrincipal } from '../../identity/customer-identity-service.ts';
import type { KnowledgeService } from '../../knowledge/knowledge-service.ts';
import {
  attachmentsOf,
  markSaved,
  transcriptOf,
  type HandoverService,
} from '../../tickets/handover-service.ts';
import type { TicketService } from '../../tickets/ticket-service.ts';
import { builtinSpec, type BuiltinTool } from './builtin-connector.ts';

const AGENT = { kind: 'agent', id: null } as const;
const MY_TICKETS = 10;
/** Tools every customer agent needs, whatever the administrator assigns. */
export const CUSTOMER_TOOLS = [
  'create_ticket',
  'list_my_tickets',
  'get_ticket',
  'add_ticket_message',
  'request_handover',
  'mark_resolved',
  'send_email',
] as const;

const text = (title: string, maxLength: number, description?: string): JsonObject => ({
  type: 'string',
  title,
  minLength: 1,
  maxLength,
  ...(description ? { description } : {}),
});
/** The customer is always the requester: the model never sees this parameter. */
const CUSTOMER_ID: JsonObject = { type: 'string', title: 'Customer' };
const BOUND = [{ parameter: 'customer_id', claim: 'customer.id' }] as const;

interface Dependencies {
  tickets: TicketService;
  handover: HandoverService;
  knowledge: KnowledgeService;
  notifications: NotificationService;
  customers: CustomerRepository;
}

/** Gives the conversation of a call. @throws DomainError when the tool runs outside a chat. */
function conversationOf(call: ConnectorCall): Conversation {
  if (!call.conversation) throw conflict('This tool only works in a conversation');
  return call.conversation;
}

/** Builds the tools of the visitor and customer agents. */
export function supportTools(services: Dependencies): BuiltinTool[] {
  const { tickets, handover, knowledge, notifications, customers } = services;

  /** Reads the customer the gateway has bound, with the details a service needs. */
  const customerOf = async (call: ConnectorCall): Promise<CustomerPrincipal> => {
    const { principal, args } = call;
    if (principal.kind === 'customer' && principal.id === args['customer_id']) return principal;
    const customer = await customers.find(args['customer_id'] as string);
    if (!customer) throw forbidden();
    return customerPrincipal(customer);
  };

  return [
    {
      name: 'create_ticket',
      spec: builtinSpec({
        title: 'Open a request',
        description:
          'Opens a support request for the customer, with the conversation. Use it when a person or a follow-up is needed and the customer agrees.',
        audiences: ['customer'],
        risk: 'write',
        confirmation: 'requester',
        bindings: [...BOUND],
        input: {
          category: text('Category', 41, 'Key of the category that fits best'),
          subject: text('Subject', 200),
          summary: text('Summary', 2_000, 'What the customer needs and what was tried'),
          customer_id: CUSTOMER_ID,
        },
        redactedFields: ['subject', 'summary'],
        card: {
          en: { title: 'Open a request', body: 'Send your request "{subject}" to our team.' },
          fr: {
            title: 'Ouvrir une demande',
            body: 'Envoyer votre demande « {subject} » à notre équipe.',
          },
        },
      }),
      async run(call) {
        const customer = await customerOf(call);
        const { conversation, args } = call;
        const ticket = await tickets.create({
          customer,
          category: args['category'] as string,
          subject: args['subject'] as string,
          summary: args['summary'] as string,
          channel: 'chat',
          actor: AGENT,
          language: conversation?.language,
          topicId: conversation?.topicId,
          transcript: conversation ? transcriptOf(conversation) : [],
          runs: conversation?.runs ?? [],
          attachmentIds: conversation ? attachmentsOf(conversation) : [],
          ...(conversation ? {} : { description: args['summary'] as string }),
        });
        if (conversation) {
          conversation.ticketId = ticket.id;
          markSaved(conversation);
        }
        return { ticket: await tickets.labelOf(ticket), status: ticket.status };
      },
      rehearse: () => ({ ticket: 'TEST-1', status: 'open' }),
    },
    {
      name: 'list_my_tickets',
      untrusted: true,
      spec: builtinSpec({
        title: 'Read your requests',
        description: 'Lists the latest support requests of the customer with their status.',
        audiences: ['customer'],
        bindings: [...BOUND],
        input: { customer_id: CUSTOMER_ID },
      }),
      async run(call) {
        const { items } = await tickets.list(await customerOf(call), {}, { limit: MY_TICKETS });
        return {
          tickets: await Promise.all(
            items.map(async (ticket) => ({
              ticket: await tickets.labelOf(ticket),
              subject: ticket.subject,
              status: ticket.status,
              category: ticket.categoryKey,
              created_at: ticket.createdAt.toISOString(),
            })),
          ),
        };
      },
      rehearse: () => ({ tickets: [] }),
    },
    {
      name: 'get_ticket',
      untrusted: true,
      spec: builtinSpec({
        title: 'Read a request',
        description: 'Reads one support request of the customer, with its messages.',
        audiences: ['customer'],
        bindings: [...BOUND],
        input: { ticket: text('Request', 20, 'Number such as ESC-1042'), customer_id: CUSTOMER_ID },
      }),
      async run(call) {
        const customer = await customerOf(call);
        const found = await tickets.findByNumber(customer, call.args['ticket'] as string);
        const { ticket, label, messages } = await tickets.details(customer, found.id);
        return {
          ticket: label,
          subject: ticket.subject,
          status: ticket.status,
          messages: messages.slice(-20).map((message) => ({
            from: message.authorKind,
            text: message.body.slice(0, 2_000),
            at: message.createdAt.toISOString(),
          })),
        };
      },
    },
    {
      name: 'add_ticket_message',
      spec: builtinSpec({
        title: 'Reply on a request',
        description: 'Adds a message of the customer to one of their support requests.',
        audiences: ['customer'],
        risk: 'write',
        confirmation: 'requester',
        bindings: [...BOUND],
        input: {
          ticket: text('Request', 20, 'Number such as ESC-1042'),
          message: text('Message', 5_000),
          customer_id: CUSTOMER_ID,
        },
        redactedFields: ['message'],
        card: {
          en: { title: 'Reply on {ticket}', body: 'Add your message to the request {ticket}.' },
          fr: {
            title: 'Répondre sur {ticket}',
            body: 'Ajouter votre message à la demande {ticket}.',
          },
        },
      }),
      async run(call) {
        const customer = await customerOf(call);
        const ticket = await tickets.findByNumber(customer, call.args['ticket'] as string);
        await tickets.replyAsCustomer(customer, ticket.id, call.args['message'] as string);
        return { ticket: await tickets.labelOf(ticket), sent: true };
      },
    },
    {
      name: 'request_handover',
      spec: builtinSpec({
        title: 'Call a person',
        description:
          'Passes the conversation to a person of the support team. Call it as soon as the customer asks for a person, or when you cannot go further.',
        audiences: ['customer'],
        risk: 'write',
        bindings: [...BOUND],
        input: { reason: text('Reason', 500), customer_id: CUSTOMER_ID },
        redactedFields: ['reason'],
        card: {
          en: { title: 'Talk to a person', body: 'Pass this conversation to our team.' },
          fr: {
            title: 'Parler à une personne',
            body: 'Transmettre cette conversation à notre équipe.',
          },
        },
      }),
      async run(call) {
        const conversation = conversationOf(call);
        const reason = call.args['reason'] as string;
        const customer = await customerOf(call);
        const { label } = await handover.handOver(customer, conversation, reason, AGENT);
        return { ticket: label, message: 'A person will answer the customer on this request.' };
      },
      rehearse(call) {
        const conversation = conversationOf(call);
        conversation.status = 'closed';
        conversation.resolution = 'handed_over';
        return { ticket: 'TEST-1', message: 'A person will answer the customer on this request.' };
      },
    },
    {
      name: 'mark_resolved',
      spec: builtinSpec({
        title: 'Ask if it is solved',
        description:
          'Asks the person whether their problem is solved, with Yes and No buttons. Call it when you think it is, and do not ask it in your text.',
        audiences: ['visitor', 'customer'],
      }),
      async run(call) {
        conversationOf(call).status = 'asking_resolution';
        return { asked: true };
      },
      rehearse(call) {
        conversationOf(call).status = 'asking_resolution';
        return { asked: true };
      },
    },
    {
      name: 'send_email',
      spec: builtinSpec({
        title: 'Send an email',
        description:
          'Sends the customer an email at their own address, such as a summary or the steps you agreed on.',
        audiences: ['customer'],
        risk: 'write',
        confirmation: 'requester',
        bindings: [...BOUND],
        input: {
          subject: text('Subject', 150),
          body: text('Message', 5_000, 'Plain text or simple Markdown'),
          customer_id: CUSTOMER_ID,
        },
        redactedFields: ['subject', 'body'],
        rateLimitPerMinute: 5,
        card: {
          en: { title: 'Email: {subject}', body: 'Send this email to your own address.' },
          fr: { title: 'Email : {subject}', body: 'Envoyer cet email à votre propre adresse.' },
        },
      }),
      async run({ args, ticketId }) {
        await notifications.sendFromTool(
          { customerId: args['customer_id'] as string },
          args['subject'] as string,
          args['body'] as string,
          ticketId,
        );
        return { sent: true };
      },
    },
    {
      name: 'search_knowledge',
      untrusted: true,
      spec: builtinSpec({
        title: 'Search the help articles',
        description:
          'Searches the knowledge base. Use it for any question about the product, the policies or how things work, before you answer.',
        audiences: ['visitor', 'customer', 'admin'],
        roles: ['admin', 'support'],
        input: { query: text('Question', 500, 'A full question, in the language of the person') },
        redactedFields: ['query'],
        rateLimitPerMinute: 60,
      }),
      run: (call) => search(call, true),
      rehearse: (call) => search(call, false),
    },
    {
      name: 'contact_support',
      spec: builtinSpec({
        title: 'Leave a message',
        description:
          'Emails the message of a visitor to the support team, who will answer at the address the visitor gives.',
        audiences: ['visitor'],
        risk: 'write',
        confirmation: 'requester',
        input: { email: text('Your email', 254), message: text('Message', 5_000) },
        redactedFields: ['email', 'message'],
        rateLimitPerMinute: 3,
        card: {
          en: {
            title: 'Message to our team',
            body: 'Send your message. We will answer at {email}.',
          },
          fr: {
            title: 'Message à notre équipe',
            body: 'Envoyer votre message. Nous répondrons à {email}.',
          },
        },
      }),
      async run({ args, principal, conversation }) {
        const language = conversation?.language ?? principal.language;
        const [email, message] = [args['email'] as string, args['message'] as string];
        await notifications.contactSupport(email, message, language);
        return { sent: true };
      },
    },
  ];

  /** Searches the collections of the profile; a caller without a profile is staff and gets all. */
  async function search(call: ConnectorCall, recordGap: boolean): Promise<unknown> {
    const { principal, conversation, args } = call;
    let { collectionIds } = call;
    if (!call.runId && call.audience === 'admin') {
      collectionIds = (await knowledge.collections()).map((collection) => collection.id);
    }
    const language = conversation?.language ?? principal.language;
    const { passages, isGap } = await knowledge.search(
      args['query'] as string,
      language,
      collectionIds,
      { principalKind: principal.kind, recordGap: recordGap && call.audience !== 'admin' },
    );
    return {
      ...(isGap ? { note: 'No passage answers this well: say so rather than guess.' } : {}),
      passages: passages.map((passage) => ({
        documentId: passage.documentId,
        title: passage.title,
        heading: passage.heading,
        text: passage.content,
        url: passage.sourceUrl,
      })),
    };
  }
}
