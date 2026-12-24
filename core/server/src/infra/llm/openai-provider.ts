import OpenAI, { APIConnectionError, APIError, APIUserAbortError } from 'openai';
import type {
  ChatCompletionContentPart,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions';
import type { ResponseInputContent, ResponseInputItem } from 'openai/resources/responses/responses';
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
import { parseToolArguments } from './tool-arguments.ts';

const TIMEOUT_MS = 90_000;

/** Encodes a file as a data URL. */
function dataUrl(file: LlmFile): string {
  return `data:${file.mediaType};base64,${file.data.toString('base64')}`;
}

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

/** Any provider that speaks the Responses API or Chat Completions. */
export class OpenAICompatibleProvider {
  readonly #client: OpenAI;
  readonly #model: string;
  readonly #style: 'responses' | 'chat_completions';

  constructor(config: LlmProviderConfig, model: string) {
    this.#client = new OpenAI({
      baseURL: config.baseUrl,
      apiKey: config.apiKey ?? 'none',
      timeout: TIMEOUT_MS,
      // The fallback decorator counts the tries
      maxRetries: 0,
    });
    this.#model = model;
    this.#style = config.apiStyle ?? 'chat_completions';
  }

  async *chatStream(request: ChatRequest): AsyncIterable<ChatDelta> {
    try {
      if (this.#style === 'responses') yield* this.#streamResponses(request);
      else yield* this.#streamCompletions(request);
    } catch (error) {
      throw wrap(error);
    }
  }

  async structured(request: StructuredRequest): Promise<{ value: unknown; usage: LlmUsage }> {
    try {
      return this.#style === 'responses'
        ? await this.#structuredResponse(request)
        : await this.#structuredCompletion(request);
    } catch (error) {
      throw wrap(error);
    }
  }

  async embed(
    texts: string[],
    context: { signal?: AbortSignal },
  ): Promise<{ vectors: number[][]; usage: LlmUsage }> {
    try {
      const response = await this.#client.embeddings.create(
        { model: this.#model, input: texts, encoding_format: 'float' },
        { signal: context.signal },
      );
      return {
        vectors: response.data.toSorted((a, b) => a.index - b.index).map((item) => item.embedding),
        usage: this.#usage(response.usage?.prompt_tokens, 0),
      };
    } catch (error) {
      throw wrap(error);
    }
  }

  #usage(inputTokens = 0, outputTokens = 0): LlmUsage {
    return { inputTokens, outputTokens, costMicros: 0, model: this.#model };
  }

  async *#streamResponses(request: ChatRequest): AsyncIterable<ChatDelta> {
    const stream = await this.#client.responses.create(
      {
        model: this.#model,
        instructions: request.system,
        input: request.messages.flatMap(toResponseItems),
        tools: request.tools.map((tool) => ({
          type: 'function' as const,
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
          // The gateway validates the arguments; strict mode refuses optional parameters
          strict: false,
        })),
        max_output_tokens: request.maxTokens,
        store: false,
        stream: true,
      },
      { signal: request.context.signal },
    );
    let calls = 0;
    for await (const event of stream) {
      if (event.type === 'response.output_text.delta') yield { type: 'text', text: event.delta };
      else if (event.type === 'response.output_item.done' && event.item.type === 'function_call') {
        calls += 1;
        yield {
          type: 'tool_call',
          call: {
            id: event.item.call_id,
            name: event.item.name,
            args: parseToolArguments(event.item.arguments),
          },
        };
      } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
        const { usage, incomplete_details: details } = event.response;
        const reason =
          details?.reason === 'content_filter' ? 'refused' : details ? 'length' : 'done';
        yield {
          type: 'end',
          reason: reason === 'done' && calls > 0 ? 'tools' : reason,
          usage: this.#usage(usage?.input_tokens, usage?.output_tokens),
        };
      } else if (event.type === 'response.failed' || event.type === 'error') {
        throw new LlmError('failed', 'The LLM provider failed while answering', true);
      }
    }
  }

  async *#streamCompletions(request: ChatRequest): AsyncIterable<ChatDelta> {
    const stream = await this.#client.chat.completions.create(
      {
        model: this.#model,
        messages: [
          { role: 'system', content: request.system },
          ...request.messages.map(toCompletionMessage),
        ],
        ...(request.tools.length > 0
          ? {
              tools: request.tools.map((tool) => ({
                type: 'function' as const,
                function: {
                  name: tool.name,
                  description: tool.description,
                  parameters: tool.inputSchema,
                },
              })),
            }
          : {}),
        max_completion_tokens: request.maxTokens,
        stream: true,
        stream_options: { include_usage: true },
      },
      { signal: request.context.signal },
    );
    const calls: { id: string; name: string; json: string }[] = [];
    let finish: string | null = null;
    let usage = this.#usage();
    for await (const chunk of stream) {
      if (chunk.usage)
        usage = this.#usage(chunk.usage.prompt_tokens, chunk.usage.completion_tokens);
      const choice = chunk.choices[0];
      if (!choice) continue;
      if (choice.delta.content) yield { type: 'text', text: choice.delta.content };
      for (const part of choice.delta.tool_calls ?? []) {
        const call = (calls[part.index] ??= { id: '', name: '', json: '' });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.name += part.function.name;
        call.json += part.function?.arguments ?? '';
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    if (finish === null) throw new LlmError('cut', 'The LLM provider stopped before the end', true);
    // A call cut by the token limit may hold wrong arguments: it must not run
    const complete = finish !== 'length' && finish !== 'content_filter';
    const usable = complete ? calls.filter(Boolean) : [];
    for (const [index, call] of usable.entries()) {
      yield {
        type: 'tool_call',
        call: {
          id: call.id || `call_${index}_${Date.now()}`,
          name: call.name,
          args: parseToolArguments(call.json),
        },
      };
    }
    yield {
      type: 'end',
      reason:
        finish === 'content_filter'
          ? 'refused'
          : finish === 'length'
            ? 'length'
            : usable.length > 0
              ? 'tools'
              : 'done',
      usage,
    };
  }

  async #structuredResponse(
    request: StructuredRequest,
  ): Promise<{ value: unknown; usage: LlmUsage }> {
    const response = await this.#client.responses.create(
      {
        model: this.#model,
        instructions: request.system,
        input: request.text,
        max_output_tokens: request.maxTokens,
        store: false,
        text: {
          format: {
            type: 'json_schema',
            name: request.name,
            schema: request.schema,
            strict: true,
          },
        },
      },
      { signal: request.context.signal },
    );
    return {
      value: parseStructured(response.output_text),
      usage: this.#usage(response.usage?.input_tokens, response.usage?.output_tokens),
    };
  }

  async #structuredCompletion(
    request: StructuredRequest,
  ): Promise<{ value: unknown; usage: LlmUsage }> {
    const response = await this.#client.chat.completions.create(
      {
        model: this.#model,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.text },
        ],
        max_completion_tokens: request.maxTokens,
        response_format: {
          type: 'json_schema',
          json_schema: { name: request.name, schema: request.schema, strict: true },
        },
      },
      { signal: request.context.signal },
    );
    return {
      value: parseStructured(response.choices[0]?.message.content ?? ''),
      usage: this.#usage(response.usage?.prompt_tokens, response.usage?.completion_tokens),
    };
  }
}

// The class is used through the port: this line makes the compiler check that it fits
void ((provider: OpenAICompatibleProvider): LLMProvider => provider);

/** Parses the JSON of a structured answer. */
function parseStructured(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new LlmError(
      'bad_output',
      'The model did not answer with the expected JSON',
      true,
      error,
    );
  }
}

/** Translates a message for the Responses API. */
function toResponseItems(message: LlmMessage): ResponseInputItem[] {
  if (message.role === 'user') {
    const files = (message.files ?? []).map((file): ResponseInputContent =>
      file.mediaType === 'application/pdf'
        ? { type: 'input_file', filename: 'document.pdf', file_data: dataUrl(file) }
        : { type: 'input_image', image_url: dataUrl(file), detail: 'auto' },
    );
    return [{ role: 'user', content: [...files, { type: 'input_text', text: message.text }] }];
  }
  if (message.role === 'tool') {
    return [{ type: 'function_call_output', call_id: message.callId, output: message.content }];
  }
  return [
    ...(message.text ? [{ role: 'assistant' as const, content: message.text }] : []),
    ...message.toolCalls.map((call) => ({
      type: 'function_call' as const,
      call_id: call.id,
      name: call.name,
      arguments: JSON.stringify(call.args),
    })),
  ];
}

/** Translates a message for Chat Completions. */
function toCompletionMessage(message: LlmMessage): ChatCompletionMessageParam {
  if (message.role === 'user') {
    if (!message.files?.length) return { role: 'user', content: message.text };
    const files = message.files.map((file): ChatCompletionContentPart =>
      file.mediaType === 'application/pdf'
        ? { type: 'file', file: { filename: 'document.pdf', file_data: dataUrl(file) } }
        : { type: 'image_url', image_url: { url: dataUrl(file) } },
    );
    return { role: 'user', content: [...files, { type: 'text', text: message.text }] };
  }
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.callId, content: message.content };
  }
  return {
    role: 'assistant',
    content: message.text || null,
    ...(message.toolCalls.length > 0
      ? {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: 'function' as const,
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        }
      : {}),
  };
}
