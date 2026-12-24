import { setTimeout as sleep } from 'node:timers/promises';
import type { Job, JobKind } from '../../domain/job.ts';
import { retryDelay } from '../../domain/job.ts';
import type { JobStore, Logger } from '../../domain/ports/platform.ts';

/** Runs the jobs of one or more kinds. */
export interface JobHandler {
  handle(job: Job): Promise<void>;
}

const POLL_MS = 1_000;
const LEASE_SECONDS = 300;

/** Takes due jobs, runs them and retries the ones that fail, with exponential backoff. */
export class JobRunner {
  readonly #store: JobStore;
  readonly #handlers: ReadonlyMap<JobKind, JobHandler>;
  readonly #logger: Logger;
  readonly #abort = new AbortController();
  #workers: Promise<void>[] = [];

  constructor(store: JobStore, handlers: ReadonlyMap<JobKind, JobHandler>, logger: Logger) {
    this.#store = store;
    this.#handlers = handlers;
    this.#logger = logger;
  }

  /** Starts a number of workers in this process. */
  start(concurrency: number): void {
    this.#workers = Array.from({ length: concurrency }, () => this.#work());
  }

  /** Stops taking jobs and waits for the ones that run. */
  async stop(): Promise<void> {
    this.#abort.abort();
    await Promise.all(this.#workers);
  }

  /**
   * Runs one due job.
   * @returns false when nothing was due.
   */
  async runOnce(): Promise<boolean> {
    const job = await this.#store.claim([...this.#handlers.keys()], LEASE_SECONDS);
    if (!job) return false;
    const started = performance.now();
    // Without this, another instance would take a long job while it still runs here
    const heartbeat = setInterval(() => void this.#extend(job), (LEASE_SECONDS * 1000) / 3);
    try {
      await this.#handlers.get(job.kind)!.handle(job);
      await this.#store.complete(job.id);
      this.#logger.info('job done', {
        jobId: job.id,
        kind: job.kind,
        durationMs: Math.round(performance.now() - started),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      const last = job.attempts >= job.maxAttempts;
      if (last) await this.#store.fail(job.id, reason);
      else await this.#store.retry(job.id, retryDelay(job.kind, job.attempts), reason);
      this.#logger[last ? 'error' : 'warn'](last ? 'job failed' : 'job will be retried', {
        jobId: job.id,
        kind: job.kind,
        attempts: job.attempts,
        reason: reason.slice(0, 300),
      });
    } finally {
      clearInterval(heartbeat);
    }
    return true;
  }

  /** Keeps the lease of a job that still runs. A failure is only logged: the next beat retries. */
  async #extend(job: Job): Promise<void> {
    try {
      await this.#store.extend(job.id, LEASE_SECONDS);
    } catch (error) {
      this.#logger.warn('job lease not extended', {
        jobId: job.id,
        reason: error instanceof Error ? error.message : 'unknown error',
      });
    }
  }

  async #work(): Promise<void> {
    const { signal } = this.#abort;
    while (!signal.aborted) {
      let busy = false;
      try {
        busy = await this.runOnce();
      } catch (error) {
        // The database is away: the next poll tries again
        this.#logger.error('job store unavailable', {
          reason: error instanceof Error ? error.message : 'unknown error',
        });
      }
      if (!busy) await sleep(POLL_MS, undefined, { signal }).catch(() => undefined);
    }
  }
}
