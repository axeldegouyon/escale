import { DomainError, type ErrorCode } from '../domain/errors.ts';
import type { Logger } from '../domain/ports/platform.ts';
import { errorFields } from '../logging/logger.ts';
import type { Schemas } from './types.ts';

type Problem = Schemas['Problem'];

const STATUSES: Record<ErrorCode, [number, string]> = {
  invalid: [400, 'The request is not valid'],
  unauthenticated: [401, 'Sign in first'],
  step_up_required: [403, 'Prove your identity again'],
  forbidden: [403, 'Not allowed'],
  not_found: [404, 'Not found'],
  conflict: [409, 'Not possible in the current state'],
  too_large: [413, 'Too large'],
  rate_limited: [429, 'Too many requests'],
  unavailable: [503, 'Not available now'],
};

/** Describes a failure for a client. An unexpected one is logged, and tells nothing of its cause. */
export function problemOf(error: unknown, requestId: string, logger: Logger): Problem {
  if (error instanceof DomainError) {
    const [status, title] = STATUSES[error.code];
    const { reason, fields } = error.details;
    return {
      type: 'about:blank',
      title,
      status,
      code: error.code,
      detail: error.message,
      ...(reason ? { reason } : {}),
      ...(fields ? { fields } : {}),
      requestId,
    };
  }
  logger.error('unexpected error', errorFields(error));
  return {
    type: 'about:blank',
    title: 'Something went wrong',
    status: 500,
    code: 'unexpected',
    requestId,
  };
}

/** Builds the answer for a failure, as RFC 9457 describes it. */
export function problemResponse(error: unknown, requestId: string, logger: Logger): Response {
  const problem = problemOf(error, requestId, logger);
  const headers = new Headers({ 'content-type': 'application/problem+json' });
  if (error instanceof DomainError && error.details.retryAfter !== undefined) {
    headers.set('retry-after', String(error.details.retryAfter));
  }
  if (problem.status === 401) headers.set('www-authenticate', 'Bearer');
  return new Response(JSON.stringify(problem), { status: problem.status, headers });
}
