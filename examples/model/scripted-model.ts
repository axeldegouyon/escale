import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}
/** What the fake model answers to one chat request. */
export interface Reply {
  text?: string;
  calls?: ToolCall[];
  /** Answers with this HTTP status instead, as a provider in trouble does. */
  status?: number;
}
interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: unknown;
}
/** One chat request as the provider receives it. */
export interface ChatCall {
  model: string;
  system: string;
  messages: Message[];
  tools: string[];
  /** Text of the last message, whoever wrote it. */
  last: string;
  lastRole: Message['role'];
}
/** The part of a request to the provider that the fake reads. */
interface ApiBody {
  model: string;
  input?: string | string[];
  messages?: Message[];
  tools?: { function: { name: string } }[];
  response_format?: { json_schema: { name: string; schema: Record<string, unknown> } };
}
type Structured = (name: string, input: string) => unknown;

const DIMENSIONS = 64;

// What Escale asks a new model, to learn what it can do
const CAPABLE_ANSWER = { color: 'blue', count: 3 };
const CAPABLE_REPLIES: Record<string, Reply> = {
  'Say hello.': { text: 'Hello' },
  'What is the weather in Paris and in Rome?': {
    calls: ['Paris', 'Rome'].map((city) => ({ name: 'get_weather', args: { city } })),
  },
};

/** Builds the answer to a structured request. */
function completion(value: unknown, usage: object): object {
  const message = { role: 'assistant', content: JSON.stringify(value) };
  return { choices: [{ index: 0, message, finish_reason: 'stop' }], usage };
}

/** Gives texts that share words close vectors, which is enough to test a semantic search. */
function vectorOf(text: string): number[] {
  const vector = Array.from({ length: DIMENSIONS }, () => 0);
  for (const word of text.toLowerCase().match(/\p{L}{3,}/gu) ?? []) {
    let hash = 7;
    for (const char of word) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
    vector[hash % DIMENSIONS]! += 1;
  }
  const length = Math.hypot(...vector) || 1;
  return vector.map((value) => value / length);
}

/** Gives the smallest value a strict JSON Schema accepts. */
function emptyValue(schema: Record<string, unknown>): unknown {
  if (Array.isArray(schema['enum'])) return schema['enum'][0];
  switch (schema['type']) {
    case 'object':
      return Object.fromEntries(
        Object.entries(schema['properties'] as Record<string, Record<string, unknown>>).map(
          ([name, item]) => [name, emptyValue(item)],
        ),
      );
    case 'array':
      return [];
    case 'boolean':
      return false;
    case 'integer':
    case 'number':
      return 0;
    default:
      return '';
  }
}

/** A provider that speaks Chat Completions, and answers what was planned instead of thinking. */
export class ScriptedModel {
  readonly calls: ChatCall[] = [];
  readonly structuredCalls: { name: string; input: string }[] = [];
  url = '';
  #replies: Reply[] = [];
  #respond: ((call: ChatCall) => Reply) | null = null;
  #structured: Structured | null = null;
  readonly #server = createServer((request, response) => {
    this.#serve(request, response).catch((error: unknown) => {
      response.writeHead(500).end(String(error));
    });
  });

  /** Starts on a port, or on a free one. */
  async start(port = 0, host = '127.0.0.1'): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(port, host, resolve));
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/v1`;
    return this;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  /** Plans the next answers, in order. */
  plan(...replies: Reply[]): void {
    this.#replies.push(...replies);
  }

  /** Answers every request that no plan covers. */
  respond(respond: (call: ChatCall) => Reply): void {
    this.#respond = respond;
  }

  /** Answers the structured requests; `undefined` gives an empty value. */
  structure(structured: Structured | null): void {
    this.#structured = structured;
  }

  /** Forgets the plans and the requests of the previous test. */
  reset(): void {
    this.calls.length = 0;
    this.structuredCalls.length = 0;
    this.#replies = [];
    this.#respond = null;
    this.#structured = null;
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as ApiBody;
    const json = (value: unknown, status = 200): void => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
    if (request.url?.endsWith('/embeddings')) {
      const input = [body.input ?? []].flat();
      const data = input.map((text, index) => ({
        object: 'embedding',
        index,
        embedding: vectorOf(text),
      }));
      return json({ object: 'list', model: body.model, data, usage });
    }
    const messages = body.messages ?? [];
    const last = messages.at(-1)!;
    const lastText = textOf(last.content);
    if (body.response_format) {
      const { name, schema } = body.response_format.json_schema;
      if (name === 'answer') return json(completion(CAPABLE_ANSWER, usage));
      this.structuredCalls.push({ name, input: lastText });
      const value = this.#structured?.(name, lastText) ?? emptyValue(schema);
      return json(completion(value, usage));
    }
    const call: ChatCall = {
      model: body.model,
      system: textOf(messages[0]!.content),
      messages: messages.slice(1),
      tools: (body.tools ?? []).map((tool) => tool.function.name),
      last: lastText,
      lastRole: last.role,
    };
    const capable = CAPABLE_REPLIES[call.last];
    if (capable) return this.#stream(response, capable, usage);
    this.calls.push(call);
    const reply = this.#replies.shift() ?? this.#respond?.(call) ?? { text: 'Hello.' };
    if (reply.status) return json({ error: { message: 'planned failure' } }, reply.status);
    this.#stream(response, reply, usage);
  }

  #stream(response: ServerResponse, reply: Reply, usage: object): void {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (choice: object | null, more: object = {}): void => {
      const chunk = { id: 'fake', object: 'chat.completion.chunk', model: 'fake', ...more };
      const choices = choice ? [{ index: 0, finish_reason: null, delta: {}, ...choice }] : [];
      response.write(`data: ${JSON.stringify({ ...chunk, choices })}\n\n`);
    };
    // Small pieces, as a real model streams
    for (const text of reply.text?.match(/[\s\S]{1,12}/g) ?? []) send({ delta: { content: text } });
    for (const [index, call] of (reply.calls ?? []).entries()) {
      const json = JSON.stringify(call.args);
      const id = `call_${this.calls.length}_${index}`;
      const start = { name: call.name, arguments: json.slice(0, 5) };
      send({ delta: { tool_calls: [{ index, id, type: 'function', function: start }] } });
      send({ delta: { tool_calls: [{ index, function: { arguments: json.slice(5) } }] } });
    }
    send({ finish_reason: reply.calls?.length ? 'tool_calls' : 'stop' });
    send(null, { usage });
    response.end('data: [DONE]\n\n');
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part: { text?: string }) => part.text ?? '').join('');
}
