import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createApplication } from '../../src/composition.ts';
import { loadConfig } from '../../src/config/config.ts';
import { JsonLogger } from '../../src/logging/logger.ts';
import { TestServer } from '../helpers/server.ts';

const SOURCE = join(import.meta.dirname, '../../src');
let server: TestServer;
before(async () => {
  server = await TestServer.start();
});
after(() => server.stop());

/** Starts a script of the server, and gathers what it writes. */
function start(script: string, environment: Record<string, string>, ...args: string[]) {
  const child = spawn(process.execPath, [join(SOURCE, script), ...args], {
    env: { PATH: process.env['PATH'], ...environment },
  });
  const output = { text: '' };
  child.stdout.on('data', (part: Buffer) => (output.text += part.toString()));
  child.stderr.on('data', (part: Buffer) => (output.text += part.toString()));
  return { child, output };
}

test('a missing variable stops the start with its name', async () => {
  const { child, output } = start('main.ts', { ESCALE_MASTER_KEY: 'x' });
  const [code] = (await once(child, 'exit')) as [number];
  assert.equal(code, 1);
  assert.match(output.text, /ESCALE_DATABASE_URL/);
});

test('the server answers, runs its jobs, and stops cleanly when it is asked to', async () => {
  const { child, output } = start('main.ts', {
    ...server.environment,
    ESCALE_PORT: '0',
    ESCALE_HOST: '127.0.0.1',
  });
  while (!output.text.includes('server started')) await once(child.stdout, 'data');
  const { port } = JSON.parse(
    output.text.split('\n').find((line) => line.includes('server started'))!,
  ) as { port: number };
  const response = await fetch(`http://127.0.0.1:${port}/readyz`);
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  // An open stream must not hold the server back
  const stream = await fetch(`http://127.0.0.1:${port}/v1/inbox/events`, {
    headers: { authorization: `Bearer ${server.admin}` },
  });
  assert.equal(stream.status, 200);
  const started = performance.now();
  child.kill('SIGTERM');
  const [code] = (await once(child, 'exit')) as [number];
  await stream.body?.cancel().catch(() => undefined);
  assert.equal(code, 0, output.text);
  assert.ok(performance.now() - started < 8_000);
});

test('a job that stops the server at every try is given up', async () => {
  await server.pool.query(
    `INSERT INTO jobs (id, kind, payload, status, attempts, max_attempts, run_at, locked_until,
       created_at, updated_at)
     VALUES (gen_random_uuid(), 'webhook.event', '{}', 'running', 3, 3, now() - interval '1 hour',
       now() - interval '1 minute', now(), now())`,
  );
  await server.drain();
  const [failed] = await server.failedJobs();
  assert.match(failed.last_error, /stopped during each try/);
});

test('the setup link is refused once an administrator exists', async () => {
  const { child, output } = start('cli.ts', server.environment, 'setup-link');
  const [code] = (await once(child, 'exit')) as [number];
  assert.equal(code, 1);
  assert.match(output.text, /administrator exists/);
});

test('a new master key encrypts the stored secrets again', async () => {
  await server.connectLlm();
  const token = await server.customer('alice');
  const file = await server.ok('uploadAttachment', {
    token,
    file: { name: 'a.txt', data: 'kept' },
  });
  await server.ok('createTicket', {
    token,
    body: { category: 'other', subject: 'A', description: 'B', attachmentIds: [file.id] },
  });
  await server.ok('createWebhook', {
    token: server.admin,
    body: { url: 'https://example.com/hook', events: ['ticket.created'] },
  });
  await server.ok('createConnector', {
    token: server.admin,
    body: { name: 'Shop', kind: 'http', baseUrl: 'https://example.com', credential: 'Bearer x' },
  });
  await server.ok('startTotp', { token: server.admin });
  const open = async (environment: Record<string, string>) => {
    const application = createApplication(
      loadConfig(environment),
      new JsonLogger('error'),
      server.clock,
    );
    try {
      await application.prepare();
      const response = await application.router.request('/v1/auth/staff', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'correct horse battery' }),
      });
      const { tokens } = (await response.json()) as { tokens: { accessToken: string } };
      const headers = { authorization: `Bearer ${tokens.accessToken}` };
      // Its key is sealed like the other secrets, and opens the file itself
      const link = await application.router.request(`/v1/attachments/${file.id}/link`, {
        method: 'POST',
        headers,
      });
      const { path } = (await link.json()) as { path: string };
      const content = await application.router.request(path);
      assert.equal(await content.text(), 'kept');
      const providers = await application.router.request('/v1/llm/providers', { headers });
      const { items } = (await providers.json()) as { items: { id: string }[] };
      const answer = await application.router.request(`/v1/llm/providers/${items[0]!.id}/test`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'any' }),
      });
      return answer.status;
    } finally {
      await application.close();
    }
  };
  const old = server.environment;
  const next = randomBytes(32).toString('base64');
  const rotated = { ...old, ESCALE_MASTER_KEY: next };
  assert.equal(
    await open({ ...rotated, ESCALE_MASTER_KEY_PREVIOUS: old['ESCALE_MASTER_KEY']! }),
    200,
  );
  assert.equal(await open(rotated), 200, 'the previous key is no longer needed');
});
