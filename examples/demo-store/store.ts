import { createServer, type IncomingMessage, type Server } from 'node:http';
import { jwtVerify, SignJWT } from 'jose';
import pg from 'pg';

/**
 * A small online store, as a company would already have it. It shows the three things a host app
 * does for Escale: it signs its customers in, it runs an operation for a tool, and it shows the
 * chat on its pages.
 */
export interface StoreOptions {
  databaseUrl: string;
  /** Shared with Escale, to sign the tokens of the customers. */
  hostSecret: string;
  /** What Escale sends in the `Authorization` header of its requests. */
  credential: string;
  /** Address of the Web template, as the browser sees it. */
  webUrl: string;
  port?: number;
}
interface Answer {
  status: number;
  body: string | object;
}

export const CONNECTOR_NAME = 'Demo store';
const ISSUER = 'demo-store';
const TOKEN_LIFETIME = '60s';
const MAX_BODY_BYTES = 10_000;

/** Starts the store. */
export async function startStore(options: StoreOptions): Promise<Server> {
  const database = new pg.Pool({ connectionString: options.databaseUrl, max: 4 });
  const store = new Store(database, options);
  const server = createServer((request, response) => {
    store
      .answer(request)
      .catch((error: unknown): Answer => {
        console.error(error);
        return { status: 500, body: { error: 'unexpected' } };
      })
      .then(({ status, body }) => {
        const isPage = typeof body === 'string';
        response.writeHead(status, {
          'content-type': isPage ? 'text/html; charset=utf-8' : 'application/json',
          'cache-control': 'no-store',
        });
        response.end(isPage ? body : JSON.stringify(body));
      }, console.error);
  });
  server.on('close', () => void database.end());
  await new Promise<void>((resolve) => server.listen(options.port ?? 8090, resolve));
  return server;
}

class Store {
  readonly #database: pg.Pool;
  readonly #options: StoreOptions;

  constructor(database: pg.Pool, options: StoreOptions) {
    this.#database = database;
    this.#options = options;
  }

  async answer(request: IncomingMessage): Promise<Answer> {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://store');
    switch (`${request.method} ${pathname}`) {
      case 'GET /':
        return { status: 200, body: page(this.#options.webUrl) };
      case 'GET /healthz':
        return { status: 200, body: { ok: true } };
      case 'GET /escale-token':
        return this.#token(searchParams.get('customer') ?? '');
      case 'POST /api/refunds':
        return this.#refund(request);
      default:
        return { status: 404, body: { error: 'not_found' } };
    }
  }

  /**
   * Gives a token that tells Escale who the customer is.
   * A real store takes the customer from its own session. This one lets anybody choose, so that
   * the demo needs no password.
   */
  async #token(customer: string): Promise<Answer> {
    const { rows } = await this.#database.query<{ email: string; full_name: string }>(
      'SELECT email, full_name FROM customers WHERE external_id = $1',
      [customer],
    );
    const [found] = rows;
    if (!found) return { status: 404, body: { error: 'not_found' } };
    const token = await new SignJWT({ email: found.email, name: found.full_name })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setSubject(customer)
      .setIssuedAt()
      .setExpirationTime(TOKEN_LIFETIME)
      .sign(Buffer.from(this.#options.hostSecret));
    return { status: 200, body: { token } };
  }

  /** Refunds an order. The assertion proves which customer Escale asks for. */
  async #refund(request: IncomingMessage): Promise<Answer> {
    if (request.headers.authorization !== this.#options.credential) {
      return { status: 401, body: { error: 'unauthenticated' } };
    }
    const customer = await this.#customerOf(request.headers['escale-assertion']);
    if (!customer) return { status: 403, body: { error: 'forbidden' } };
    const { order_number: number } = (await readJson(request)) as { order_number?: unknown };
    // A second call finds the payment refunded already, and answers the same
    const { rows } = await this.#database.query<{ amount_cents: number }>(
      `UPDATE payments p SET status = 'refunded'
       FROM orders o JOIN customers c ON c.id = o.customer_id
       WHERE p.order_id = o.id AND o.number = $1 AND c.external_id = $2
       RETURNING p.amount_cents`,
      [String(number), customer],
    );
    const [payment] = rows;
    if (!payment) return { status: 404, body: { error: 'not_found' } };
    return { status: 200, body: { order_number: number, refunded_cents: payment.amount_cents } };
  }

  /** Reads the customer of an assertion. @returns null when Escale did not sign it. */
  async #customerOf(assertion: string | string[] | undefined): Promise<string | null> {
    const { rows } = await this.#database.query<{ assertion_key: string }>(
      'SELECT assertion_key FROM escale_integration',
    );
    if (typeof assertion !== 'string' || !rows[0]) return null;
    try {
      const key = Buffer.from(rows[0].assertion_key, 'base64');
      const { payload } = await jwtVerify(assertion, key, {
        algorithms: ['HS256'],
        issuer: 'escale',
        audience: CONNECTOR_NAME,
      });
      return typeof payload['customer_external_id'] === 'string'
        ? payload['customer_external_id']
        : null;
    } catch {
      return null;
    }
  }
}

async function readJson(request: IncomingMessage): Promise<object> {
  let text = '';
  for await (const chunk of request) {
    text += String(chunk);
    if (text.length > MAX_BODY_BYTES) throw new Error('The request is too large');
  }
  const value: unknown = JSON.parse(text || '{}');
  return typeof value === 'object' && value !== null ? value : {};
}

/** The page of the store, with the chat widget in its corner. */
function page(webUrl: string): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Demo store</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem }
  button { font: inherit; padding: .4rem .9rem; margin-right: .5rem }
  [aria-pressed=true] { font-weight: bold }
  .highlight { outline: 3px solid orange }
</style>
<h1>Demo store</h1>
<p>Choose who you are, then open the chat in the corner.</p>
<p>
  <button data-customer="">Visitor</button>
  <button data-customer="alice">Alice</button>
  <button data-customer="bruno">Bruno</button>
</p>
<h2 id="returns">Returns</h2>
<p>A product can come back within 30 days.</p>
<script>
  const customer = new URLSearchParams(location.search).get('customer') ?? '';
  for (const button of document.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.customer === customer));
    button.onclick = () => { location.search = '?customer=' + button.dataset.customer };
  }
  window.EscaleWidget = {
    hostToken: customer && (async () => {
      const response = await fetch('/escale-token?customer=' + customer);
      return (await response.json()).token;
    }),
    tools: {
      show_section({ section }) {
        const title = document.getElementById(section);
        title?.scrollIntoView();
        title?.classList.add('highlight');
        return { shown: Boolean(title) };
      },
    },
  };
</script>
<script async src="${webUrl}/widget/loader.js"></script>
</html>
`;
}

if (import.meta.main) {
  const { env } = process;
  const server = await startStore({
    databaseUrl: env['STORE_DATABASE_URL'] ?? 'postgres://store:store@127.0.0.1:5433/store',
    hostSecret: env['DEMO_HOST_SECRET'] ?? '',
    credential: `Bearer ${env['DEMO_API_KEY'] ?? ''}`,
    webUrl: env['ESCALE_WEB_URL'] ?? 'http://localhost:8081',
    port: Number(env['PORT'] ?? 8090),
  });
  console.log('The store is open');
  process.once('SIGTERM', () => server.close(() => process.exit(0)));
}
