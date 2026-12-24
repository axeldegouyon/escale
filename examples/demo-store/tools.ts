import type { Schemas } from '@escale/sdk';

type ToolSpec = Schemas['ToolSpec'];

const BASE = {
  audiences: ['customer'],
  roles: ['admin'],
  outputSchema: null,
  bindings: [],
  ownership: null,
  redactedFields: [],
  rateLimitPerMinute: 10,
  requestMapping: null,
  databaseOperation: null,
  dataResourceId: null,
  sqlText: null,
} satisfies Partial<ToolSpec>;

/** Refunds an order through the API of the store, once a person of the team has approved it. */
export const REFUND_ORDER: ToolSpec = {
  ...BASE,
  title: 'Refunding the order',
  description: 'Gives the money of a delivered order back. A person of the team approves it first.',
  risk: 'destructive',
  confirmation: 'approval',
  confirmationTemplate: {
    en: { title: 'Refund', body: 'Order {order_number} will be refunded.' },
    fr: { title: 'Remboursement', body: 'La commande {order_number} sera remboursée.' },
  },
  inputSchema: {
    type: 'object',
    properties: {
      order_number: { type: 'string', pattern: '^S-[0-9]{4}$' },
      customer: { type: 'string' },
    },
    required: ['order_number', 'customer'],
    additionalProperties: false,
  },
  // Escale fills it from the session: the model never sees it
  bindings: [{ parameter: 'customer', claim: 'customer.external_id' }],
  outputFields: ['/order_number', '/refunded_cents'],
  requestMapping: {
    method: 'POST',
    path: '/api/refunds',
    body: { object: { order_number: { arg: 'order_number' }, customer: { arg: 'customer' } } },
  },
};

/** Runs in the page of the store: it scrolls to a section and highlights it. */
export const SHOW_SECTION: ToolSpec = {
  ...BASE,
  title: 'Showing you where',
  description: 'Shows a section of the page the customer is on.',
  risk: 'read',
  confirmation: 'none',
  confirmationTemplate: null,
  inputSchema: {
    type: 'object',
    properties: { section: { type: 'string', enum: ['returns'] } },
    required: ['section'],
    additionalProperties: false,
  },
  outputFields: ['/shown'],
};

/** Steps and rules for the two requests that change an order. */
export const PROCEDURES: Schemas['Procedure'][] = [
  {
    name: 'Change the delivery address',
    trigger: 'The customer wants an order delivered somewhere else',
    enabled: true,
    steps: [
      {
        title: 'Read the order',
        instructions: 'Find the order, then read it by its ID.',
        tools: null,
      },
      { title: 'Change it', instructions: 'Update the address of the order.', tools: null },
    ],
    rules: [
      {
        tool: 'update_order',
        condition: {
          op: 'eq',
          left: { fact: 'results.get_order.status' },
          right: { value: 'preparing' },
        },
        message: 'The order has left already, so its address cannot change',
        onRefusal: 'explain',
      },
    ],
  },
  {
    name: 'Refund an order',
    trigger: 'The customer wants their money back',
    enabled: true,
    steps: [
      {
        title: 'Read the order',
        instructions: 'Find the order, then read it by its ID.',
        tools: null,
      },
      { title: 'Refund it', instructions: 'Ask for the refund.', tools: null },
    ],
    rules: [
      {
        tool: 'refund_order',
        condition: {
          op: 'within_days',
          left: { fact: 'results.get_order.delivered_at' },
          right: { value: 30 },
        },
        message: 'The order was delivered more than 30 days ago, or is not delivered yet',
        onRefusal: 'explain',
      },
    ],
  },
];

export const DOCUMENTS = [
  {
    language: 'en',
    title: 'Returns and refunds',
    body: 'A product can come back within 30 days after its delivery. The refund goes to the card that paid, within 5 working days after a person of the team approves it.',
  },
  {
    language: 'fr',
    title: 'Retours et remboursements',
    body: "Un produit peut être renvoyé dans les 30 jours après sa livraison. Le remboursement arrive sur la carte utilisée, dans les 5 jours ouvrés après l'accord d'une personne de l'équipe.",
  },
  {
    language: 'en',
    title: 'Delivery',
    body: 'An order leaves within 2 working days. Its address can change until it leaves.',
  },
  {
    language: 'fr',
    title: 'Livraison',
    body: "Une commande part dans les 2 jours ouvrés. Son adresse peut changer jusqu'à son départ.",
  },
];
