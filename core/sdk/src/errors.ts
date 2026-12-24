import type { Problem } from './types.ts';

/** The server refused a request, or could not answer it. */
export class EscaleError extends Error {
  /** HTTP status, or 0 when no answer came. */
  readonly status: number;
  readonly code: Problem['code'] | 'network';
  /** Tells apart the cases of one code, such as `totp_required`. */
  readonly reason: string | undefined;
  /** What is wrong with each field of the request. */
  readonly fields: Readonly<Record<string, string>>;
  /** Give it to the operator of the server: it is in the logs. */
  readonly requestId: string | undefined;
  /** Seconds to wait before the next try, when the server says so. */
  readonly retryAfter: number | undefined;

  constructor(
    problem: Pick<Problem, 'title'> & Partial<Problem>,
    retryAfter?: number,
    cause?: unknown,
  ) {
    super(problem.detail ?? problem.title, { cause });
    this.name = 'EscaleError';
    this.status = problem.status ?? 0;
    this.code = problem.code ?? (this.status === 0 ? 'network' : 'unexpected');
    this.reason = problem.reason;
    this.fields = problem.fields ?? {};
    this.requestId = problem.requestId;
    this.retryAfter = retryAfter;
  }
}

/** Reads the error of a response that is not a success. */
export async function errorOf(response: Response): Promise<EscaleError> {
  const wait = Number(response.headers.get('retry-after') ?? Number.NaN);
  let problem: Partial<Problem> = {};
  try {
    problem = (await response.json()) as Problem;
  } catch {
    // A proxy in front of the server may answer with a page
  }
  return new EscaleError(
    { title: `The server answered ${response.status}`, ...problem, status: response.status },
    Number.isNaN(wait) ? undefined : wait,
  );
}
