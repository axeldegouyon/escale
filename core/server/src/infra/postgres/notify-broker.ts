import pg from 'pg';
import { sql } from 'kysely';
import type { Logger, RealtimeBroker } from '../../domain/ports/platform.ts';
import type { Database } from './database.ts';

const CHANNEL = 'escale_events';
const RECONNECT_MS = 2_000;
const MAX_BUFFER = 100;

type Listener = (payload: Record<string, unknown>) => void;

/** LISTEN/NOTIFY between instances, over one dedicated connection per instance. */
export class PgNotifyBroker implements RealtimeBroker {
  readonly #database: Database;
  readonly #url: string;
  readonly #logger: Logger;
  readonly #listeners = new Map<string, Set<Listener>>();
  #client: pg.Client | null = null;
  #closed = false;

  constructor(database: Database, url: string, logger: Logger) {
    this.#database = database;
    this.#url = url;
    this.#logger = logger;
  }

  /** Opens the listening connection, and opens it again whenever it breaks. */
  async start(): Promise<void> {
    if (this.#closed) return;
    const client = new pg.Client({ connectionString: this.#url, application_name: 'escale-live' });
    const again = (): void => {
      if (this.#client !== client) return;
      this.#client = null;
      client.removeAllListeners();
      client.on('error', () => undefined);
      void client.end().catch(() => undefined);
      if (!this.#closed) setTimeout(() => void this.start(), RECONNECT_MS).unref();
    };
    this.#client = client;
    client.on('error', again);
    client.on('end', again);
    client.on('notification', ({ payload }) => {
      const message = JSON.parse(payload ?? '{}') as { channel: string; data: never };
      for (const listener of this.#listeners.get(message.channel) ?? []) listener(message.data);
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
    } catch (error) {
      this.#logger.warn('live updates are not connected', { reason: (error as Error).message });
      again();
    }
  }

  async stop(): Promise<void> {
    this.#closed = true;
    await this.#client?.end().catch(() => undefined);
  }

  async notify(channel: string, payload: Record<string, unknown>): Promise<void> {
    const message = JSON.stringify({ channel, data: payload });
    await sql`SELECT pg_notify(${CHANNEL}, ${message})`.execute(this.#database.db);
  }

  async *subscribe(channel: string, signal: AbortSignal): AsyncIterable<Record<string, unknown>> {
    const buffer: Record<string, unknown>[] = [];
    let wake: () => void = () => undefined;
    const listener: Listener = (payload) => {
      // A page that stopped reading only needs to know that something changed
      if (buffer.length < MAX_BUFFER) buffer.push(payload);
      wake();
    };
    const listeners = this.#listeners.get(channel) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(channel, listeners);
    const onAbort = (): void => wake();
    signal.addEventListener('abort', onAbort);
    try {
      while (!signal.aborted) {
        const next = buffer.shift();
        if (next) yield next;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      listeners.delete(listener);
      if (listeners.size === 0) this.#listeners.delete(channel);
    }
  }
}
