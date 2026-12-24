import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createStore } from '../helpers/database.ts';
import { eventOf, TestServer, type Loose } from '../helpers/server.ts';
import { publishAgent } from '../helpers/tools.ts';

let server: TestServer;
let store: Awaited<ReturnType<typeof createStore>>;
let connectorId = '';
let policy: Loose;
before(async () => {
  [server, store] = await Promise.all([TestServer.start(), createStore()]);
  await server.connectLlm();
  const { connector } = await server.ok('createConnector', {
    token: server.admin,
    body: {
      name: 'Store database',
      kind: 'database',
      allowPrivateNetwork: true,
      readDatabaseUrl: store.readUrl,
      writeDatabaseUrl: store.writeUrl,
    },
  });
  connectorId = connector.id;
});
after(async () => {
  await server.stop();
  await store.drop();
});
beforeEach(() => server.llm.reset());

const path = () => ({ id: connectorId });
const call = (name: string, args: Record<string, unknown>) => ({ calls: [{ name, args }] });

test('the setup assistant reads the schema and drafts a careful policy', async () => {
  const schema = await server.ok('getDatabaseSchema', { token: server.admin, path: path() });
  assert.ok(schema.tables.some((table: Loose) => table.name.endsWith('orders')));
  const draft = await server.ok('suggestDataPolicy', { token: server.admin, path: path() });
  assert.match(draft.customerTable, /customers$/);
  assert.equal(draft.customerKeyColumn, 'external_id');
  const resource = (name: string) =>
    draft.resources.find((item: Loose) => item.tableName.endsWith(name));
  assert.equal(resource('orders').scope, 'owned');
  assert.equal(resource('order_lines').ownershipPath.length, 2);
  assert.equal(resource('products').protected, true);
  const readable = JSON.stringify(draft.resources);
  assert.ok(!readable.includes('"password_hash","read":["'));
});

test('a policy that would show a secret or write a protected table is refused', async () => {
  const draft = await server.ok('suggestDataPolicy', { token: server.admin, path: path() });
  const products = draft.resources.find((item: Loose) => item.label === 'products');
  const body = {
    customerTable: draft.customerTable,
    customerKeyColumn: draft.customerKeyColumn,
    resources: [
      {
        ...products,
        operations: { admin: ['read', 'update'] },
        columns: [{ name: 'price_cents', read: ['admin'], write: ['admin'], filter: [] }],
      },
    ],
  };
  const review = await server.ok('createDataPolicy', { token: server.admin, path: path(), body });
  assert.ok(review.problems.length > 0);
  const refused = await server.call('publishDataPolicy', {
    token: server.admin,
    path: { id: review.id },
  });
  assert.equal(refused.status, 400);
});

test('publishing the policy publishes its tools', async () => {
  const draft = await server.ok('suggestDataPolicy', { token: server.admin, path: path() });
  const table = draft.resources.find((item: Loose) => item.label === 'orders').tableName;
  const all = ['customer', 'admin'];
  const body = {
    customerTable: draft.customerTable,
    customerKeyColumn: draft.customerKeyColumn,
    resources: [
      {
        tableName: table,
        label: 'orders',
        description: 'Orders of the store',
        scope: 'owned',
        ownershipPath: [
          { column: 'customer_id', references: { table: draft.customerTable, column: 'id' } },
        ],
        protected: false,
        operations: { customer: ['read', 'update'], admin: ['read', 'update'] },
        columns: [
          { name: 'id', read: all, write: [], filter: all },
          { name: 'number', read: all, write: [], filter: all },
          { name: 'status', read: all, write: ['admin'], filter: all },
          {
            ...{ name: 'shipping_address', read: all, write: all, filter: [] },
            constraints: { maxLength: 100 },
          },
          { name: 'internal_note', read: ['admin'], write: [], filter: [] },
        ],
        redactedColumns: ['shipping_address'],
      },
    ],
  };
  policy = await server.ok('createDataPolicy', { token: server.admin, path: path(), body });
  assert.deepEqual(policy.problems, []);
  const names = policy.tools.map((tool: Loose) => tool.name);
  assert.ok(names.includes('find_orders') && names.includes('update_order'), names.join());
  await server.ok('publishDataPolicy', { token: server.admin, path: { id: policy.id } });
  const { items } = await server.ok('listTools', { token: server.admin });
  const ids = (audience: string) =>
    items
      .filter(
        (tool: Loose) => tool.kind === 'database' && tool.published.audiences.includes(audience),
      )
      .map((tool: Loose) => tool.id);
  for (const audience of ['customer', 'admin'] as const) {
    await publishAgent(server, audience, (config) => ({
      toolIds: [...config.toolIds, ...ids(audience)],
    }));
  }
});

describe('a customer', () => {
  test('finds their own rows only, with the columns of their audience', async () => {
    const chat = await server.chat(await server.customer('alice'));
    server.llm.plan(call('find_orders', {}), { text: 'Three orders.' });
    await chat.send('My orders?');
    const { last } = server.llm.calls.at(-1)!;
    assert.match(last, /S-1001/);
    assert.ok(!last.includes('S-2001') && !last.includes('Check the stock'));
  });

  test('is told "not found" for the row of somebody else', async () => {
    const chat = await server.chat(await server.customer('alice'));
    server.llm.plan(call('get_order', { id: 4 }), { text: 'Sorry.' });
    await chat.send('Order 4?');
    assert.match(server.llm.calls.at(-1)!.last, /not found/i);
    server.llm.plan(call('update_order', { id: 4, shipping_address: 'Mine' }), { text: 'Sorry.' });
    const events = await chat.send('Change order 4');
    assert.ok(!events.some((event) => event.type === 'action'));
  });

  test('cannot filter or write a column that is not theirs, nor inject SQL', async () => {
    const chat = await server.chat(await server.customer('alice'));
    for (const args of [
      { internal_note: 'x' },
      { number: "S-1001' OR '1'='1" },
      { number_contains: '%' },
    ]) {
      server.llm.plan(call('find_orders', args), { text: 'Nothing.' });
      await chat.send('Search');
      assert.ok(!server.llm.calls.at(-1)!.last.includes('S-2001'));
    }
    server.llm.plan(call('update_order', { id: 1, status: 'delivered' }), { text: 'No.' });
    const events = await chat.send('Change the status');
    assert.ok(!events.some((event) => event.type === 'action'));
  });

  test('sees before and after on the card, and the change runs once confirmed', async () => {
    const chat = await server.chat(await server.customer('alice'));
    server.llm.plan(call('update_order', { id: 1, shipping_address: '1 New road' }));
    const { action } = eventOf(await chat.send('Send it to 1 New road'), 'action') as Loose;
    assert.deepEqual(action.changes, [
      { field: 'shipping_address', before: '12 rue des Lilas', after: '1 New road' },
    ]);
    server.llm.plan({ text: 'Done.' });
    await chat.decide('confirm', action.id);
    const [row] = await store.query('SELECT shipping_address FROM orders WHERE id = 1');
    assert.equal(row!['shipping_address'], '1 New road');
    const { rows } = await server.pool.query('SELECT * FROM tool_calls');
    assert.ok(!JSON.stringify(rows).includes('1 New road'), 'the trail keeps no redacted value');
  });

  test('gets a new card when the row changed since the first one', async () => {
    const chat = await server.chat(await server.customer('alice'));
    server.llm.plan(call('update_order', { id: 1, shipping_address: '2 Other road' }));
    const { action } = eventOf(await chat.send('Send it to 2 Other road'), 'action') as Loose;
    await store.query(`UPDATE orders SET shipping_address = 'Changed by the team' WHERE id = 1`);
    server.llm.respond(() => ({ text: 'It changed in the meantime.' }));
    await chat.decide('confirm', action.id);
    const [row] = await store.query('SELECT shipping_address FROM orders WHERE id = 1');
    assert.equal(row!['shipping_address'], 'Changed by the team');
  });
});

test('the staff changes the rows of any customer, by their keys', async () => {
  const chat = await server.chat(server.admin);
  const { items } = await server.ok('listTools', { token: server.admin });
  const update = items.find(
    (tool: Loose) =>
      tool.name.startsWith('update_order') && tool.published.audiences[0] === 'admin',
  );
  const rows = [{ id: 1 }, { id: 4 }];
  server.llm.plan(call(update.name, { rows, status: 'sent' }));
  const { action } = eventOf(await chat.send('Mark 1 and 4 as sent'), 'action') as Loose;
  server.llm.plan({ text: 'Done.' });
  await chat.decide('confirm', action.id);
  const sent = await store.query(`SELECT id FROM orders WHERE status = 'sent' ORDER BY id`);
  assert.deepEqual(sent, [{ id: 1 }, { id: 4 }]);
});

test('a customer cannot give a row away, even when the policy lets them write its owner', async () => {
  await store.query('GRANT UPDATE (customer_id) ON orders TO escale_write');
  const [orders] = policy.resources;
  const { customerTable, customerKeyColumn } = policy;
  const column = { name: 'customer_id', read: [], write: ['customer'], filter: [] };
  const { id: _id, ...resource } = orders;
  const careless = await server.ok('createDataPolicy', {
    token: server.admin,
    path: path(),
    body: {
      ...{ customerTable, customerKeyColumn },
      resources: [{ ...resource, columns: [...resource.columns, column] }],
    },
  });
  await server.ok('publishDataPolicy', { token: server.admin, path: { id: careless.id } });
  const chat = await server.chat(await server.customer('alice'));
  server.llm.plan(call('update_order', { id: 1, customer_id: 2 }));
  const { action } = eventOf(await chat.send('Give it to Bruno'), 'action') as Loose;
  server.llm.respond(() => ({ text: 'Sorry.' }));
  await chat.decide('confirm', action.id);
  const { status } = await server.ok('getAction', {
    token: server.admin,
    path: { id: action.id },
  });
  assert.equal(status, 'failed');
  const [row] = await store.query('SELECT customer_id FROM orders WHERE id = 1');
  assert.equal(row!['customer_id'], 1);
});

test('a renamed column stops the tools until the policy is published again', async () => {
  await store.query('ALTER TABLE orders RENAME COLUMN shipping_address TO address');
  const chat = await server.chat(await server.customer('alice'));
  server.llm.respond(() => ({ text: 'Not now.' }));
  server.llm.plan(call('find_orders', {}));
  await chat.send('My orders?');
  await server.drain('nightly');
  const { items } = await server.ok('listTools', { token: server.admin });
  const tools = items.filter((tool: Loose) => tool.kind === 'database');
  assert.ok(tools.every((tool: Loose) => !tool.enabled));
});
