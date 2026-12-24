import { AsyncLocalStorage } from 'node:async_hooks';
import type { Logger } from '../domain/ports/platform.ts';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type LogLevel = keyof typeof LEVELS;

const context = new AsyncLocalStorage<{ requestId: string }>();

/** Runs a function whose log lines all carry the same request ID. */
export function withRequestId<T>(requestId: string, work: () => T): T {
  return context.run({ requestId }, work);
}

/** Describes an error for the logs: its type, message and place, never the data at hand. */
export function errorFields(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: 'unknown error' };
  const cause = error.cause instanceof Error ? { cause: error.cause.message.slice(0, 500) } : {};
  return {
    error: error.name,
    reason: error.message.slice(0, 500),
    stack: error.stack
      ?.split('\n')
      .slice(1, 6)
      .map((line) => line.trim()),
    ...cause,
  };
}

/** Writes one JSON object per line. Callers pass IDs and figures, never contents or secrets. */
export class JsonLogger implements Logger {
  readonly #minimum: number;
  readonly #write: (line: string) => void;

  constructor(
    level: LogLevel,
    write: (line: string) => void = (line) => {
      process.stdout.write(line);
    },
  ) {
    this.#minimum = LEVELS[level];
    this.#write = write;
  }

  debug(message: string, fields?: Record<string, unknown>): void {
    this.#log('debug', message, fields);
  }

  info(message: string, fields?: Record<string, unknown>): void {
    this.#log('info', message, fields);
  }

  warn(message: string, fields?: Record<string, unknown>): void {
    this.#log('warn', message, fields);
  }

  error(message: string, fields?: Record<string, unknown>): void {
    this.#log('error', message, fields);
  }

  #log(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
    if (LEVELS[level] < this.#minimum) return;
    const line = {
      time: new Date().toISOString(),
      level,
      message,
      ...context.getStore(),
      ...fields,
    };
    this.#write(`${JSON.stringify(line)}\n`);
  }
}
