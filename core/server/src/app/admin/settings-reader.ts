import type { SettingsRepository } from '../../domain/ports/admin.ts';
import type { Settings } from '../../domain/settings.ts';
import type { Clock } from '../../domain/ports/platform.ts';

const CACHE_MS = 2_000;

/** Gives the general settings, which nearly every request reads, from a short-lived copy. */
export class SettingsReader {
  readonly #repository: SettingsRepository;
  readonly #clock: Clock;
  #cached: { value: Promise<Settings>; until: number } | null = null;

  constructor(repository: SettingsRepository, clock: Clock) {
    this.#repository = repository;
    this.#clock = clock;
  }

  current(): Promise<Settings> {
    const now = this.#clock.now().getTime();
    if (!this.#cached || this.#cached.until <= now) {
      const value = this.#repository.general();
      this.#cached = { value, until: now + CACHE_MS };
      // A failed read must not be served again
      value.catch(() => this.forget());
    }
    return this.#cached.value;
  }

  /** Drops the copy after a change made by this instance. */
  forget(): void {
    this.#cached = null;
  }
}
