import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import pg from 'pg';
import { createApplication, type Application } from '../../src/composition.ts';
import { loadConfig } from '../../src/config/config.ts';
import type { Clock } from '../../src/domain/ports/platform.ts';
import { JsonLogger } from '../../src/logging/logger.ts';
import { Contract } from '../../src/rest/contract.ts';
import type { OperationId, Schemas } from '../../src/rest/types.ts';
import { createDatabase } from './database.ts';
import { ScriptedModel } from '../../../../examples/model/scripted-model.ts';
import { FakeSmtp } from './fake-smtp.ts';

export const HOST_SECRET = 'a-host-secret-of-at-least-32-bytes!!';
export const PASSWORD = 'correct horse battery';
export const WEB_ORIGIN = 'http://localhost:5173';

const contract = new Contract();
const operations = new Map(contract.operations.map((operation) => [operation.id, operation]));
const validators = new Map<string, ReturnType<Contract['responseValidator']>>();

/** A clock that a test moves. */
export class TestClock implements Clock {
  #offset = 0;
  now(): Date {
    return new Date(Date.now() + this.#offset);
  }
  /** Moves the time forward. */
  advance({ minutes = 0, hours = 0, days = 0 }: Record<string, number>): void {
    this.#offset += ((days * 24 + hours) * 60 + minutes) * 60_000;
  }
}

interface CallOptions {
  token?: string | undefined;
  path?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  file?: { name: string; data: Buffer | string };
  headers?: Record<string, string>;
}
export interface Answer<T = never> {
  status: number;
  body: T;
  headers: Headers;
}
/** JSON as a test reads it: any field may be asked for. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = any;
export type ChatEvent = { type: string } & Record<string, Loose>;

/** A whole server on its own database, with fake outside services. */
export class TestServer {
  readonly llm = new ScriptedModel();
  readonly smtp = new FakeSmtp();
  readonly clock = new TestClock();
  readonly logs: Record<string, Loose>[] = [];
  app!: Application;
  /** Variables the server started with. */
  environment: Record<string, string> = {};
  pool!: pg.Pool;
  /** Token of the first administrator. */
  admin = '';
  #close: (() => Promise<void>)[] = [];

  /** Starts a server whose first administrator exists, unless the test makes its own. */
  static async start(
    environment: Record<string, string> = {},
    { withAdmin = true } = {},
  ): Promise<TestServer> {
    const server = new TestServer();
    await server.#open(environment);
    if (withAdmin) await server.#createAdmin();
    return server;
  }

  async #open(environment: Record<string, string>): Promise<void> {
    const database = await createDatabase();
    const files = await mkdtemp(join(tmpdir(), 'escale-test-'));
    await Promise.all([this.llm.start(), this.smtp.start()]);
    this.environment = {
      ESCALE_DATABASE_URL: database.url,
      ESCALE_DATABASE_POOL: '6',
      ESCALE_MASTER_KEY: randomBytes(32).toString('base64'),
      ESCALE_FILES_DIR: files,
      ESCALE_INITIAL_WEB_URL: WEB_ORIGIN,
      ESCALE_WEBHOOKS_PRIVATE_NETWORK: 'true',
      ESCALE_LIMIT_REQUESTS_PER_MINUTE: '100000',
      ESCALE_LIMIT_MESSAGES_PER_MINUTE: '10000',
      ESCALE_LIMIT_SIGN_INS_PER_MINUTE: '10000',
      ...environment,
    };
    const config = loadConfig(this.environment);
    const logger = new JsonLogger('info', (line) => {
      this.logs.push(JSON.parse(line) as Record<string, Loose>);
    });
    this.app = createApplication(config, logger, this.clock);
    this.pool = new pg.Pool({ connectionString: database.url, max: 2 });
    this.pool.on('error', () => undefined);
    this.#close = [
      async () => {
        this.app.endStreams();
        await this.app.close();
      },
      () => this.pool.end(),
      () => this.llm.stop(),
      () => this.smtp.stop(),
      () => database.drop(),
      () => rm(files, { recursive: true, force: true }),
    ];
    await this.app.prepare();
  }

  async #createAdmin(): Promise<void> {
    const link = await this.app.staff.createSetupLink();
    const session = await this.ok('acceptInvitation', {
      body: { token: link!.token, name: 'Ada', email: 'ada@example.com', password: PASSWORD },
    });
    this.admin = session.tokens.accessToken;
  }

  /** Stops everything, in order. */
  async stop(): Promise<void> {
    for (const close of this.#close) await close();
  }

  /** Sends a request to an operation, without looking at the answer. */
  async send(operationId: OperationId, options: CallOptions = {}): Promise<Response> {
    const operation = operations.get(operationId)!;
    const path = operation.path.replaceAll(/\{(\w+)\}/g, (_mark, name: string) =>
      encodeURIComponent(options.path?.[name] ?? ''),
    );
    const query = new URLSearchParams(options.query).toString();
    const headers = new Headers(options.headers);
    if (options.token) headers.set('authorization', `Bearer ${options.token}`);
    let body: FormData | string | undefined;
    if (options.file) {
      const form = new FormData();
      form.set(
        'file',
        new File([new Uint8Array(Buffer.from(options.file.data))], options.file.name),
      );
      body = form;
    } else if (options.body !== undefined) {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(options.body);
    }
    return this.app.router.request(`${path}${query ? `?${query}` : ''}`, {
      method: operation.method,
      headers,
      ...(body === undefined ? {} : { body }),
    });
  }

  /** Calls an operation, and checks its answer against the contract. */
  async call(operationId: OperationId, options: CallOptions = {}): Promise<Answer<Loose>> {
    const response = await this.send(operationId, options);
    const text = await response.text();
    const isJson = response.headers.get('content-type')?.includes('json');
    const body: unknown = isJson && text ? JSON.parse(text) : text;
    if (response.ok) {
      assert.equal(response.status, operations.get(operationId)!.successStatus);
      if (isJson) assertMatches(operationId, body);
    } else {
      assert.equal(response.headers.get('content-type'), 'application/problem+json');
    }
    return { status: response.status, body: body as Loose, headers: response.headers };
  }

  /** Calls an operation that must succeed, and gives its body. */
  async ok(operationId: OperationId, options: CallOptions = {}): Promise<Loose> {
    const { status, body } = await this.call(operationId, options);
    assert.ok(status < 300, `${operationId} answered ${status}: ${JSON.stringify(body)}`);
    return body;
  }

  /** Calls an operation that must fail with this status, and gives the problem. */
  async fails(
    status: number,
    operationId: OperationId,
    options: CallOptions = {},
  ): Promise<Schemas['Problem']> {
    const answer = await this.call(operationId, options);
    assert.equal(answer.status, status, `${operationId}: ${JSON.stringify(answer.body)}`);
    return answer.body as Schemas['Problem'];
  }

  /** Calls a streaming operation and gives its events, checked against the contract. */
  async stream(operationId: OperationId, options: CallOptions = {}): Promise<ChatEvent[]> {
    const response = await this.send(operationId, options);
    const text = await response.text();
    assert.equal(response.status, 200, text);
    const events = [...text.matchAll(/^event: (\w+)\ndata: (.*)$/gm)].map(([, name, data]) => {
      const event = JSON.parse(data!) as ChatEvent;
      assert.equal(event.type, name);
      assertMatches(operationId, event);
      return event;
    });
    return events;
  }

  /** Moves the time forward, and signs the administrator in again. */
  async advance(time: Record<string, number>): Promise<void> {
    this.clock.advance(time);
    const body = { email: 'ada@example.com', password: PASSWORD };
    this.admin = (await this.ok('signInStaff', { body })).tokens.accessToken;
  }

  /**
   * Runs the jobs that are due until none is left.
   * @param kinds brings the waiting jobs of these kinds forward.
   */
  async drain(...kinds: string[]): Promise<void> {
    if (kinds.length > 0) {
      await this.pool.query(
        `UPDATE jobs SET run_at = now() - interval '1 second'
         WHERE status = 'queued' AND kind = ANY($1)`,
        [kinds],
      );
    }
    for (let index = 0; index < 500; index += 1) {
      if (!(await this.app.jobs.runOnce())) return;
    }
    throw new Error('The jobs never end');
  }

  /** Lists the jobs that failed for good, with their reason. */
  async failedJobs(): Promise<Loose[]> {
    const { rows } = await this.pool.query(
      `SELECT kind, last_error FROM jobs WHERE status = 'failed' OR last_error IS NOT NULL`,
    );
    return rows;
  }

  /** Connects the fake model to the tasks. */
  async connectLlm(...tasks: string[]): Promise<string> {
    const { id } = await this.ok('createLlmProvider', {
      token: this.admin,
      body: {
        name: `Fake ${randomBytes(3).toString('hex')}`,
        kind: 'openai',
        baseUrl: this.llm.url,
        apiKey: 'fake-key',
      },
    });
    for (const task of tasks.length > 0 ? tasks : ['agent', 'guard', 'summary']) {
      await this.ok('setTaskModel', {
        token: this.admin,
        path: { task },
        body: {
          providerId: id,
          model: `fake-${task}`,
          inputPriceMicros: 1_000_000,
          outputPriceMicros: 5_000_000,
        },
      });
    }
    return id;
  }

  /** Signs a customer in with a token of the host app, and gives their access token. */
  async customer(externalId: string, claims: Record<string, unknown> = {}): Promise<string> {
    if (!this.#hostReady) {
      await this.ok('updateHostSettings', {
        token: this.admin,
        body: { tokenAlgorithm: 'HS256', tokenSecret: HOST_SECRET },
      });
      this.#hostReady = true;
    }
    const session = await this.ok('startCustomerSession', {
      body: { token: await this.hostToken(externalId, claims) },
    });
    return session.tokens.accessToken;
  }
  #hostReady = false;

  /** Signs a token as the host app does. */
  hostToken(externalId: string, claims: Record<string, unknown> = {}): Promise<string> {
    const now = Math.floor(this.clock.now().getTime() / 1000);
    return new SignJWT({ email: `${externalId}@example.com`, name: externalId, ...claims })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(externalId)
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(Buffer.from(HOST_SECRET));
  }

  /** Creates a staff member who has chosen a password, and gives their access token. */
  async staff(name: string, role: 'admin' | 'support' = 'support'): Promise<string> {
    const email = `${name.toLowerCase()}@example.com`;
    const { invitation } = await this.ok('createStaff', {
      token: this.admin,
      body: { email, name, role, language: 'en' },
    });
    const body = { token: invitation.token, name, password: PASSWORD };
    return (await this.ok('acceptInvitation', { body })).tokens.accessToken;
  }

  async visitor(): Promise<string> {
    return (await this.ok('startVisitorSession', { body: {} })).accessToken;
  }

  /** Points the emails at the fake SMTP server. */
  async connectEmail(): Promise<void> {
    await this.ok('updateEmailSettings', {
      token: this.admin,
      body: {
        fromAddress: 'support@example.com',
        fromName: 'Support',
        smtpHost: '127.0.0.1',
        smtpPort: this.smtp.port,
        smtpTls: 'none',
      },
    });
  }

  /** Opens a conversation that keeps its own state, as a client does. */
  async chat(token: string, options: Record<string, unknown> = {}): Promise<Chat> {
    const { state, conversation } = await this.ok('startConversation', { token, body: options });
    return new Chat(this, token, state, conversation);
  }
}

/** A conversation as the client sees it. */
export class Chat {
  readonly #server: TestServer;
  readonly #token: string;
  state: string;
  conversation: Loose;

  constructor(server: TestServer, token: string, state: string, conversation: Loose) {
    this.#server = server;
    this.#token = token;
    this.state = state;
    this.conversation = conversation;
  }

  send(text: string, attachmentIds: string[] = []): Promise<ChatEvent[]> {
    return this.run('sendMessage', { text, attachmentIds });
  }

  /** Confirms or cancels an action, and lets the agent go on. */
  decide(decision: 'confirm' | 'cancel', id: string): Promise<ChatEvent[]> {
    return this.run(`${decision}Action`, {}, { id });
  }

  /** Calls a streaming operation with the state, and keeps the new one. */
  async run(
    operation: OperationId,
    body: Record<string, unknown>,
    path: Record<string, string> = {},
  ): Promise<ChatEvent[]> {
    const events = await this.#server.stream(operation, {
      token: this.#token,
      path,
      body: { ...body, state: this.state },
    });
    const state = events.findLast((event) => event.type === 'state');
    if (state) {
      this.state = state['state'] as string;
      this.conversation = state['conversation'];
    }
    return events;
  }

  async resolve(solved: boolean): Promise<Loose> {
    const body = { state: this.state, solved };
    const answer = await this.#server.ok('answerResolution', { token: this.#token, body });
    this.state = answer.state;
    this.conversation = answer.conversation;
    return answer.conversation;
  }
}

/** Finds the first event of a type. */
export function eventOf(events: ChatEvent[], type: string): ChatEvent {
  const found = events.find((event) => event.type === type);
  assert.ok(found, `no "${type}" in ${JSON.stringify(events.map((event) => event.type))}`);
  return found;
}

/** Gives the whole text the agent said. */
export function said(events: ChatEvent[]): string {
  return events
    .filter((event) => event.type === 'message')
    .map((event) => event['text'] as string)
    .join('\n');
}

function assertMatches(operationId: string, body: unknown): void {
  if (!validators.has(operationId)) {
    validators.set(operationId, contract.responseValidator(operationId));
  }
  const validate = validators.get(operationId);
  if (validate && !validate(body)) {
    const [error] = validate.errors ?? [];
    assert.fail(
      `${operationId} breaks its contract: ${error?.instancePath} ${error?.message} ` +
        `${JSON.stringify(error?.params)} in ${JSON.stringify(body).slice(0, 600)}`,
    );
  }
}
