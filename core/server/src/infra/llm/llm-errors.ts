import { LlmError } from '../../domain/ports/llm.ts';

export interface LlmClientOptions {
  /** Longest time a request may take, its answer included. */
  timeoutSeconds: number;
}

type ErrorClass = abstract new (...args: never[]) => Error;

/** Error classes that every SDK of a provider has, under its own names. */
interface SdkErrors {
  aborted: ErrorClass;
  connection: ErrorClass;
  api: ErrorClass;
}

/** Builds the function that turns an error of an SDK into one a fallback can decide on. */
export function errorWrapper(sdk: SdkErrors): (error: unknown) => LlmError {
  return (error) => {
    if (error instanceof LlmError) return error;
    if (error instanceof sdk.aborted) return new LlmError('aborted', 'Aborted', false, error);
    if (error instanceof sdk.connection) {
      return new LlmError('unreachable', 'The LLM provider cannot be reached', true, error);
    }
    if (error instanceof sdk.api) {
      const status = Number((error as { status?: unknown }).status ?? 0);
      const retryable = status === 408 || status === 409 || status === 429 || status >= 500;
      const message = `The LLM provider answered ${status}`;
      return new LlmError(`http_${status}`, message, retryable, error);
    }
    return new LlmError('failed', 'The LLM provider failed', true, error);
  };
}
