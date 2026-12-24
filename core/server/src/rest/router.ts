import { randomUUID } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { routePath } from 'hono/route';
import type { SettingsReader } from '../app/admin/settings-reader.ts';
import type { AuthService } from '../app/identity/auth-service.ts';
import type { Config } from '../config/config.ts';
import { DomainError, forbidden } from '../domain/errors.ts';
import type { Logger } from '../domain/ports/platform.ts';
import { principalKey, type Principal } from '../domain/principal.ts';
import type { RateLimiter } from '../domain/rate-limiter.ts';
import { withRequestId } from '../logging/logger.ts';
import { assertAccess } from './access.ts';
import type { Contract, LimitName, Operation } from './contract.ts';
import { problemOf, problemResponse } from './problem.ts';
import { eventStream } from './sse.ts';
import type { ApiRequest, FileReply, Handlers } from './types.ts';

/** Requests per minute from one address to the contact form. */
const CONTACTS_PER_MINUTE = 3;
/** A followed page connects again after this time, with a token that is still valid. */
const FOLLOW_MS = 15 * 60_000;
const UPLOAD_OVERHEAD_BYTES = 10_000;
/** What a staff member who must still set up the second factor may do. */
const BEFORE_ENROLLMENT = new Set([
  'getMe',
  'startTotp',
  'confirmTotp',
  'changePassword',
  'stepUp',
]);
const REQUEST_ID = /^[\w-]{8,64}$/;

type Env = { Variables: { requestId: string; ip: string } };
type AnyHandler = (request: ApiRequest) => Promise<unknown>;

interface Dependencies {
  contract: Contract;
  handlers: Handlers;
  auth: AuthService;
  settings: SettingsReader;
  limiter: RateLimiter;
  logger: Logger;
  config: Pick<Config, 'limits' | 'trustedProxies'>;
  /** Tells whether the instance can serve requests. */
  ready: () => Promise<boolean>;
  /** Serves the MCP endpoint, once the requester is known. */
  mcp: (request: Request, principal: Principal) => Promise<Response>;
  /** Aborted when the server stops, which ends the followed pages. */
  shutdown: AbortSignal;
}

/**
 * Builds the HTTP application from the contract: each operation gets its route, its access rules,
 * its limits and its validation from there, so that none can be forgotten in the code.
 * @throws Error when a handler is missing or belongs to no operation.
 */
export function createRouter(dependencies: Dependencies): Hono<Env> {
  const { contract, handlers, auth, settings, limiter, logger, config } = dependencies;
  const app = new Hono<Env>();

  app.use(async (c, next) => {
    const given = c.req.header('x-request-id');
    const requestId = given && REQUEST_ID.test(given) ? given : randomUUID();
    c.set('requestId', requestId);
    c.set('ip', clientIp(c, config.trustedProxies));
    const start = performance.now();
    await withRequestId(requestId, async () => {
      await next();
      logger.info('request', {
        method: c.req.method,
        // Never the raw path: the link of a file is in it
        route: routePath(c, -1),
        status: c.res.status,
        durationMs: Math.round(performance.now() - start),
      });
    });
    protect(c.res.headers, requestId);
  });
  app.use(
    cors({
      origin: async (origin) => {
        const { corsAllowedOrigins } = await settings.current();
        return corsAllowedOrigins.includes(origin) ? origin : null;
      },
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowHeaders: ['authorization', 'content-type', 'mcp-protocol-version', 'mcp-session-id'],
      exposeHeaders: ['retry-after', 'x-request-id'],
      maxAge: 600,
    }),
  );
  app.onError((error, c) => problemResponse(error, c.get('requestId'), logger));
  app.notFound((c) =>
    problemResponse(new DomainError('not_found', 'No such path'), c.get('requestId'), logger),
  );

  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  app.get('/readyz', async (c) => {
    const ready = await dependencies.ready();
    return c.json({ status: ready ? 'ok' : 'unavailable' }, ready ? 200 : 503);
  });

  /** Finds who sends a request from its bearer token. */
  const authenticate = async (c: Context<Env>): Promise<Principal | null> => {
    const [scheme, token] = (c.req.header('authorization') ?? '').split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
    return token.startsWith('esk_') ? auth.authenticateKey(token) : auth.authenticate(token);
  };
  const limit = (key: string, perMinute: number): void => {
    const retryAfter = limiter.take(key, perMinute);
    if (retryAfter > 0) {
      throw new DomainError('rate_limited', 'Too many requests, try again later', { retryAfter });
    }
  };
  const limitNamed = (name: LimitName, ip: string, principal: Principal | null): void => {
    if (name === 'sign-in') return limit(`sign-in:${ip}`, config.limits.signInsPerMinute);
    if (name === 'contact') return limit(`contact:${ip}`, CONTACTS_PER_MINUTE);
    // A visitor gets a new identity at will: only the address holds
    const known = principal && principal.kind !== 'visitor';
    limit(`message:${known ? principalKey(principal) : ip}`, config.limits.messagesPerMinute);
  };
  const assertEnrolled = async (operation: string, principal: Principal | null): Promise<void> => {
    if (principal?.kind !== 'staff' || BEFORE_ENROLLMENT.has(operation)) return;
    if (await auth.mustEnrollTotp(principal)) {
      throw new DomainError('forbidden', 'Set up the second factor first', {
        reason: 'totp_enrollment_required',
      });
    }
  };

  app.use('/v1/*', async (c, next) => {
    limit(`request:${c.get('ip')}`, config.limits.requestsPerMinute);
    await next();
  });

  const serve = async (c: Context<Env>, operation: Operation): Promise<Response> => {
    const isPublic = operation.access.includes('public');
    const principal = isPublic ? null : await authenticate(c);
    assertAccess(operation.access, principal);
    await assertEnrolled(operation.id, principal);
    if (operation.limit) limitNamed(operation.limit, c.get('ip'), principal);
    const path = c.req.param();
    operation.checkPath(path);
    const query: Record<string, unknown> = c.req.query();
    operation.checkQuery(query);
    const follows = operation.reply === 'events' && operation.method === 'GET';
    const reader = new AbortController();
    const signals = [c.req.raw.signal, reader.signal];
    if (follows) signals.push(dependencies.shutdown, AbortSignal.timeout(FOLLOW_MS));
    const request: ApiRequest = {
      principal,
      path: path as never,
      query: query as never,
      body: (operation.checkBody ? await readJson(c.req.raw, operation) : undefined) as never,
      file: operation.upload ? await readFile(c.req.raw, settings) : null,
      signal: AbortSignal.any(signals),
    };
    const reply = await (handlers[operation.id as keyof Handlers] as AnyHandler)(request);
    if (operation.reply === 'json') {
      return Response.json(reply, { status: operation.successStatus });
    }
    if (operation.reply === 'file') return fileResponse(reply as FileReply);
    if (operation.reply === 'none') return new Response(null, { status: operation.successStatus });
    const events = (reply as AsyncIterable<object>)[Symbol.asyncIterator]();
    // A refusal before the first event is a plain error, which clients handle like any other
    const first = follows ? null : await events.next();
    const requestId = c.get('requestId');
    return eventStream(events, first, {
      onError(error) {
        const problem = problemOf(error, requestId, logger);
        return { type: 'error', code: problem.code, message: problem.detail ?? problem.title };
      },
      onLeave: () => reader.abort(),
    });
  };

  const missing = new Set(Object.keys(handlers));
  for (const operation of contract.operations) {
    if (!missing.delete(operation.id)) throw new Error(`No handler for ${operation.id}`);
    const path = operation.path.replaceAll(/\{(\w+)\}/g, ':$1');
    app.on(operation.method, path, (c) => serve(c, operation));
  }
  if (missing.size > 0) throw new Error(`Handlers without operation: ${[...missing].join(', ')}`);

  app.all('/mcp', async (c) => {
    limit(`request:${c.get('ip')}`, config.limits.requestsPerMinute);
    const origin = c.req.header('origin');
    if (origin && !(await settings.current()).corsAllowedOrigins.includes(origin)) {
      throw forbidden('This origin is not allowed');
    }
    const principal = await authenticate(c);
    assertAccess(['staff', 'api_key:mcp:tools'], principal);
    await assertEnrolled('mcp', principal);
    return dependencies.mcp(c.req.raw, principal!);
  });
  return app;
}

/** Finds the address of the client: the one the outermost trusted proxy has seen. */
function clientIp(c: Context, trustedProxies: number): string {
  let socket = 'unknown';
  try {
    socket = getConnInfo(c).remote.address ?? socket;
  } catch {
    // Called without a socket, by a test
  }
  if (trustedProxies === 0) return socket;
  const forwarded = (c.req.header('x-forwarded-for') ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const chain = [...forwarded, socket];
  return chain[Math.max(0, chain.length - 1 - trustedProxies)]!;
}

/** Sets the headers that keep an answer from being cached, framed or run as a page. */
function protect(headers: Headers, requestId: string): void {
  headers.set('x-request-id', requestId);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  if (!headers.has('cache-control')) headers.set('cache-control', 'no-store');
  if (!headers.has('content-security-policy')) {
    headers.set('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
  }
}

/** Reads a body up to a size, whatever its headers promise. @throws DomainError above it. */
async function readBody(request: Request, maxBytes: number): Promise<Buffer> {
  const tooLarge = new DomainError('too_large', 'The request is too large');
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) throw tooLarge;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (request.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > maxBytes) throw tooLarge;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request: Request, operation: Operation): Promise<unknown> {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim();
  if (type !== 'application/json') {
    throw new DomainError('invalid', 'The body must be JSON, with its content type');
  }
  let body: unknown;
  const data = await readBody(request, operation.maxBytes);
  try {
    body = JSON.parse(data.toString('utf8'));
  } catch {
    throw new DomainError('invalid', 'The body is not valid JSON');
  }
  operation.checkBody!(body);
  return body;
}

/** Reads the one file of a multipart body. */
async function readFile(
  request: Request,
  settings: SettingsReader,
): Promise<{ name: string; data: Buffer }> {
  const { attachmentMaxBytes } = await settings.current();
  const data = await readBody(request, attachmentMaxBytes + UPLOAD_OVERHEAD_BYTES);
  let file: unknown;
  try {
    const type = request.headers.get('content-type') ?? '';
    const copy = new Response(new Uint8Array(data), { headers: { 'content-type': type } });
    file = (await copy.formData()).get('file');
  } catch {
    throw new DomainError('invalid', 'The body must be a multipart form');
  }
  if (!(file instanceof File)) {
    throw new DomainError('invalid', 'A file is needed', { fields: { file: 'is needed' } });
  }
  return { name: file.name, data: Buffer.from(await file.arrayBuffer()) };
}

function fileResponse({ data, mediaType, fileName, maxAge }: FileReply): Response {
  const headers = new Headers({
    'content-type': mediaType,
    // Even a file that slipped through the checks cannot run anything
    'content-security-policy': "default-src 'none'; sandbox; frame-ancestors 'none'",
    'cross-origin-resource-policy': 'cross-origin',
  });
  if (fileName !== undefined) {
    const name = encodeURIComponent(fileName).replaceAll("'", '%27');
    headers.set('content-disposition', `attachment; filename*=UTF-8''${name}`);
  }
  if (maxAge !== undefined) headers.set('cache-control', `public, max-age=${maxAge}`);
  return new Response(new Uint8Array(data), { headers });
}
