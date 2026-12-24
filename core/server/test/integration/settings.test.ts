import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import { HostApp } from '../helpers/host-app.ts';
import { eventOf, TestServer, type Loose } from '../helpers/server.ts';

let server: TestServer;
const host = new HostApp();
before(async () => {
  await host.start();
  server = await TestServer.start();
});
after(async () => {
  await server.stop();
  await host.stop();
});
beforeEach(() => {
  server.llm.reset();
  host.requests.length = 0;
});
const admin = () => ({ token: server.admin });

describe('settings', () => {
  test('what a client needs is public, and holds no secret', async () => {
    const config = await server.ok('getPublicConfig');
    assert.ok(config.categories.length > 0);
    assert.ok(!/secret|smtp|budget/i.test(JSON.stringify(config)));
  });

  test('a change is checked, applied at once, and audited with its fields', async () => {
    await server.fails(400, 'updateGeneralSettings', { ...admin(), body: { languages: ['fr'] } });
    await server.fails(400, 'updateGeneralSettings', {
      ...admin(),
      body: { publicBaseUrl: 'ftp://x' },
    });
    await server.ok('updateGeneralSettings', { ...admin(), body: { instanceName: 'My store' } });
    assert.equal((await server.ok('getPublicConfig')).instanceName, 'My store');
    const { items } = await server.ok('listAuditLog', admin());
    assert.ok(items.some((item: Loose) => JSON.stringify(item.changes ?? '').includes('My store')));
  });

  test('a theme that nobody can read is refused with a suggestion', async () => {
    const light = {
      primary: '#FFEE00',
      onPrimary: '#FFFFFF',
      background: '#FFFFFF',
      surface: '#F5F5F5',
      text: '#111111',
    };
    const problem = await server.fails(400, 'updateTheme', {
      ...admin(),
      body: { colors: { light } },
    });
    assert.match(JSON.stringify(problem), /#[0-9A-Fa-f]{6}/);
    const fine = { ...light, primary: '#0A5C99' };
    const theme = await server.ok('updateTheme', { ...admin(), body: { colors: { light: fine } } });
    assert.equal(theme.colors.light.primary, '#0A5C99');
  });

  test('a logo is an image, served to everybody', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    await server.fails(400, 'setLogo', { ...admin(), file: { name: 'a.svg', data: '<svg/>' } });
    await server.ok('setLogo', { ...admin(), file: { name: 'a.png', data: png } });
    const response = await server.send('getLogo');
    assert.equal(response.headers.get('content-type'), 'image/png');
    await response.arrayBuffer();
    await server.ok('deleteLogo', admin());
    await server.fails(404, 'getLogo');
  });

  test('the key of a model provider is encrypted, and a weak model is refused', async () => {
    const provider = await server.connectLlm();
    const { items } = await server.ok('listLlmProviders', admin());
    assert.equal(items[0].hasApiKey, true);
    assert.ok(!JSON.stringify(items).includes('fake-key'));
    const { rows } = await server.pool.query('SELECT * FROM llm_providers');
    assert.ok(!JSON.stringify(rows).includes('fake-key'));
    server.llm.respond(() => ({ status: 400 }));
    const capabilities = await server.ok('testLlmModel', {
      ...admin(),
      path: { id: provider },
      body: { model: 'x', embeddings: true },
    });
    assert.equal(capabilities.embeddings, true);
  });
});

describe('the budget of the models', () => {
  test('is counted, and stops the agent with one alert to the administrators', async () => {
    await server.connectEmail();
    const token = await server.customer('c1');
    const chat = await server.chat(token);
    await chat.send('Hi');
    const today = server.clock.now().toISOString().slice(0, 10);
    const usage = await server.ok('getUsage', { ...admin(), query: { from: today, to: today } });
    const agent = usage.items.find((item: Loose) => item.task === 'agent');
    assert.ok(agent.inputTokens >= 100 && agent.costMicros > 0);
    await server.ok('updateGeneralSettings', { ...admin(), body: { llmMonthlyBudgetMicros: 1 } });
    server.llm.reset();
    for (let index = 0; index < 2; index += 1) {
      const other = await server.chat(token);
      const events = await other.send('Hi');
      eventOf(events, 'error');
    }
    assert.equal(server.llm.calls.length, 0);
    await server.drain();
    const alerts = server.smtp.emails.filter((email) => /budget/i.test(email.raw));
    assert.equal(alerts.length, 1);
    await server.ok('updateGeneralSettings', {
      ...admin(),
      body: { llmMonthlyBudgetMicros: null },
    });
  });
});

test('a failing provider is replaced by the fallback after two tries', async () => {
  const [main, second] = [await server.connectLlm(), await server.connectLlm()];
  await server.ok('setTaskModel', {
    ...admin(),
    path: { task: 'agent' },
    body: {
      ...{ providerId: main, model: 'main', inputPriceMicros: null, outputPriceMicros: null },
      ...{ fallbackProviderId: second, fallbackModel: 'spare' },
    },
  });
  const chat = await server.chat(await server.customer('c1'));
  server.llm.reset();
  server.llm.respond((call) =>
    call.model === 'main' ? { status: 503 } : { text: 'From the spare.' },
  );
  assert.equal(eventOf(await chat.send('Hi'), 'message')['text'], 'From the spare.');
  assert.equal(server.llm.calls.filter((call) => call.model === 'main').length, 2);
  assert.ok(JSON.stringify(server.logs).includes('fallback'));
});

describe('webhooks', () => {
  const verify = (secret: string, request: { raw: string; headers: Loose }): boolean => {
    const [, time, signature] = /^t=(\d+),v1=(\w+)$/.exec(request.headers['escale-signature'])!;
    const expected = createHmac('sha256', secret).update(`${time}.${request.raw}`).digest('hex');
    return expected === signature;
  };

  test('an event is signed, retried after a failure, and shown in the log', async () => {
    const { webhook, secret } = await server.ok('createWebhook', {
      ...admin(),
      body: { url: `${host.url}/hook`, events: ['ticket.created'] },
    });
    let failing = true;
    host.on('POST /hook', () => ({ status: failing ? 500 : 200 }));
    await server.ok('createTicket', {
      token: await server.customer('c1'),
      body: { category: 'order', subject: 'Hidden subject', description: 'Hidden text' },
    });
    await server.drain();
    assert.equal(host.requests.length, 1);
    assert.ok(verify(secret, host.requests[0]!));
    assert.ok(!host.requests[0]!.raw.includes('Hidden text'));
    failing = false;
    await server.drain('webhook.deliver');
    const { items } = await server.ok('listWebhookDeliveries', {
      ...admin(),
      path: { id: webhook.id },
    });
    assert.equal(items[0].status, 'delivered');
    assert.equal(items[0].attempts, 2);
    host.requests.length = 0;
    await server.ok('testWebhook', { ...admin(), path: { id: webhook.id } });
    await server.drain();
    assert.equal(host.requests.length, 1);
    await server.ok('deleteWebhook', { ...admin(), path: { id: webhook.id } });
  });
});

describe('privacy', () => {
  test('an export holds the data of the customer, and an erasure removes it everywhere', async () => {
    const { secret } = await server.ok('createApiKey', {
      ...admin(),
      body: { name: 'Privacy', scopes: ['privacy:manage'] },
    });
    const token = await server.customer('gone', { name: 'Zelda Unique' });
    const ticket = await server.ok('createTicket', {
      token,
      body: { category: 'order', subject: 'A unique subject', description: 'A unique sentence' },
    });
    const run = async (kind: string): Promise<string> => {
      const request = await server.ok('createPrivacyRequest', {
        token: secret,
        body: { kind, customerExternalId: 'gone' },
      });
      await server.drain();
      const state = await server.ok('getPrivacyRequest', {
        token: secret,
        path: { id: request.id },
      });
      assert.equal(state.status, 'done');
      return request.id;
    };
    const id = await run('export');
    const response = await server.send('getPrivacyArchive', { token: secret, path: { id } });
    const archive = await response.text();
    for (const text of ['Zelda Unique', 'A unique sentence', 'gone@example.com']) {
      assert.ok(archive.includes(text), text);
    }
    await run('erasure');
    await server.fails(401, 'getMe', { token });
    const { rows: tables } = await server.pool.query<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    for (const { name } of tables) {
      const { rows } = await server.pool.query(
        `SELECT 1 FROM "${name}" t WHERE t::text ~* 'zelda unique|a unique|gone@example'`,
      );
      assert.equal(rows.length, 0, name);
    }
    const { rows } = await server.pool.query('SELECT status FROM tickets WHERE id = $1', [
      ticket.id,
    ]);
    assert.equal(rows.length, 1, 'the statistics keep the ticket');
  });
});

describe('reports', () => {
  test('they count the resolutions, the actions, the times and the opinions', async () => {
    const chat = await server.chat(await server.customer('r1'));
    server.llm.plan({ text: 'Done.', calls: [{ name: 'mark_resolved', args: {} }] });
    const events = await chat.send('Thanks');
    await server.ok('rateAnswer', {
      token: await server.customer('r1'),
      body: {
        state: chat.state,
        messageId: eventOf(events, 'message')['messageId'],
        helpful: true,
      },
    });
    await chat.resolve(true);
    const today = server.clock.now().toISOString().slice(0, 10);
    const query = { from: today, to: today };
    const report = await server.ok('getReport', { ...admin(), query });
    assert.ok(report.overall.started >= 1);
    assert.ok(report.overall.confirmed >= 1);
    assert.ok(report.overall.resolutionRate > 0 && report.overall.resolutionRate <= 1);
    assert.equal(report.ratings.answers.helpful, 1);
    assert.ok(report.ticketsCreated >= 1);
    await server.fails(400, 'getReport', { ...admin(), query: { from: today, to: '2020-01-01' } });
  });

  test('topics are counted without any text, renamed and merged', async () => {
    const topic = await server.ok('createTopic', { ...admin(), body: { name: 'Delivery' } });
    const other = await server.ok('createTopic', { ...admin(), body: { name: 'Shipping' } });
    server.llm.structure(() => ({
      ...{ procedure: 'none', topic: 'Shipping', category: 'order' },
      ...{ negative: false, injection: false },
    }));
    const chat = await server.chat(await server.customer('r2'));
    await chat.send('Where is my parcel?');
    await server.ok('mergeTopic', {
      ...admin(),
      path: { id: other.id },
      body: { intoId: topic.id },
    });
    const today = server.clock.now().toISOString().slice(0, 10);
    const { items } = await server.ok('getTopicFigures', {
      ...admin(),
      query: { from: today, to: today },
    });
    assert.equal(items.find((item: Loose) => item.name === 'Delivery').started, 1);
  });
});

test('the night deletes old tickets with their files, and plans the next night', async () => {
  const token = await server.customer('old');
  const ticket = await server.ok('createTicket', {
    token,
    body: { category: 'order', subject: 'Old', description: 'Old' },
  });
  await server.ok('setTicketStatus', {
    token,
    path: { id: ticket.id },
    body: { status: 'solved' },
  });
  await server.advance({ days: 800 });
  await server.drain('nightly');
  await server.fails(404, 'getTicket', { ...admin(), path: { id: ticket.id } });
  const { rows } = await server.pool.query(
    `SELECT 1 FROM jobs WHERE kind = 'nightly' AND status = 'queued'`,
  );
  assert.equal(rows.length, 1);
});

test('two instances that start together migrate once', async () => {
  const { rows } = await server.pool.query('SELECT count(*)::int AS count FROM schema_migrations');
  await Promise.all([server.app.prepare(), server.app.prepare()]);
  const again = await server.pool.query('SELECT count(*)::int AS count FROM schema_migrations');
  assert.deepEqual(again.rows, rows);
});
