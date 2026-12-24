/** Kinds of failures the application can explain to a client. */
export type ErrorCode =
  | 'invalid'
  | 'unauthenticated'
  | 'step_up_required'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'too_large'
  | 'rate_limited'
  | 'unavailable';

export interface ErrorDetails {
  /** Fields at fault, by name, with a message for each. */
  fields?: Record<string, string>;
  /** Seconds to wait before a retry. */
  retryAfter?: number;
  /** Machine-readable reason, more precise than the code. */
  reason?: string;
}

/** An expected failure whose message is safe to show to the requester. */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails;

  constructor(code: ErrorCode, message: string, details: ErrorDetails = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

/** Builds the error for a value that breaks a rule, naming the field at fault. */
export function invalid(field: string, message: string): DomainError {
  return new DomainError('invalid', message, { fields: { [field]: message } });
}

/** Builds the error for a missing resource, or one the requester may not know about. */
export function notFound(what: string): DomainError {
  return new DomainError('not_found', `${what} not found`);
}

/** Builds the error for a requester without the needed rights. */
export function forbidden(message = 'You are not allowed to do this'): DomainError {
  return new DomainError('forbidden', message);
}

/** Builds the error for a request that contradicts the current state. */
export function conflict(message: string, reason?: string): DomainError {
  return new DomainError('conflict', message, reason === undefined ? {} : { reason });
}

/** Builds the error for a dependency that cannot answer now. */
export function unavailable(message: string): DomainError {
  return new DomainError('unavailable', message);
}
