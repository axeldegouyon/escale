import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { TestServer, HOST_SECRET, PASSWORD } from '../../server/test/helpers/server.ts';
import { GET_ORDER, publishAgent, publishTool } from '../../server/test/helpers/tools.ts';
import {
  browserStore,
  Chat,
  EscaleClient,
  EscaleError,
  memoryStore,
  type AgentEvent,
  type EscaleClientOptions,
} from '../src/index.ts';

let server: TestServer;
/** Requests that reached the server, as `METHOD /path`. */
const requests: { route: string; headers: Headers }[] = [];
before(async () => {
  server = await TestServer.start();
  await server.connectLlm();
  await server.ok('updateHostSettings', {
    token: server.admin,
    body: { tokenAlgorithm: 'HS256', tokenSecret: HOST_SECRET },
  });
  const page = {
    ...GET_ORDER,
    description: 'Opens a page of the app.',
    inputSchema: { type: 'object', properties: { page: { type: 'string' } }, required: ['page'] },
    ...{ ownership: null, outputFields: ['/opened'], requestMapping: null },
  };
  const id = await publishTool(server, 'open_page', null, page, 'client');
  await publishAgent(server, 'customer', (config) => ({ toolIds: [...config.toolIds, id] }));
});
after(() => server.stop());
beforeEach(() => {
  server.llm.reset();
  requests.length = 0;
});

/** The network of the tests: the requests go straight to the router. */
const direct: typeof fetch = async (input, init) => {
  const url = new URL(input as string);
  requests.push({ route: `${init?.method} ${url.pathname}`, headers: new Headers(init?.headers) });
  return server.app.router.request(url.pathname + url.search, init);
};
const client = (options: Partial<EscaleClientOptions> = {}): EscaleClient =>
  new EscaleClient({ baseUrl: 'http://escale.test/', fetch: direct, ...options });
const customer = (id: string): EscaleClient => client({ hostToken: () => server.hostToken(id) });
const collect = async (events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> => {
  const all: AgentEvent[] = [];
  for await (const event of events) all.push(event);
  return all;
};
const types = (events: AgentEvent[]): string[] => [...new Set(events.map((event) => event.type))];

describe('the session', () => {
  test('opens with a token of the host at the first call that needs it', async () => {
    const escale = customer('c1');
    await escale.call('getPublicConfig');
    assert.equal(escale.isSignedIn, false);
    assert.equal((await escale.call('getMe')).email, 'c1@example.com');
    await Promise.all([escale.call('listTickets'), escale.call('getMe')]);
    assert.equal(requests.filter(({ route }) => route.includes('/auth/customer')).length, 1);
    assert.ok(requests.every(({ headers }) => !headers.has('cookie')));
  });

  test('is renewed once for the calls that wait for it', async () => {
    const store = memoryStore();
    const escale = client({ store });
    await escale.signInStaff({ email: 'ada@example.com', password: PASSWORD });
    const old = store.read()!;
    store.write({ ...old, accessTokenExpiresAt: new Date().toISOString() });
    await Promise.all([escale.call('getMe'), escale.call('listStaff'), escale.call('listTickets')]);
    assert.equal(requests.filter(({ route }) => route.includes('/auth/refresh')).length, 1);
    assert.notEqual(store.read()!.refreshToken, old.refreshToken);
  });

  test('that the server refuses ends, and says so', async () => {
    let ended = 0;
    const store = memoryStore();
    const escale = client({ store, onSignedOut: () => (ended += 1) });
    store.write({
      ...{ accessToken: 'old', refreshToken: 'old' },
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await assert.rejects(escale.call('getMe'), { name: 'EscaleError', code: 'unauthenticated' });
    assert.equal(ended, 1);
    assert.equal(escale.isSignedIn, false);
  });

  test('of a visitor cannot open a ticket', async () => {
    const escale = client();
    await escale.startVisitor({ language: 'fr' });
    assert.equal((await escale.call('getMe')).language, 'fr');
    const body = { category: 'other', subject: 'a', description: 'b' };
    await assert.rejects(escale.call('createTicket', { body }), { status: 403 });
  });

  test('closes on the server too', async () => {
    const store = memoryStore();
    const escale = client({ store });
    await escale.signInStaff({ email: 'ada@example.com', password: PASSWORD });
    const { accessToken } = store.read()!;
    await escale.signOut();
    await server.fails(401, 'getMe', { token: accessToken });
  });

  test('is kept in the browser, or in memory when its storage is blocked', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    } as unknown as Storage;
    const session = { accessToken: 'a', accessTokenExpiresAt: '2026-01-01', refreshToken: null };
    browserStore(() => storage).write(session);
    assert.deepEqual(browserStore(() => storage).read(), session);
    const blocked = browserStore(() => {
      throw new Error('blocked');
    });
    blocked.write(session);
    assert.deepEqual(blocked.read(), session);
  });
});

describe('errors', () => {
  test('hold the code, the fields and the request', async () => {
    const error = await customer('c1')
      .call('createTicket', { body: { category: 'nothing', subject: 'a', description: 'b' } })
      .catch((reason: unknown) => reason);
    assert.ok(error instanceof EscaleError);
    assert.equal(error.code, 'invalid');
    assert.ok(error.fields['category'] && error.requestId);
  });

  test('tell a broken network from a refusal', async () => {
    const escale = client({ fetch: () => Promise.reject(new TypeError('failed to fetch')) });
    await assert.rejects(escale.call('getPublicConfig'), { code: 'network', status: 0 });
    const proxy = client({ fetch: async () => new Response('<html>', { status: 502 }) });
    await assert.rejects(proxy.call('getPublicConfig'), { status: 502, code: 'unexpected' });
  });
});

describe('a chat', () => {
  test('streams, keeps its state, and goes on after a reload', async () => {
    const escale = customer('c1');
    const chat = await escale.startChat();
    server.llm.plan({ text: 'Hello.' });
    assert.deepEqual(types(await collect(chat.send('Hi'))), ['text', 'message', 'state', 'done']);
    const saved = JSON.parse(JSON.stringify(chat.save())) as ReturnType<Chat['save']>;
    server.llm.reset();
    const events = await collect(Chat.restore(escale, saved).send('Again'));
    assert.ok(types(events).includes('message'));
    assert.match(JSON.stringify(server.llm.calls[0]!.messages), /Hello\./);
  });

  test('confirms an action, asks for a person, and rates an answer', async () => {
    const chat = await customer('c2').startChat();
    const args = { category: 'order', subject: 'Lamp', summary: 'Broken' };
    server.llm.plan({ calls: [{ name: 'create_ticket', args }] });
    const proposed = (await collect(chat.send('Help'))).find((event) => event.type === 'action');
    server.llm.plan({ text: 'Opened.' });
    const events = await collect(chat.confirm(proposed!.action.id));
    const answer = events.find((event) => event.type === 'message');
    await chat.rate(answer!.messageId, true);
    assert.ok(chat.conversation.ticketId);
    const { ticketLabel } = await chat.requestHandover('I want a person');
    assert.match(ticketLabel, /-\d+$/);
  });

  test('runs the tools of the page, several at once too', async () => {
    const opened: unknown[] = [];
    const tools = {
      open_page: (args: Record<string, unknown>) => {
        opened.push(args['page']);
        return { opened: true };
      },
    };
    const chat = await customer('c1').startChat({ tools });
    server.llm.plan(
      { calls: ['a', 'b'].map((page) => ({ name: 'open_page', args: { page } })) },
      { text: 'Both are open.' },
    );
    const events = await collect(chat.send('Open a and b'));
    assert.deepEqual(opened, ['a', 'b']);
    assert.equal(events.filter((event) => event.type === 'message').length, 1);
  });

  test('says "unavailable" for a tool the page does not have, and the agent goes on', async () => {
    const chat = await customer('c1').startChat();
    server.llm.plan({ calls: [{ name: 'open_page', args: { page: 'a' } }] }, { text: 'Go there.' });
    const events = await collect(chat.send('Open it'));
    assert.match(server.llm.calls.at(-1)!.last, /unavailable/);
    assert.ok(types(events).includes('message'));
  });

  test('refuses a second message while it waits for an answer', async () => {
    const chat = await customer('c1').startChat();
    const first = chat.send('One');
    await first.next();
    await assert.rejects(chat.send('Two').next(), /waiting/);
    await first.return(undefined);
    assert.ok(types(await collect(chat.send('Three'))).includes('message'));
  });
});

test('a page follows a ticket, and stops when it leaves', async () => {
  const escale = customer('c3');
  const ticket = await escale.call('createTicket', {
    body: { category: 'order', subject: 'Lost', description: 'Lost' },
  });
  const stop = new AbortController();
  const changed = new Promise<void>((resolve, reject) => {
    escale
      .follow({ ticketId: ticket.id }, (update) => update && resolve(), stop.signal)
      .catch(reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await server.ok('replyToTicket', {
    token: server.admin,
    path: { id: ticket.id },
    body: { body: 'Found' },
  });
  await changed;
  stop.abort();
  assert.ok(!requests.some(({ route }) => route.includes('token')));
  const missing = { ticketId: '01890000-0000-7000-8000-000000000000' };
  await assert.rejects(
    escale.follow(missing, () => undefined, new AbortController().signal),
    { status: 404 },
  );
});

test('a file is uploaded, and opened from its link', async () => {
  const escale = customer('c1');
  const file = await escale.call('uploadAttachment', {
    file: new Blob(['hello']),
    fileName: 'notes.txt',
  });
  assert.equal(file.fileName, 'notes.txt');
  const { path } = await escale.call('createFileLink', { path: { id: file.id } });
  const content = await escale.call('openFile', { path: { token: path.split('/').at(-1)! } });
  assert.equal(await content.text(), 'hello');
});
