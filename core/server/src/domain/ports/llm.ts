import type { JsonSchema } from '../json.ts';

export const LLM_TASKS = ['agent', 'guard', 'summary', 'embedding', 'simulation'] as const;
export type LlmTask = (typeof LLM_TASKS)[number];

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LlmFile {
  mediaType: string;
  data: Buffer;
}

export type LlmMessage =
  | { role: 'user'; text: string; files?: LlmFile[] }
  | {
      role: 'assistant';
      text: string;
      toolCalls: LlmToolCall[];
      /** Blocks the same provider wants back unchanged, such as its reasoning, within one run. */
      opaque?: { model: string; content: unknown };
    }
  | { role: 'tool'; callId: string; name: string; content: string; ok: boolean };

export interface LlmTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

/** Who and what a call is made for: used by the counters, never sent to the provider. */
export interface LlmCallContext {
  principalKind: string;
  signal?: AbortSignal;
}

export interface ChatRequest {
  system: string;
  messages: LlmMessage[];
  tools: LlmTool[];
  maxTokens: number;
  context: LlmCallContext;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  model: string;
}

export type ChatDelta =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; call: LlmToolCall }
  | {
      type: 'end';
      reason: 'done' | 'tools' | 'length' | 'refused';
      usage: LlmUsage;
      opaque?: { model: string; content: unknown };
    };

export interface StructuredRequest {
  system: string;
  text: string;
  /** Name of the expected object, for the providers that ask for one. */
  name: string;
  schema: JsonSchema;
  maxTokens: number;
  context: LlmCallContext;
}

export interface LlmCapabilities {
  chat: boolean;
  streaming: boolean;
  tools: boolean;
  parallelTools: boolean;
  structured: boolean;
  embeddings: boolean;
}

/** A model that answers in a conversation and calls tools. */
export interface ChatModel {
  chatStream(request: ChatRequest): AsyncIterable<ChatDelta>;
}

/** A model that fills an object that follows a schema. */
export interface StructuredModel {
  structured(request: StructuredRequest): Promise<{ value: unknown; usage: LlmUsage }>;
}

/** A model that turns texts into vectors. */
export interface EmbeddingModel {
  embed(
    texts: string[],
    context: LlmCallContext,
  ): Promise<{ vectors: number[][]; usage: LlmUsage }>;
}

/** One model of one provider. What it can really do is only known after its capability test. */
export interface LLMProvider extends ChatModel, StructuredModel, EmbeddingModel {}

/** A failure of the provider, told apart so that a fallback or a retry makes sense. */
export class LlmError extends Error {
  readonly retryable: boolean;
  readonly code: string;

  constructor(code: string, message: string, retryable: boolean, cause?: unknown) {
    super(message, { cause });
    this.name = 'LlmError';
    this.code = code;
    this.retryable = retryable;
  }
}

export interface LlmProviderConfig {
  id: string;
  name: string;
  kind: 'openai' | 'anthropic';
  baseUrl: string;
  apiStyle: 'responses' | 'chat_completions' | null;
  apiKey: string | null;
}

/** Builds the adapter of a provider for one model. */
export type LlmProviderFactory = (config: LlmProviderConfig, model: string) => LLMProvider;
