import type { Schemas } from '../../src/rest/types.ts';
import type { Loose, TestServer } from './server.ts';

type Spec = Schemas['ToolSpec'];
type Audience = Schemas['Audience'];

const ORDER_ID = { type: 'string', description: 'Number of the order' };

/** Reads an order of the store. The host does not check who asks, so Escale has to. */
export const GET_ORDER: Spec = {
  title: 'Looking up your order',
  description: 'Reads an order with its status and its address.',
  audiences: ['customer'],
  roles: ['admin', 'support'],
  risk: 'read',
  confirmation: 'none',
  confirmationTemplate: null,
  inputSchema: {
    type: 'object',
    properties: { order_id: ORDER_ID },
    required: ['order_id'],
    additionalProperties: false,
  },
  outputSchema: null,
  bindings: [],
  ownership: { pointer: '/customer', claim: 'customer.external_id' },
  outputFields: ['/id', '/status', '/address', '/delivered_at'],
  redactedFields: [],
  rateLimitPerMinute: 100,
  requestMapping: { method: 'GET', path: '/orders/{order_id}' },
  databaseOperation: null,
  dataResourceId: null,
  sqlText: null,
};

/** Changes the address of an order, after the customer confirms. */
export const CHANGE_ADDRESS: Spec = {
  ...GET_ORDER,
  title: 'Changing the address',
  description: 'Changes the delivery address of an order.',
  risk: 'write',
  confirmation: 'requester',
  confirmationTemplate: {
    en: { title: 'Change the address', body: 'Order {order_id} will go to {address}.' },
    fr: { title: "Changer l'adresse", body: 'La commande {order_id} ira à {address}.' },
  },
  inputSchema: {
    type: 'object',
    properties: {
      order_id: ORDER_ID,
      address: { type: 'string', maxLength: 200 },
      customer_id: { type: 'string' },
    },
    required: ['order_id', 'address', 'customer_id'],
    additionalProperties: false,
  },
  bindings: [{ parameter: 'customer_id', claim: 'customer.external_id' }],
  ownership: null,
  outputFields: ['/ok'],
  requestMapping: {
    method: 'POST',
    path: '/orders/{order_id}/address',
    body: { object: { address: { arg: 'address' }, customer: { arg: 'customer_id' } } },
  },
};

/** Refunds an order, which needs the approval of the support team. */
export const REFUND: Spec = {
  ...CHANGE_ADDRESS,
  title: 'Refunding the order',
  description: 'Refunds an order.',
  risk: 'destructive',
  confirmation: 'approval',
  confirmationTemplate: { en: { title: 'Refund', body: 'Order {order_id} will be refunded.' } },
  inputSchema: {
    type: 'object',
    properties: { order_id: ORDER_ID, customer_id: { type: 'string' } },
    required: ['order_id', 'customer_id'],
    additionalProperties: false,
  },
  requestMapping: {
    method: 'POST',
    path: '/orders/{order_id}/refund',
    body: { object: { customer: { arg: 'customer_id' } } },
  },
};

/** Connects the host app and gives the ID of the connector. */
export async function connectHost(
  server: TestServer,
  baseUrl: string,
  changes: Record<string, unknown> = {},
): Promise<{ id: string; assertionKey: string }> {
  const { connector, assertionKey } = await server.ok('createConnector', {
    token: server.admin,
    body: {
      name: 'Store',
      kind: 'http',
      baseUrl,
      allowPrivateNetwork: true,
      credential: 'Bearer host-credential',
      ...changes,
    },
  });
  return { id: connector.id, assertionKey };
}

/** Saves and publishes a tool, and gives its ID. */
export async function publishTool(
  server: TestServer,
  name: string,
  connectorId: string | null,
  spec: Spec,
  kind = 'http',
): Promise<string> {
  const version = await server.ok('saveTool', {
    token: server.admin,
    body: { name, kind, connectorId, spec },
  });
  await server.ok('publishTool', {
    token: server.admin,
    path: { id: version.toolId, versionId: version.id },
  });
  return version.toolId;
}

/** Publishes a version of an agent made from the live one. */
export async function publishAgent(
  server: TestServer,
  audience: Audience,
  change: (config: Loose) => Partial<Schemas['AgentInput']>,
): Promise<Loose> {
  const { items } = await server.ok('listAgentVersions', {
    token: server.admin,
    path: { audience },
  });
  const { config } = items.find((version: Loose) => version.published);
  const version = await server.ok('saveAgent', {
    token: server.admin,
    path: { audience },
    body: { ...config, ...change(config) },
  });
  return server.ok('publishAgent', { token: server.admin, path: { id: version.id }, body: {} });
}
