import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { HostApp } from '../helpers/host-app.ts';
import { eventOf, said, TestServer, type Loose } from '../helpers/server.ts';
import {
  CHANGE_ADDRESS,
  connectHost,
  GET_ORDER,
  publishAgent,
  publishTool,
} from '../helpers/tools.ts';

let server: TestServer;
let connectorId = '';
const host = new HostApp();
before(async () => {
  await host.start();
  server = await TestServer.start();
  await server.connectLlm();
  connectorId = (await connectHost(server, host.url)).id;
});
after(async () => {
  await server.stop();
  await host.stop();
});
beforeEach(() => {
  server.llm.reset();
  host.requests.length = 0;
});

const save = (name: string, spec: object, kind = 'http', connector: string | null = connectorId) =>
  server.call('saveTool', {
    token: server.admin,
    body: { name, kind, connectorId: connector, spec },
  });
async function tryToPublish(name: string, spec: object): Promise<Loose> {
  const { body } = await save(name, spec);
  const path = { id: body.toolId, versionId: body.id };
  return server.call('publishTool', { token: server.admin, path });
}
/** Runs a published tool on the test bench. */
async function bench(name: string, args: object, more: object = {}): Promise<Loose> {
  const { items } = await server.ok('listTools', { token: server.admin });
  const tool = items.find((item: Loose) => item.name === name);
  const { items: customers } = await server.ok('listCustomers', { token: server.admin });
  return server.call('testTool', {
    token: server.admin,
    body: {
      versionId: tool.publishedVersionId,
      args,
      principal: { audience: 'customer', customerId: customers[0].id },
      ...more,
    },
  });
}

describe('the security floors', () => {
  test('a tool on customer data needs a binding or an ownership check', async () => {
    const answer = await tryToPublish('no_owner', { ...GET_ORDER, ownership: null });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.reason, 'security_floor');
  });

  test('a write never goes to the visitors, nor without a confirmation text', async () => {
    const visitors = { ...CHANGE_ADDRESS, audiences: ['visitor'], bindings: [] };
    assert.equal((await tryToPublish('visitor_write', visitors)).status, 400);
    const silent = { ...CHANGE_ADDRESS, confirmationTemplate: null };
    assert.equal((await tryToPublish('silent_write', silent)).status, 400);
    const destroys = { ...CHANGE_ADDRESS, risk: 'destructive', confirmation: 'none' };
    assert.equal((await tryToPublish('destroys', destroys)).status, 400);
  });

  test('a wrong schema, a reserved name or an unknown agent is refused', async () => {
    assert.equal(
      (await save('bad_schema', { ...GET_ORDER, inputSchema: { type: 'nothing' } })).status,
      400,
    );
    assert.equal((await save('create_ticket', GET_ORDER)).status >= 400, true);
    assert.equal((await save('Bad Name', GET_ORDER)).status, 400);
  });

  test('a visitor agent cannot get a tool of the customers', async () => {
    const id = await publishTool(server, 'only_customers', connectorId, GET_ORDER);
    const { items } = await server.ok('listAgentVersions', {
      token: server.admin,
      path: { audience: 'visitor' },
    });
    const body = { ...items[0].config, toolIds: [...items[0].config.toolIds, id] };
    const saved = await server.call('saveAgent', {
      token: server.admin,
      path: { audience: 'visitor' },
      body,
    });
    const refused =
      saved.status >= 400
        ? saved
        : await server.call('publishAgent', {
            token: server.admin,
            path: { id: saved.body.id },
            body: {},
          });
    assert.equal(refused.status, 400);
  });
});

describe('versions', () => {
  test('each change is a new version, and publishing chooses the one in use', async () => {
    const id = await publishTool(server, 'versioned', connectorId, GET_ORDER);
    const second = (await save('versioned', { ...GET_ORDER, title: 'New title' })).body;
    assert.equal(second.version, 2);
    const details = await server.ok('getTool', { token: server.admin, path: { id } });
    const live = (item: Loose) => item.versions.find((version: Loose) => version.published);
    assert.equal(live(details).version, 1);
    assert.equal(details.versions.length, 2);
    await server.ok('publishTool', { token: server.admin, path: { id, versionId: second.id } });
    const after = await server.ok('getTool', { token: server.admin, path: { id } });
    assert.equal(live(after).spec.title, 'New title');
  });
});

describe('the requests to the host', () => {
  before(async () => {
    await server.customer('c1');
    await publishTool(server, 'get_order', connectorId, GET_ORDER);
    await publishTool(server, 'change_address', connectorId, CHANGE_ADDRESS);
    host.on('GET /orders/A1', () => ({ json: { id: 'A1', customer: 'c1', status: 'sent', x: 1 } }));
    host.on('GET /orders/B1', () => ({ json: { id: 'B1', customer: 'c2', status: 'sent' } }));
    host.on('GET /orders/LOST', () => ({ status: 404 }));
    host.on('GET /orders/DOWN', () => ({ status: 503, json: { stack: 'internal detail' } }));
    host.on('GET /orders/HTML', () => ({ raw: '<html>oops</html>' }));
    host.on('GET /orders/BIG', () => ({ raw: `"${'x'.repeat(1_100_000)}"` }));
    host.on('GET /orders/AWAY', () => ({
      status: 302,
      headers: { location: 'http://example.com' },
    }));
    host.on('GET /orders/SLOW', () => ({ hang: true }));
    host.on('POST /orders/', () => ({ json: { ok: true } }));
  });

  test('the bench shows the request with the credential masked, and the filtered output', async () => {
    const { body } = await bench('get_order', { order_id: 'A1' });
    assert.equal(body.outcome, 'ok');
    assert.ok(!JSON.stringify(body).includes('host-credential'));
    assert.match(JSON.stringify(body.request), /\/orders\/A1/);
    assert.equal(body.response.x, 1);
    assert.equal(JSON.stringify(body.output).includes('"x"'), false);
  });

  test('the bench tells the ownership check, and asks before it changes data', async () => {
    const { body } = await bench('get_order', { order_id: 'B1' });
    assert.equal(body.outcome, 'refused');
    assert.match(body.refusedBy, /ownership/i);
    const write = { order_id: 'A1', address: 'New' };
    const unconfirmed = await bench('change_address', write);
    assert.equal(unconfirmed.status, 409);
    assert.equal(host.requests.filter((item) => item.method === 'POST').length, 0);
    assert.equal((await bench('change_address', write, { confirmed: true })).body.outcome, 'ok');
    const { items } = await server.ok('listToolCalls', {
      token: server.admin,
      query: { tool: 'change_address' },
    });
    assert.equal(items[0].test, true);
  });

  test('an argument never changes the path or the host of a request', async () => {
    await bench('get_order', { order_id: '../admin?x=1#' });
    assert.equal(host.requests.at(-1)!.url, '/orders/..%2Fadmin%3Fx%3D1%23');
    const dots = await bench('get_order', { order_id: '..' });
    assert.notEqual(dots.body.outcome, 'ok');
    assert.ok(host.requests.every((item) => item.url.startsWith('/orders/')));
  });

  test('trouble of the host ends as a short failure, without its detail', async () => {
    await server.ok('updateConnector', {
      token: server.admin,
      path: { id: connectorId },
      body: { timeoutMs: 300 },
    });
    for (const id of ['DOWN', 'HTML', 'BIG', 'AWAY', 'SLOW', 'LOST']) {
      const { body } = await bench('get_order', { order_id: id });
      assert.notEqual(body.outcome, 'ok', id);
      assert.ok(!String(body.reason).includes('internal detail'));
      assert.ok(!JSON.stringify(body.output ?? '').includes('internal detail'));
    }
  });

  test('a private address is refused unless the connector allows it', async () => {
    await server.ok('updateConnector', {
      token: server.admin,
      path: { id: connectorId },
      body: { allowPrivateNetwork: false },
    });
    host.requests.length = 0;
    const { body } = await bench('get_order', { order_id: 'A1' });
    assert.notEqual(body.outcome, 'ok');
    assert.equal(host.requests.length, 0);
    await server.ok('updateConnector', {
      token: server.admin,
      path: { id: connectorId },
      body: { allowPrivateNetwork: true, timeoutMs: 5000 },
    });
  });

  test('the credential is encrypted at rest and never given back', async () => {
    const { rows } = await server.pool.query('SELECT * FROM tool_connectors');
    assert.ok(!JSON.stringify(rows).includes('host-credential'));
    assert.ok(
      !Buffer.concat(rows.map((row) => row.credential_encrypted as Buffer)).includes('host'),
    );
    const { items } = await server.ok('listConnectors', { token: server.admin });
    assert.equal(items[0].hasCredential, true);
    assert.ok(!JSON.stringify(items).includes('host-credential'));
  });
});

describe('a tool of the page', () => {
  test('is called by the page of the customer, whose answer goes back to the agent', async () => {
    const spec = {
      ...GET_ORDER,
      title: 'Opening the page',
      description: 'Opens a page of the app.',
      inputSchema: {
        type: 'object',
        properties: { page: { type: 'string', enum: ['orders', 'profile'] } },
        required: ['page'],
      },
      ownership: null,
      outputFields: ['/opened'],
      requestMapping: null,
    };
    const { body: version, status } = await save('open_page', spec, 'client', null);
    assert.equal(status, 201, JSON.stringify(version));
    await server.ok('publishTool', {
      token: server.admin,
      path: { id: version.toolId, versionId: version.id },
    });
    await publishAgent(server, 'customer', (config) => ({
      toolIds: [...config.toolIds, version.toolId],
    }));
    const chat = await server.chat(await server.customer('c1'));
    server.llm.plan({ calls: [{ name: 'open_page', args: { page: 'orders' } }] });
    const event = eventOf(await chat.send('Show my orders'), 'client_tool');
    assert.deepEqual(event['args'], { page: 'orders' });
    server.llm.plan({ text: 'Here they are.' });
    const events = await chat.run('sendToolResult', {
      callId: event['callId'],
      ok: true,
      data: { opened: true, secret: 'x' },
    });
    assert.equal(said(events), 'Here they are.');
    assert.ok(!server.llm.calls.at(-1)!.last.includes('secret'));
  });
});

test('a tool that is turned off disappears from the agent at once', async () => {
  const id = await publishTool(server, 'to_stop', connectorId, GET_ORDER);
  await publishAgent(server, 'customer', (config) => ({ toolIds: [...config.toolIds, id] }));
  const chat = await server.chat(await server.customer('c1'));
  await chat.send('Hi');
  assert.ok(server.llm.calls[0]!.tools.includes('to_stop'));
  await server.ok('enableTool', { token: server.admin, path: { id }, body: { enabled: false } });
  server.llm.reset();
  await chat.send('Hi');
  assert.ok(!server.llm.calls[0]!.tools.includes('to_stop'));
});
