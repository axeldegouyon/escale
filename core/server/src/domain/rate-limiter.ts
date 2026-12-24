import type { Clock } from './ports/platform.ts';

const SWEEP_EVERY = 5_000;

/** Token buckets in the memory of one instance. The keys are never stored elsewhere. */
export class RateLimiter {
  readonly #clock: Clock;
  readonly #buckets = new Map<string, { tokens: number; at: number; perMinute: number }>();
  #calls = 0;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /**
   * Takes one token from the bucket of a key.
   * @returns 0 when the call may go on, or the number of seconds to wait.
   */
  take(key: string, perMinute: number): number {
    const now = this.#clock.now().getTime();
    this.#calls += 1;
    if (this.#calls % SWEEP_EVERY === 0) this.#sweep(now);
    const bucket = this.#buckets.get(key) ?? { tokens: perMinute, at: now, perMinute };
    const refilled = bucket.tokens + (Math.max(0, now - bucket.at) / 60_000) * perMinute;
    const tokens = Math.min(perMinute, refilled);
    const allowed = tokens >= 1;
    this.#buckets.set(key, { tokens: allowed ? tokens - 1 : tokens, at: now, perMinute });
    return allowed ? 0 : Math.max(1, Math.ceil(((1 - tokens) / perMinute) * 60));
  }

  /** Forgets the buckets that are full again. */
  #sweep(now: number): void {
    for (const [key, bucket] of this.#buckets) {
      if (now - bucket.at > 60_000) this.#buckets.delete(key);
    }
  }
}
