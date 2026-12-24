import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import { EscaleClient, type AgentEvent } from '@escale/sdk';
import { createStore } from '../../core/server/test/helpers/database.ts';
import { TestServer } from '../../core/server/test/helpers/server.ts';
import { setUp } from '../demo-store/setup.ts';
import { startStore } from '../demo-store/store.ts';
import { startCore, type CoreProcess } from './core-process.ts';
import { startModel } from '../model/main.ts';
import type { ScriptedModel } from '../model/scripted-model.ts';

const HOST_SECRET = 'demo-host-secret-of-at-least-32-bytes';
const CREDENTIAL = 'Bearer demo-api-key';
const ADMIN = { name: 'Ada', email: 'admin@example.com', password: 'correct horse battery' };

let core: CoreProcess | undefined;
let environment: TestServer;
let database: Awaited<ReturnType<typeof createStore>>;
let store: Server;
let storeUrl = '';
let model: ScriptedModel;

before(async () => {
  [environment, database, model] = await Promise.all([
    // Gives an empty database and its variables; the server under test is a process of its own
    TestServer.start({}, { withAdmin: false }),
    createStore(),
    startModel(),
  ]);
  store = await startStore({
    ...{ databaseUrl: database.ownerUrl, hostSecret: HOST_SECRET, credential: CREDENTIAL },
    ...{ webUrl: 'http://localhost:8081', port: 0 },
  });
  storeUrl = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
  const link = await environment.app.staff.createSetupLink();
  core = await startCore({ ...environment.environment });
  await setUp({
    coreUrl: core.url,
    setupToken: link!.token,
    admin: ADMIN,
    webUrl: 'http://localhost:8081',
    storeUrl,
    storeApiUrl: storeUrl,
    storeReadUrl: database.readUrl,
    storeWriteUrl: database.writeUrl,
    storeDatabaseUrl: database.ownerUrl,
    hostSecret: HOST_SECRET,
    storeCredential: CREDENTIAL,
    model: { kind: 'openai', baseUrl: model.url, apiKey: null, name: 'scripted' },
  });
});
after(async () => {
  await core?.stop();
  store.close();
  store.closeAllConnections();
  await model.stop();
  await environment.stop();
  await database.drop();
});

/** Runs the headless example with what a person types. */
async function headless(...lines: string[]): Promise<string> {
  const script = join(import.meta.dirname, '../headless/chat.ts');
  const child = spawn(process.execPath, [script, 'alice'], {
    env: { ESCALE_CORE_URL: core!.url, STORE_API_URL: storeUrl },
  });
  child.stdin.end(`${lines.join('\n')}\n`);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const code = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(code, 0, output);
  return output;
}

test('a customer looks an order up and changes its address, from the headless example', async () => {
  const output = await headless(
    'Where is my order S-1001?',
    'Send order S-1001 to 5 place Bellecour, Lyon',
    'y',
  );
  assert.match(output, /S-1001.*preparing/);
  assert.match(output, /5 place Bellecour/);
  assert.match(output, /It is done/);
  const [order] = await database.query("SELECT * FROM orders WHERE number = 'S-1001'");
  assert.equal(order!['shipping_address'], '5 place Bellecour');
});

test('the address of a delivered order, and the order of somebody else, stay as they are', async () => {
  const output = await headless(
    'Send order S-1002 to 5 place Bellecour, Lyon',
    'Send order S-2001 to 5 place Bellecour, Lyon',
  );
  assert.match(output, /has left already/);
  assert.match(output, /cannot find the order S-2001/);
  assert.ok(!output.includes('Confirm?'));
});

test('a refund waits for a person of the team, then the store runs it once', async () => {
  const token = async (): Promise<string> => {
    const response = await fetch(`${storeUrl}/escale-token?customer=alice`);
    return ((await response.json()) as { token: string }).token;
  };
  const alice = new EscaleClient({ baseUrl: core!.url, hostToken: token });
  const ada = new EscaleClient({ baseUrl: core!.url });
  await ada.signInStaff({ email: ADMIN.email, password: ADMIN.password });
  const chat = await alice.startChat();
  const collect = async (events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> => {
    const all: AgentEvent[] = [];
    for await (const event of events) all.push(event);
    return all;
  };
  const events = await collect(chat.send('Refund order S-1003'));
  const card = events.find((event) => event.type === 'action')?.action;
  assert.ok(card, JSON.stringify(events));
  if (card.status === 'proposed') await collect(chat.confirm(card.id));
  const { items } = await ada.call('listActions', { query: { status: 'awaiting_approval' } });
  assert.equal(items.length, 1);
  await ada.stepUp({ password: ADMIN.password });
  const done = await ada.call('approveAction', { path: { id: items[0]!.id } });
  assert.equal(done.status, 'executed', JSON.stringify(done));
  const [payment] = await database.query('SELECT status FROM payments WHERE order_id = 3');
  assert.equal(payment!['status'], 'refunded');
});

test('the store refuses a request that Escale did not sign', async () => {
  const response = await fetch(`${storeUrl}/api/refunds`, {
    method: 'POST',
    headers: { authorization: CREDENTIAL, 'escale-assertion': 'forged' },
    body: '{"order_number":"S-1001"}',
  });
  assert.equal(response.status, 403);
});
