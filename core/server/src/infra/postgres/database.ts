import { AsyncLocalStorage } from 'node:async_hooks';
import { CamelCasePlugin, Kysely, PostgresDialect, sql, type RawBuilder } from 'kysely';
import pg from 'pg';
import type { UnitOfWork } from '../../domain/ports/platform.ts';
import type { DB } from './db.d.ts';

// Counters and sizes stay far below 2^53, so numbers are safe and easier to use than strings
pg.types.setTypeParser(pg.types.builtins.INT8, Number);
// A day has no time zone: it stays text
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

export type Queries = Kysely<DB>;

/** Connections to Escale's own database. A transaction follows the asynchronous context. */
export class Database implements UnitOfWork {
  readonly pool: pg.Pool;
  readonly #root: Queries;
  readonly #current = new AsyncLocalStorage<Queries>();

  constructor(url: string, maxConnections = 10, onError: (error: Error) => void = () => {}) {
    this.pool = new pg.Pool({
      connectionString: url,
      max: maxConnections,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 30_000,
      application_name: 'escale',
    });
    // An idle connection that breaks must not stop the process: the pool opens another one
    this.pool.on('error', onError);
    this.#root = new Kysely<DB>({
      dialect: new PostgresDialect({ pool: this.pool }),
      plugins: [new CamelCasePlugin({ maintainNestedObjectKeys: true })],
    });
  }

  /** The current transaction, or the pool outside of one. */
  get db(): Queries {
    return this.#current.getStore() ?? this.#root;
  }

  /** Runs a function in one transaction; a nested call joins the current one. */
  async withinTx<T>(work: () => Promise<T>): Promise<T> {
    if (this.#current.getStore()) return work();
    return this.#root.transaction().execute((tx) => this.#current.run(tx, work));
  }

  /** Tells whether the database answers. */
  async ping(): Promise<boolean> {
    try {
      await this.pool.query({ text: 'SELECT 1', query_timeout: 2_000 } as pg.QueryConfig);
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.#root.destroy();
  }
}

/** Binds a value to a jsonb column. Without it, the driver would send arrays as SQL arrays. */
export function jsonb(value: unknown): RawBuilder<never> {
  return value === null || value === undefined
    ? sql<never>`null`
    : sql<never>`${JSON.stringify(value)}::jsonb`;
}
