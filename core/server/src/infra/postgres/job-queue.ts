import { sql } from 'kysely';
import { newId, type ID } from '../../domain/ids.ts';
import { DEFAULT_MAX_ATTEMPTS, type Job, type JobKind, type NewJob } from '../../domain/job.ts';
import type { Clock, JobQueue, JobStore } from '../../domain/ports/platform.ts';
import { jsonb, type Database } from './database.ts';

/** Background work in PostgreSQL: each job is taken by one instance only. */
export class PgJobQueue implements JobQueue, JobStore {
  readonly #database: Database;
  readonly #clock: Clock;

  constructor(database: Database, clock: Clock) {
    this.#database = database;
    this.#clock = clock;
  }

  async enqueue(job: NewJob): Promise<void> {
    const now = this.#clock.now();
    await this.#database.db
      .insertInto('jobs')
      .values({
        id: newId(),
        kind: job.kind,
        payload: jsonb(job.payload),
        runAt: job.runAt ?? now,
        maxAttempts: job.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        dedupeKey: job.dedupeKey ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflict((conflict) =>
        conflict.column('dedupeKey').where('status', '=', 'queued').doNothing(),
      )
      .execute();
  }

  async claim(kinds: readonly JobKind[], leaseSeconds: number): Promise<Job | null> {
    const now = this.#clock.now();
    const lockedUntil = new Date(now.getTime() + leaseSeconds * 1000);
    // A job whose lease is over belonged to an instance that stopped: another one takes it, unless
    // it already had all its tries, since it may be what stops the instances
    const { rows } = await sql<Job>`
      WITH exhausted AS (
        UPDATE jobs SET status = 'failed', locked_until = NULL, updated_at = ${now},
          last_error = 'The server stopped during each try'
        WHERE status = 'running' AND locked_until < ${now} AND attempts >= max_attempts
      )
      UPDATE jobs SET status = 'running', attempts = attempts + 1,
        locked_until = ${lockedUntil}, updated_at = ${now}
      WHERE id = (
        SELECT id FROM jobs
        WHERE kind = ANY(${kinds}) AND (
          (status = 'queued' AND run_at <= ${now}) OR (status = 'running' AND locked_until < ${now} AND attempts < max_attempts)
        )
        ORDER BY run_at LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING id, kind, payload, attempts, max_attempts`.execute(this.#database.db);
    return rows[0] ?? null;
  }

  async extend(id: ID, leaseSeconds: number): Promise<void> {
    const now = this.#clock.now();
    await this.#database.db
      .updateTable('jobs')
      .set({ lockedUntil: new Date(now.getTime() + leaseSeconds * 1000), updatedAt: now })
      .where('id', '=', id)
      .where('status', '=', 'running')
      .execute();
  }

  async complete(id: ID): Promise<void> {
    await this.#set(id, { status: 'done', lockedUntil: null, lastError: null });
  }

  async retry(id: ID, delaySeconds: number, error: string): Promise<void> {
    const runAt = new Date(this.#clock.now().getTime() + delaySeconds * 1000);
    // The dedupe key may have been taken by a newer job in the meantime
    await this.#set(id, {
      status: 'queued',
      runAt,
      lockedUntil: null,
      dedupeKey: null,
      lastError: error.slice(0, 500),
    });
  }

  async fail(id: ID, error: string): Promise<void> {
    await this.#set(id, { status: 'failed', lockedUntil: null, lastError: error.slice(0, 500) });
  }

  async #set(
    id: ID,
    values: {
      status: string;
      runAt?: Date;
      lockedUntil: null;
      dedupeKey?: null;
      lastError: string | null;
    },
  ): Promise<void> {
    await this.#database.db
      .updateTable('jobs')
      .set({ ...values, updatedAt: this.#clock.now() })
      .where('id', '=', id)
      .execute();
  }
}
