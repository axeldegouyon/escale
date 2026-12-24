import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { ChatDelta, ChatRequest, LLMProvider } from '../../src/domain/ports/llm.ts';
import { AnthropicCompatibleProvider } from '../../src/infra/llm/anthropic-provider.ts';
import { OpenAICompatibleProvider } from '../../src/infra/llm/openai-provider.ts';
import { HostApp } from '../helpers/host-app.ts';

const api = new HostApp();
before(() => api.start());
after(() => api.stop());

const CONFIG = { id: 'p', name: 'P', baseUrl: '', apiStyle: null, apiKey: 'key' };
const OPTIONS = { timeoutSeconds: 10 };
const PNG = Buffer.from('image');
const REQUEST: ChatRequest = {
  system: 'Rules',
  messages: [
    { role: 'user', text: 'Hi', files: [{ mediaType: 'image/png', data: PNG }] },
    {
      role: 'assistant',
      text: '',
      toolCalls: [
        { id: 'a', name: 'read', args: { id: 1 } },
        { id: 'b', name: 'read', args: { id: 2 } },
      ],
    },
    { role: 'tool', callId: 'a', name: 'read', content: 'one', ok: true },
    { role: 'tool', callId: 'b', name: 'read', content: 'two', ok: false },
  ],
  tools: [{ name: 'read', description: 'Reads', inputSchema: { type: 'object', properties: {} } }],
  maxTokens: 100,
  context: { principalKind: 'test' },
};
const collect = async (provider: LLMProvider, request = REQUEST): Promise<ChatDelta[]> => {
  const deltas: ChatDelta[] = [];
  for await (const delta of provider.chatStream(request)) deltas.push(delta);
  return deltas;
};
const events = (...list: { type: string }[]) => ({
  headers: { 'content-type': 'text/event-stream' },
  raw: list.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
});

describe('the Messages API', () => {
  const provider = (): LLMProvider =>
    new AnthropicCompatibleProvider(
      { ...CONFIG, kind: 'anthropic', baseUrl: api.url },
      'claude',
      OPTIONS,
    );
  const start = {
    type: 'message_start',
    message: {
      ...{ id: 'm', type: 'message', role: 'assistant', model: 'claude', content: [] },
      ...{ stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } },
    },
  };
  const end = (reason: string) => [
    {
      type: 'message_delta',
      delta: { stop_reason: reason, stop_sequence: null },
      usage: { output_tokens: 7 },
    },
    { type: 'message_stop' },
  ];

  test('streams the text, then the tools, and groups the results in one message', async () => {
    const block = (index: number, content_block: object, ...deltas: object[]) => [
      { type: 'content_block_start', index, content_block },
      ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })),
      { type: 'content_block_stop', index },
    ];
    api.on('POST /v1/messages', () =>
      events(
        start,
        ...block(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'Let me look' }),
        ...block(
          1,
          { type: 'tool_use', id: 't', name: 'read', input: {} },
          { type: 'input_json_delta', partial_json: '{"id":' },
          { type: 'input_json_delta', partial_json: '3}' },
        ),
        ...end('tool_use'),
      ),
    );
    const deltas = await collect(provider());
    assert.deepEqual(deltas.slice(0, 2), [
      { type: 'text', text: 'Let me look' },
      { type: 'tool_call', call: { id: 't', name: 'read', args: { id: 3 } } },
    ]);
    const last = deltas.at(-1)! as Extract<ChatDelta, { type: 'end' }>;
    assert.equal(last.reason, 'tools');
    assert.equal(last.usage.outputTokens, 7);
    const { messages } = api.requests.at(-1)!.body as {
      messages: { content: { type: string }[] }[];
    };
    assert.deepEqual(
      messages.map((message) => message.content.map((item) => item.type)),
      [
        ['image', 'text'],
        ['tool_use', 'tool_use'],
        ['tool_result', 'tool_result'],
      ],
    );
    await collect(provider(), {
      ...REQUEST,
      messages: [
        { role: 'user', text: 'Hi' },
        {
          role: 'assistant',
          text: '',
          toolCalls: [],
          opaque: {
            model: 'claude',
            content: [{ type: 'thinking', thinking: '', signature: 's' }],
          },
        },
        { role: 'user', text: 'Go on' },
      ],
    });
    assert.ok(api.requests.at(-1)!.raw.includes('"signature":"s"'), 'its reasoning goes back');
  });

  test('an answer cut by its limit gives no half tool call', async () => {
    api.on('POST /v1/messages', () =>
      events(
        start,
        {
          type: 'content_block_start',
          ...{ index: 0, content_block: { type: 'tool_use', id: 't', name: 'read', input: {} } },
        } as never,
        { type: 'content_block_stop', index: 0 } as never,
        ...end('max_tokens'),
      ),
    );
    const deltas = await collect(provider());
    assert.deepEqual(
      deltas.map((delta) => (delta.type === 'end' ? delta.reason : delta.type)),
      ['length'],
    );
  });

  test('a busy provider can be tried again, a wrong request cannot', async () => {
    for (const [status, retryable] of [
      [529, true],
      [429, true],
      [400, false],
      [401, false],
    ] as const) {
      api.on('POST /v1/messages', () => ({ status, json: { type: 'error', error: {} } }));
      await assert.rejects(collect(provider()), { name: 'LlmError', retryable });
    }
  });
});

describe('the Responses API', () => {
  const provider = (): LLMProvider =>
    new OpenAICompatibleProvider(
      { ...CONFIG, kind: 'openai', apiStyle: 'responses', baseUrl: api.url },
      'gpt',
      OPTIONS,
    );

  test('an answer without its end is an error, not a short answer', async () => {
    api.on('POST /responses', () =>
      events({ type: 'response.output_text.delta', delta: 'Half a sen' } as never),
    );
    await assert.rejects(collect(provider()), { code: 'cut', retryable: true });
  });

  test('streams the text and the tools', async () => {
    const usage = { input_tokens: 5, output_tokens: 6, total_tokens: 11 };
    const call = {
      ...{ type: 'function_call', id: 'i', call_id: 'c', name: 'read', status: 'completed' },
      arguments: '{"id":4}',
    };
    api.on('POST /responses', () =>
      events(
        { type: 'response.output_text.delta', delta: 'Wait' } as never,
        { type: 'response.output_item.done', output_index: 1, item: call } as never,
        {
          type: 'response.completed',
          response: { id: 'r', status: 'completed', output: [call], usage },
        } as never,
      ),
    );
    const deltas = await collect(provider());
    assert.deepEqual(deltas.slice(0, 2), [
      { type: 'text', text: 'Wait' },
      { type: 'tool_call', call: { id: 'c', name: 'read', args: { id: 4 } } },
    ]);
    const last = deltas.at(-1)! as Extract<ChatDelta, { type: 'end' }>;
    assert.equal(last.usage.inputTokens, 5);
    assert.equal((api.requests.at(-1)!.body as { store?: boolean }).store, false);
  });
});
