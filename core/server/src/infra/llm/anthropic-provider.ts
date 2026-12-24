import Anthropic, { APIConnectionError, APIError, APIUserAbortError } from '@anthropic-ai/sdk';
import { isObject } from '../../domain/json.ts';
import {
  LlmError,
  type ChatDelta,
  type ChatRequest,
  type LlmFile,
  type LlmMessage,
  type LLMProvider,
  type LlmProviderConfig,
  type LlmUsage,
  type StructuredRequest,
} from '../../domain/ports/llm.ts';

const TIMEOUT_MS = 90_000;

/** Turns an error of the SDK into one a fallback can decide on. */
function wrap(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  if (error instanceof APIUserAbortError) return new LlmError('aborted', 'Aborted', false, error);
  if (error instanceof APIConnectionError) {
    return new LlmError('unreachable', 'The LLM provider cannot be reached', true, error);
  }
  if (error instanceof APIError) {
    const status = Number(error.status ?? 0);
    const retryable = status === 408 || status === 409 || status === 429 || status >= 500;
    return new LlmError(`http_${status}`, `The LLM provider answered ${status}`, retryable, error);
  }
  return new LlmError('failed', 'The LLM provider failed', true, error);
}

/** Any provider that speaks the Anthropic Messages API. */
export class AnthropicCompatibleProvider {
  readonly #client: Anthropic;
  readonly #model: string;

  constructor(config: LlmProviderConfig, model: string) {
    this.#client = new Anthropic({
      baseURL: config.baseUrl,
      apiKey: config.apiKey ?? 'none',
      timeout: TIMEOUT_MS,
      // The fallback decorator counts the tries
      maxRetries: 0,
    });
    this.#model = model;
  }

  async *chatStream(request: ChatRequest): AsyncIterable<ChatDelta> {
    try {
      const stream = this.#client.messages.stream(
        {
          model: this.#model,
          max_tokens: request.maxTokens,
          system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
          messages: this.#messages(request.messages),
          ...(request.tools.length > 0
            ? {
                tools: request.tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  input_schema: { ...tool.inputSchema, type: 'object' as const },
                })),
              }
            : {}),
        },
        { signal: request.context.signal },
      );
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          yield { type: 'text', text: event.delta.text };
        }
      }
      const message = await stream.finalMessage();
      // Tool calls are complete only when the model stopped to make them
      const calls = message.stop_reason === 'tool_use' ? message.content : [];
      for (const block of calls) {
        if (block.type !== 'tool_use') continue;
        yield {
          type: 'tool_call',
          call: {
            id: block.id,
            name: block.name,
            args: isObject(block.input) ? block.input : { invalid_json: true },
          },
        };
      }
      yield {
        type: 'end',
        reason: endReason(message.stop_reason),
        usage: this.#usage(message.usage),
        opaque: { model: this.#model, content: message.content },
      };
    } catch (error) {
      throw wrap(error);
    }
  }

  async structured(request: StructuredRequest): Promise<{ value: unknown; usage: LlmUsage }> {
    try {
      const message = await this.#client.messages.create(
        {
          model: this.#model,
          max_tokens: request.maxTokens,
          system: request.system,
          messages: [{ role: 'user', content: request.text }],
          output_config: { format: { type: 'json_schema', schema: request.schema } },
        },
        { signal: request.context.signal },
      );
      if (message.stop_reason !== 'end_turn') {
        throw new LlmError('bad_output', 'The model did not finish the expected JSON', true);
      }
      const text = message.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('');
      return { value: JSON.parse(text), usage: this.#usage(message.usage) };
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new LlmError('bad_output', 'The model did not answer with JSON', true, error);
      }
      throw wrap(error);
    }
  }

  embed(): Promise<never> {
    return Promise.reject(
      new LlmError(
        'unsupported',
        'The Messages API has no embeddings: choose another provider',
        false,
      ),
    );
  }

  #usage(usage: Anthropic.Usage): LlmUsage {
    return {
      inputTokens:
        usage.input_tokens +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0),
      outputTokens: usage.output_tokens,
      costMicros: 0,
      model: this.#model,
    };
  }

  /** Translates the messages; consecutive tool results go back in a single user message. */
  #messages(messages: LlmMessage[]): Anthropic.MessageParam[] {
    const result: Anthropic.MessageParam[] = [];
    for (const message of messages) {
      if (message.role === 'assistant') {
        result.push({ role: 'assistant', content: this.#assistantContent(message) });
        continue;
      }
      const content: Anthropic.ContentBlockParam[] =
        message.role === 'tool'
          ? [
              {
                type: 'tool_result',
                tool_use_id: message.callId,
                content: message.content,
                is_error: !message.ok,
              },
            ]
          : [...(message.files ?? []).map(toFileBlock), { type: 'text', text: message.text }];
      const last = result.at(-1);
      if (last?.role === 'user' && Array.isArray(last.content)) last.content.push(...content);
      else result.push({ role: 'user', content });
    }
    return result;
  }

  #assistantContent(
    message: Extract<LlmMessage, { role: 'assistant' }>,
  ): Anthropic.ContentBlockParam[] {
    // Reasoning blocks are valid only unchanged and on the model that wrote them
    if (message.opaque?.model === this.#model) {
      return message.opaque.content as Anthropic.ContentBlockParam[];
    }
    return [
      ...(message.text ? [{ type: 'text' as const, text: message.text }] : []),
      ...message.toolCalls.map((call) => ({
        type: 'tool_use' as const,
        id: call.id,
        name: call.name,
        input: call.args,
      })),
    ];
  }
}

// The class is used through the port: this line makes the compiler check that it fits
void ((provider: AnthropicCompatibleProvider): LLMProvider => provider);

/** Translates the stop reason of the Messages API. */
function endReason(reason: string | null): 'done' | 'tools' | 'length' | 'refused' {
  switch (reason) {
    case 'tool_use':
      return 'tools';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'length';
    case 'end_turn':
    case 'stop_sequence':
      return 'done';
    case 'schema_enforcement_failed':
      throw new LlmError('bad_output', 'The model could not follow the tool schema', true);
    default:
      return 'refused';
  }
}

/** Builds the block of an image or a PDF. */
function toFileBlock(file: LlmFile): Anthropic.ContentBlockParam {
  const data = file.data.toString('base64');
  return file.mediaType === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : {
        type: 'image',
        source: {
          type: 'base64',
          media_type: file.mediaType as Anthropic.Base64ImageSource['media_type'],
          data,
        },
      };
}
