import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createStore } from '../helpers/database.ts';
import { eventOf, PASSWORD, said, TestServer, WEB_ORIGIN, type Loose } from '../helpers/server.ts';

let server: TestServer;
let support = '';
before(async () => {
  server = await TestServer.start();
  await server.connectLlm();
  await server.connectEmail();
  support = await server.staff('Ann');
});
after(() => server.stop());
beforeEach(() => {
  server.llm.reset();
  server.smtp.emails.length = 0;
});

const call = (name: string, args: Record<string, unknown>) => ({ calls: [{ name, args }] });
/** Asks the admin agent one thing for which it calls one tool. */
async function ask(token: string, name: string, args: Record<string, unknown>) {
  const chat = await server.chat(token);
  server.llm.plan(call(name, args), { text: 'Here.' });
  const events = await chat.send('Please');
  return { chat, events, result: server.llm.calls.at(-1)!.last };
}
const openTicket = async (customer: string): Promise<Loose> =>
  server.ok('createTicket', {
    token: await server.customer(customer),
    body: { category: 'order', subject: 'Lost parcel', description: 'It never came.' },
  });

describe('the admin agent', () => {
  test('reads tickets, customers, approvals, usage and reports', async () => {
    const ticket = await openTicket('c1');
    assert.match((await ask(server.admin, 'list_tickets', { tab: 'all' })).result, /Lost parcel/);
    const details = await ask(server.admin, 'get_ticket_details', { ticket: ticket.label });
    assert.match(details.result, /never came/);
    assert.match(
      (await ask(server.admin, 'find_customers', { search: 'c1' })).result,
      /c1@example/,
    );
    const today = server.clock.now().toISOString().slice(0, 10);
    for (const name of ['get_report', 'get_topics', 'get_usage']) {
      const { result } = await ask(server.admin, name, { from: today, to: today });
      assert.ok(!/unavailable|refused/i.test(result), `${name}: ${result}`);
    }
    const failed = await ask(server.admin, 'list_failed_actions', { outcome: 'failed' });
    assert.ok(!/unavailable|refused/i.test(failed.result), failed.result);
    for (const name of [
      'list_approvals',
      'list_staff',
      'list_knowledge_gaps',
      'list_configured_tools',
      'get_settings',
    ]) {
      const { result } = await ask(server.admin, name, {});
      assert.ok(!/unavailable|refused|does not exist/i.test(result), `${name}: ${result}`);
    }
  });

  test('gives a support member the tools of their role only', async () => {
    const chat = await server.chat(support);
    await chat.send('Hello');
    const { tools } = server.llm.calls[0]!;
    assert.ok(tools.includes('list_tickets'));
    for (const name of ['draft_tool', 'propose_settings', 'invite_staff', 'get_settings']) {
      assert.ok(!tools.includes(name), name);
    }
  });

  test('assigns tickets once the person confirms', async () => {
    const ticket = await openTicket('c2');
    const { id } = await server.ok('getMe', { token: support });
    const { chat, events } = await ask(server.admin, 'assign_tickets', {
      tickets: [ticket.label],
      staff_id: id,
    });
    const { action } = eventOf(events, 'action') as Loose;
    server.llm.reset();
    server.llm.plan({ text: 'Assigned.' });
    assert.equal(said(await chat.decide('confirm', action.id)), 'Assigned.');
    const after = await server.ok('getTicket', { token: support, path: { id: ticket.id } });
    assert.equal(after.ticket.staff.assigneeName, 'Ann');
  });

  test('sends an email to a customer by their ID, three an hour at most', async () => {
    await server.customer('mail');
    const { items } = await server.ok('listCustomers', {
      token: server.admin,
      query: { q: 'mail' },
    });
    const send = async (): Promise<string> => {
      const { chat, events } = await ask(server.admin, 'send_customer_email', {
        customer_id: items[0].id,
        subject: 'Your parcel',
        body: 'It is on its way.',
      });
      const { action } = eventOf(events, 'action') as Loose;
      assert.match(JSON.stringify(action), /It is on its way/);
      await chat.decide('confirm', action.id);
      return (await server.ok('getAction', { token: server.admin, path: { id: action.id } }))
        .status;
    };
    assert.deepEqual(
      [await send(), await send(), await send()],
      ['executed', 'executed', 'executed'],
    );
    assert.equal(
      server.smtp.emails.filter((item) => item.to.includes('mail@example.com')).length,
      3,
    );
    assert.equal(await send(), 'failed');
  });

  test('prepares a draft with a link to its review page, and publishes nothing', async () => {
    await server.ok('createCollection', { token: server.admin, body: { name: 'Help' } });
    const document = await ask(server.admin, 'draft_document', {
      collection: 'Help',
      language: 'en',
      title: 'Spare parts',
      body: 'We keep spare parts for ten years.',
    });
    assert.match(document.result, /\/admin\/#\/knowledge\/documents\//, document.result);
    const { items } = await server.ok('listDocuments', { token: server.admin });
    assert.equal(items.find((item: Loose) => item.title === 'Spare parts').status, 'draft');
    const settings = await ask(server.admin, 'propose_settings', {
      values: { ticketOverdueHours: 6 },
    });
    assert.match(settings.result, /settings\/general\?proposal=/, settings.result);
    const general = await server.ok('getGeneralSettings', { token: server.admin });
    assert.notEqual(general.ticketOverdueHours, 6);
  });
});

describe('the drafts of the admin agent', () => {
  const draft = async (name: string, args: Record<string, unknown>): Promise<Loose> => {
    const { result } = await ask(server.admin, name, args);
    assert.match(result, /"review":"[^"]*\/admin\/#\//, result);
    return JSON.parse(/\{.*\}/s.exec(result)![0]) as Loose;
  };
  const versions = async () =>
    (
      await server.ok('listAgentVersions', {
        token: server.admin,
        path: { audience: 'customer' },
      })
    ).items as Loose[];

  test('hold a tool that calls the host, valid as it is', async () => {
    await server.ok('createConnector', {
      token: server.admin,
      body: { name: 'Store', kind: 'http', baseUrl: 'https://store.example.com' },
    });
    const saved = await draft('draft_tool', {
      ...{ name: 'cancel_order', kind: 'http', connector: 'store', title: 'Cancelling' },
      ...{ description: 'Cancels an order.', audiences: ['customer'], risk: 'write' },
      confirmation: 'requester',
      parameters: [
        { name: 'order_id', type: 'string', description: 'Order', required: true },
        { name: 'customer_id', type: 'string', description: 'Customer', required: true },
      ],
      ...{ method: 'POST', path: '/orders/{order_id}/cancel', body: ['customer_id'] },
      bindings: [{ parameter: 'customer_id', claim: 'customer.external_id' }],
      ...{ outputs: ['/status'], card_title: 'Cancel', card_body: 'Cancel order {order_id}.' },
    });
    assert.deepEqual(saved['to_fix_before_publishing'], []);
    const { items } = await server.ok('listTools', { token: server.admin });
    const tool = items.find((item: Loose) => item.name === 'cancel_order');
    assert.equal(tool.publishedVersionId, null);
  });

  test('hold an agent and its procedures, one change after the other', async () => {
    const live = (await versions()).find((item) => item.published)!;
    await draft('draft_agent', {
      audience: 'customer',
      handover_keywords: ['court'],
      max_steps: 5,
    });
    await draft('draft_procedure', {
      audience: 'customer',
      name: 'Refund',
      trigger: 'They want their money back',
      steps: [{ title: 'Read', instructions: 'Read the request.' }],
      rules: [
        {
          tool: 'create_ticket',
          conditions: [{ fact: 'customer.plan', op: 'eq', value: 'pro' }],
          message: 'Only for the pro plan',
          on_refusal: 'explain',
        },
      ],
    });
    const [newest] = await versions();
    assert.equal(newest!.published, false);
    assert.equal(newest!.config.maxSteps, 5);
    assert.equal(newest!.config.procedures[0].name, 'Refund');
    assert.deepEqual(
      newest!.config.handoverRules.filter((item: Loose) => item.kind === 'keyword'),
      [{ kind: 'keyword', value: 'court' }],
    );
    assert.equal((await versions()).find((item) => item.published)!.id, live.id);
    const read = await ask(server.admin, 'get_agent', { audience: 'customer' });
    assert.match(read.result, /Refund/);
    const tool = await ask(server.admin, 'get_configured_tool', { name: 'create_ticket' });
    assert.match(tool.result, /create_ticket/);
  });

  test('hold a data policy written from the schema', async () => {
    const store = await createStore();
    try {
      await server.ok('createConnector', {
        token: server.admin,
        body: {
          ...{ name: 'Database', kind: 'database', allowPrivateNetwork: true },
          readDatabaseUrl: store.readUrl,
        },
      });
      const saved = await draft('draft_data_policy', {
        connector: 'Database',
        protected_tables: ['orders'],
      });
      const orders = saved['tables'].find((item: Loose) => item.table === 'orders');
      assert.deepEqual(orders, { table: 'orders', scope: 'owned', protected: true });
    } finally {
      await store.drop();
    }
  });
});

describe('the built-in tools of a customer', () => {
  test('open, read and complete their own requests, and email them', async () => {
    const token = await server.customer('tools');
    const chat = await server.chat(token);
    server.llm.plan(
      call('create_ticket', {
        category: 'order',
        subject: 'Broken lamp',
        summary: 'It is broken.',
      }),
    );
    const { action } = eventOf(await chat.send('My lamp is broken'), 'action') as Loose;
    assert.match(JSON.stringify(action), /Broken lamp/);
    server.llm.plan({ text: 'It is open.' });
    await chat.decide('confirm', action.id);
    const { items } = await server.ok('listTickets', { token });
    assert.equal(items[0].subject, 'Broken lamp');
    const { label } = items[0];
    const use = async (name: string, args: Record<string, unknown>): Promise<string> => {
      server.llm.reset();
      server.llm.plan(call(name, args), { text: 'Here.' });
      const events = await (await server.chat(token)).send('Please');
      const found = events.find((event) => event.type === 'action') as Loose;
      if (!found) return server.llm.calls.at(-1)!.last;
      await server.stream('confirmAction', { token, path: { id: found.action.id }, body: {} });
      return (await server.ok('getAction', { token, path: { id: found.action.id } })).status;
    };
    assert.match(await use('list_my_tickets', {}), /Broken lamp/);
    assert.match(await use('get_ticket', { ticket: label }), /broken/);
    assert.equal(
      await use('add_ticket_message', { ticket: label, message: 'It smokes' }),
      'executed',
    );
    assert.equal(await use('send_email', { subject: 'Summary', body: 'Your request' }), 'executed');
    assert.deepEqual(server.smtp.emails.at(-1)!.to, ['tools@example.com']);
    const other = await openTicket('somebody');
    assert.match(await use('get_ticket', { ticket: other.label }), /not found/i);
  });

  test('of a visitor send their message to the team', async () => {
    const token = await server.visitor();
    const chat = await server.chat(token);
    const args = { email: 'v@example.org', message: 'Do you sell lamps?' };
    server.llm.plan(call('contact_support', args));
    const { action } = eventOf(await chat.send('Ask the team'), 'action') as Loose;
    server.llm.plan({ text: 'Sent.' });
    await chat.decide('confirm', action.id);
    await server.drain();
    assert.ok(server.smtp.emails.some((email) => email.raw.includes('Do you sell lamps?')));
  });
});

describe('a destructive action of the staff', () => {
  test('asks for a new proof of identity once the last one is old', async () => {
    const [first, second] = [await openTicket('m1'), await openTicket('m1')];
    const merge = { ticket: second.label, into: first.label };
    const found = (await server.ok('listTools', { token: server.admin })).items.find(
      (tool: Loose) => tool.name === 'merge_tickets',
    );
    const { chat, events, result } = await ask(server.admin, 'merge_tickets', merge);
    const event = events.find((item) => item.type === 'action') as Loose;
    assert.ok(event, result);
    if (found.published.risk !== 'destructive') return;
    server.clock.advance({ minutes: 6 });
    const problem = await server.fails(403, 'confirmAction', {
      token: server.admin,
      path: { id: event.action.id },
      body: { state: chat.state },
    });
    assert.equal(problem.code, 'step_up_required');
    await server.fails(403, 'stepUp', { token: server.admin, body: { password: 'not this one!' } });
    const { accessToken } = await server.ok('stepUp', {
      token: server.admin,
      body: { password: PASSWORD },
    });
    server.admin = accessToken;
    await server.stream('confirmAction', {
      token: accessToken,
      path: { id: event.action.id },
      body: { state: chat.state },
    });
  });
});

describe('MCP', () => {
  let id = 0;
  async function rpc(
    token: string,
    method: string,
    params: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: Loose }> {
    id += 1;
    const response = await server.app.router.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const text = await response.text();
    const json = text.startsWith('{') ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? 'null');
    return { status: response.status, body: JSON.parse(json) as Loose };
  }
  const modern = (name: string, capabilities: object) => ({
    headers: { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': name },
    meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientCapabilities': capabilities,
      'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
    },
  });

  test('gives a staff member the tools of their role, and refuses the others', async () => {
    const { body } = await rpc(support, 'tools/list');
    const names = body.result.tools.map((tool: Loose) => tool.name);
    assert.ok(names.includes('list_tickets') && !names.includes('get_settings'));
    assert.equal((await rpc(await server.customer('c1'), 'tools/list')).status, 403);
    assert.equal((await rpc('nothing', 'tools/list')).status, 401);
    const foreign = { origin: 'https://evil.example' };
    assert.equal((await rpc(support, 'tools/list', {}, foreign)).status, 403);
    assert.equal((await rpc(support, 'tools/list', {}, { origin: WEB_ORIGIN })).status, 200);
  });

  test('a read answers at once, a write waits for a person in Escale', async () => {
    const ticket = await openTicket('mcp');
    const read = await rpc(server.admin, 'tools/call', {
      name: 'list_tickets',
      arguments: { tab: 'all' },
    });
    assert.match(read.body.result.content[0].text, /Lost parcel/);
    const { id: staffId } = await server.ok('getMe', { token: support });
    const args = { tickets: [ticket.label], staff_id: staffId };
    const write = await rpc(server.admin, 'tools/call', {
      name: 'assign_tickets',
      arguments: args,
    });
    const { pending } = JSON.parse(write.body.result.content[0].text) as Loose;
    const read2 = await server.ok('getTicket', { token: support, path: { id: ticket.id } });
    assert.equal(read2.ticket.staff.assigneeId, null);
    await server.stream('confirmAction', {
      token: server.admin,
      path: { id: pending.action_id },
      body: {},
    });
    const done = await server.ok('getTicket', { token: support, path: { id: ticket.id } });
    assert.equal(done.ticket.staff.assigneeId, staffId);
  });

  test('a recent client is asked for input, and its own answer decides nothing', async () => {
    const ticket = await openTicket('mcp2');
    const { id: staffId } = await server.ok('getMe', { token: support });
    const { headers, meta } = modern('assign_tickets', { elicitation: { url: {} } });
    const params = {
      name: 'assign_tickets',
      arguments: { tickets: [ticket.label], staff_id: staffId },
      _meta: meta,
    };
    const first = await rpc(server.admin, 'tools/call', params, headers);
    assert.equal(first.body.result?.resultType, 'input_required', JSON.stringify(first.body));
    const { requestState, inputRequests } = first.body.result;
    assert.match(JSON.stringify(inputRequests), /\/admin\/#\/actions\//);
    const answer = { inputResponses: { decision: { action: 'accept' } }, requestState };
    const second = await rpc(server.admin, 'tools/call', { ...params, ...answer }, headers);
    assert.equal(second.body.result.resultType, 'input_required');
    const before = await server.ok('getTicket', { token: support, path: { id: ticket.id } });
    assert.equal(before.ticket.staff.assigneeId, null);
    await server.stream('confirmAction', {
      token: server.admin,
      path: { id: requestState },
      body: {},
    });
    const third = await rpc(server.admin, 'tools/call', { ...params, ...answer }, headers);
    assert.match(third.body.result.content[0].text, /has run/);
  });

  test('an API key reads with its scope, and what it proposes waits for an approval', async () => {
    const { secret } = await server.ok('createApiKey', {
      token: server.admin,
      body: { name: 'MCP', scopes: ['mcp:tools'] },
    });
    const { body } = await rpc(secret, 'tools/list');
    const names = body.result.tools.map((tool: Loose) => tool.name);
    assert.ok(!names.includes('assign_tickets') && !names.includes('approve_action'));
    const unknown = await rpc(secret, 'tools/call', { name: 'assign_tickets', arguments: {} });
    assert.ok(unknown.body.error);
  });
});
