import {
  LlmError,
  type ChatDelta,
  type ChatRequest,
  type LlmCallContext,
  type LLMProvider,
  type LlmUsage,
  type StructuredRequest,
} from '../../domain/ports/llm.ts';
import type { Logger } from '../../domain/ports/platform.ts';
import { redactSecrets } from '../../domain/redaction.ts';

/** Tries a provider several times, then goes to its fallback when there is one. */
export class FallbackProvider implements LLMProvider {
  readonly #main: LLMProvider;
  readonly #fallback: LLMProvider | null;
  readonly #tries: number;
  readonly #logger: Logger;

  /** @param tries calls to the main provider before the fallback. */
  constructor(main: LLMProvider, fallback: LLMProvider | null, tries: number, logger: Logger) {
    this.#main = main;
    this.#fallback = fallback;
    this.#tries = tries;
    this.#logger = logger;
  }

  async *chatStream(request: ChatRequest): AsyncIterable<ChatDelta> {
    for (const [index, provider] of this.#attempts().entries()) {
      let started = false;
      try {
        for await (const delta of provider.chatStream(request)) {
          started = true;
          yield delta;
        }
        return;
      } catch (error) {
        // Once a part of the answer is out, another model cannot take over
        if (started) throw error;
        this.#next(error, index);
      }
    }
  }

  structured(request: StructuredRequest): Promise<{ value: unknown; usage: LlmUsage }> {
    return this.#run((provider) => provider.structured(request));
  }

  embed(
    texts: string[],
    context: LlmCallContext,
  ): Promise<{ vectors: number[][]; usage: LlmUsage }> {
    return this.#run((provider) => provider.embed(texts, context));
  }

  #attempts(): LLMProvider[] {
    const main = Array.from({ length: this.#tries }, () => this.#main);
    return this.#fallback ? [...main, this.#fallback] : main;
  }

  async #run<T>(call: (provider: LLMProvider) => Promise<T>): Promise<T> {
    for (const [index, provider] of this.#attempts().entries()) {
      try {
        return await call(provider);
      } catch (error) {
        this.#next(error, index);
      }
    }
    throw new LlmError('failed', 'The LLM provider failed', false);
  }

  /** Decides whether another try makes sense after an error, or throws it. */
  #next(error: unknown, index: number): void {
    const known = error instanceof LlmError ? error : null;
    if (known?.code === 'aborted') throw error;
    const attempts = this.#attempts().length;
    const canRetry = known?.retryable ?? true;
    if (index >= attempts - 1 || (!canRetry && !this.#fallback)) throw error;
    const toFallback = this.#fallback !== null && index === this.#tries - 1;
    this.#logger.warn(toFallback ? 'llm fallback provider used' : 'llm call will be retried', {
      code: known?.code ?? 'failed',
    });
  }
}

/** Removes card numbers, keys and passwords from everything sent to a provider. */
export class RedactingProvider implements LLMProvider {
  readonly #inner: LLMProvider;

  constructor(inner: LLMProvider) {
    this.#inner = inner;
  }

  chatStream(request: ChatRequest): AsyncIterable<ChatDelta> {
    return this.#inner.chatStream({
      ...request,
      messages: request.messages.map((message) => {
        if (message.role === 'tool') return { ...message, content: redactSecrets(message.content) };
        return { ...message, text: redactSecrets(message.text) };
      }),
    });
  }

  structured(request: StructuredRequest): Promise<{ value: unknown; usage: LlmUsage }> {
    return this.#inner.structured({ ...request, text: redactSecrets(request.text) });
  }

  embed(
    texts: string[],
    context: LlmCallContext,
  ): Promise<{ vectors: number[][]; usage: LlmUsage }> {
    return this.#inner.embed(texts.map(redactSecrets), context);
  }
}

export interface Prices {
  /** Micros per million tokens. */
  input: number;
  output: number;
}

export interface UsageRecorder {
  record(entry: {
    provider: string;
    model: string;
    principalKind: string;
    usage: LlmUsage | null;
  }): Promise<void>;
}

/** Counts the tokens and the cost of every call of one model, failures included. */
export class MeteringProvider implements LLMProvider {
  readonly #inner: LLMProvider;
  readonly #provider: string;
  readonly #model: string;
  readonly #prices: Prices;
  readonly #recorder: UsageRecorder;

  constructor(
    inner: LLMProvider,
    provider: string,
    model: string,
    prices: Prices,
    recorder: UsageRecorder,
  ) {
    this.#inner = inner;
    this.#provider = provider;
    this.#model = model;
    this.#prices = prices;
    this.#recorder = recorder;
  }

  async *chatStream(request: ChatRequest): AsyncIterable<ChatDelta> {
    let recorded = false;
    try {
      for await (const delta of this.#inner.chatStream(request)) {
        if (delta.type !== 'end') {
          yield delta;
          continue;
        }
        const usage = this.#priced(delta.usage);
        recorded = true;
        await this.#record(request.context, usage);
        yield { ...delta, usage };
      }
    } finally {
      // Also reached when the requester leaves before the end
      if (!recorded) await this.#record(request.context, null);
    }
  }

  structured(request: StructuredRequest): Promise<{ value: unknown; usage: LlmUsage }> {
    return this.#meter(request.context, () => this.#inner.structured(request));
  }

  embed(
    texts: string[],
    context: LlmCallContext,
  ): Promise<{ vectors: number[][]; usage: LlmUsage }> {
    return this.#meter(context, () => this.#inner.embed(texts, context));
  }

  async #meter<T extends { usage: LlmUsage }>(
    context: LlmCallContext,
    call: () => Promise<T>,
  ): Promise<T> {
    let result: T;
    try {
      result = await call();
    } catch (error) {
      await this.#record(context, null);
      throw error;
    }
    const usage = this.#priced(result.usage);
    await this.#record(context, usage);
    return { ...result, usage };
  }

  #priced(usage: LlmUsage): LlmUsage {
    const cost = usage.inputTokens * this.#prices.input + usage.outputTokens * this.#prices.output;
    return { ...usage, costMicros: Math.ceil(cost / 1_000_000) };
  }

  async #record(context: LlmCallContext, usage: LlmUsage | null): Promise<void> {
    await this.#recorder.record({
      provider: this.#provider,
      model: this.#model,
      principalKind: context.principalKind,
      usage,
    });
  }
}
