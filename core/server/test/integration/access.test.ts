import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Contract } from '../../src/rest/contract.ts';
import type { OperationId } from '../../src/rest/types.ts';
import { TestServer } from '../helpers/server.ts';

const ID = '01890000-0000-7000-8000-000000000000';
const contract = new Contract();
let server: TestServer;
before(async () => {
  server = await TestServer.start();
});
after(() => server.stop());

/** Sends an empty request to an operation, with a plausible path. */
async function statusOf(operation: Contract['operations'][number], token?: string) {
  const names = [...operation.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!);
  const values: Record<string, string> = { audience: 'customer', task: 'agent' };
  const path = Object.fromEntries(names.map((name) => [name, values[name] ?? ID]));
  const response = await server.send(operation.id as OperationId, {
    token,
    path,
    ...(operation.checkBody ? { body: {} } : {}),
  });
  await response.body?.cancel();
  return response.status;
}

test('every operation that is not public refuses an unknown requester', async () => {
  for (const operation of contract.operations) {
    if (operation.access.includes('public')) continue;
    assert.equal(await statusOf(operation), 401, operation.id);
    assert.equal(await statusOf(operation, 'esk_wrong'), 401, operation.id);
  }
});

test('every operation refuses each kind of requester that its contract does not name', async () => {
  const key = await server.ok('createApiKey', {
    token: server.admin,
    body: { name: 'No scope of use', scopes: ['mcp:tools'] },
  });
  const requesters: [string, string][] = [
    ['visitor', await server.visitor()],
    ['customer', await server.customer('c1')],
    ['staff', await server.staff('Sam')],
    ['api_key:mcp:tools', key.secret],
  ];
  for (const operation of contract.operations) {
    if (operation.access.some((rule) => rule === 'public' || rule === 'any')) continue;
    for (const [kind, token] of requesters) {
      const status = await statusOf(operation, token);
      if (operation.access.includes(kind)) assert.notEqual(status, 401, `${operation.id} ${kind}`);
      else assert.equal(status, 403, `${operation.id} refuses ${kind}`);
    }
  }
});

test('a wrong request names the field at fault and nothing internal', async () => {
  const problem = await server.fails(400, 'createStaff', {
    token: server.admin,
    body: { email: 'not an email', name: 'X', role: 'admin', language: 'en' },
  });
  assert.ok(problem.fields?.['email']);
  const extra = await server.fails(400, 'listTickets', {
    token: server.admin,
    query: { surprise: '1' },
  });
  assert.ok(extra.fields?.['surprise']);
  const unknown = await server.app.router.request('/v1/nothing');
  assert.equal(unknown.status, 404);
});

test('a page of an origin that is not allowed gets no CORS header', async () => {
  const from = async (origin: string) =>
    (await server.app.router.request('/v1/config', { headers: { origin } })).headers.get(
      'access-control-allow-origin',
    );
  assert.equal(await from('http://localhost:5173'), 'http://localhost:5173');
  assert.equal(await from('https://evil.example'), null);
});

test('a body over its limit is refused, whatever its headers say', async () => {
  const response = await server.app.router.request('/v1/auth/staff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'a@example.com', password: 'x'.repeat(1_100_000) }),
  });
  assert.equal(response.status, 413);
});

test('health says that the process lives, readiness that the database answers', async () => {
  assert.equal((await server.app.router.request('/healthz')).status, 200);
  assert.equal((await server.app.router.request('/readyz')).status, 200);
});

test('the sign-in and message limits answer 429 with a time to wait', async () => {
  const limited = await TestServer.start({
    ESCALE_LIMIT_SIGN_INS_PER_MINUTE: '3',
    ESCALE_LIMIT_MESSAGES_PER_MINUTE: '2',
  });
  try {
    const body = { email: 'nobody@example.com', password: 'wrong wrong wrong' };
    const statuses: number[] = [];
    // The setup of the test has used one
    for (let index = 0; index < 3; index += 1) {
      statuses.push((await limited.call('signInStaff', { body })).status);
    }
    assert.deepEqual(statuses, [401, 401, 429]);
    const token = await limited.customer('c1');
    const chat = await limited.chat(token);
    const send = () =>
      limited.send('sendMessage', { token, body: { state: chat.state, text: 'Hi' } });
    await (await send()).text();
    await (await send()).text();
    const refused = await send();
    assert.equal(refused.status, 429);
    assert.ok(Number(refused.headers.get('retry-after')) > 0);
    assert.equal(limited.llm.calls.length, 0);
  } finally {
    await limited.stop();
  }
});

test('the logs hold the route of a request, never its content', async () => {
  const line = server.logs.find((entry) => entry['message'] === 'request');
  assert.ok(line?.['requestId'] && line['route'] && line['status']);
  const { link } = { link: '/v1/files/a-secret-token' };
  await server.app.router.request(link);
  assert.ok(!JSON.stringify(server.logs).includes('a-secret-token'));
});
