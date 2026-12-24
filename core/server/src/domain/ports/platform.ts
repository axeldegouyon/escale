import type { ID } from '../ids.ts';
import type { DomainEvent } from '../events.ts';
import type { Job, JobKind, NewJob } from '../job.ts';

/** Saves related writes together or not at all. A nested call joins the current transaction. */
export interface UnitOfWork {
  withinTx<T>(work: () => Promise<T>): Promise<T>;
}

export interface Clock {
  now(): Date;
}

/** Publishes events in the caller's transaction, so none is lost and none is sent for nothing. */
export interface EventPublisher {
  publish(events: readonly DomainEvent[]): Promise<void>;
}

export interface JobQueue {
  enqueue(job: NewJob): Promise<void>;
}

export interface JobStore {
  /**
   * Takes the next due job for one instance, for the time of the lease.
   * A job that stopped its instance at every try is given up.
   */
  claim(kinds: readonly JobKind[], leaseSeconds: number): Promise<Job | null>;
  /** Keeps a job that is still running, for the time of one more lease. */
  extend(id: ID, leaseSeconds: number): Promise<void>;
  complete(id: ID): Promise<void>;
  retry(id: ID, delaySeconds: number, error: string): Promise<void>;
  fail(id: ID, error: string): Promise<void>;
}

/** Tells every instance, then every open page, that something changed. */
export interface RealtimeBroker {
  notify(channel: string, payload: Record<string, unknown>): Promise<void>;
  subscribe(channel: string, signal: AbortSignal): AsyncIterable<Record<string, unknown>>;
}

/** Authenticated encryption of what is stored or handed to a client. */
export interface SecretBox {
  /** @param context what the value belongs to; opening it elsewhere fails. */
  seal(plain: Buffer | string, context: string): Buffer;
  /** @throws Error when the value was altered or sealed for another context. */
  open(sealed: Buffer, context: string): Buffer;
  /** Keyed hash, for values whose plain hash could be guessed. */
  hash(value: Buffer | string, context: string): Buffer;
}

export interface AccessClaims {
  sub: ID;
  kind: 'visitor' | 'customer' | 'staff';
  lang: string;
  /** Session behind the token; a visitor has none. */
  sid?: ID;
  /** Time of the last proof of identity, in seconds. */
  authTime: number;
}

export interface AccessTokens {
  issue(claims: AccessClaims): Promise<{ token: string; expiresAt: Date }>;
  /** @returns `null` for a token that is expired, altered or made for another use. */
  verify(token: string): Promise<AccessClaims | null>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export interface CaptchaVerifier {
  verify(provider: string, secret: string, token: string): Promise<boolean>;
}

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}
