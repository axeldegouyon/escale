import { isObject, type JsonSchema } from '../../domain/json.ts';
import type { LlmCapabilities, LLMProvider, LlmToolCall } from '../../domain/ports/llm.ts';
import type { Logger } from '../../domain/ports/platform.ts';

const TIMEOUT_MS = 45_000;
// Room for the reasoning some models write before they answer
const MAX_TOKENS = 4_000;

const WEATHER: JsonSchema = {
  type: 'object',
  properties: { city: { type: 'string' } },
  required: ['city'],
  additionalProperties: false,
};
const ANSWER: JsonSchema = {
  type: 'object',
  properties: {
    color: { type: 'string', enum: ['red', 'blue'] },
    count: { type: 'integer' },
  },
  required: ['color', 'count'],
  additionalProperties: false,
};

/** Tests what a model can do with a few short calls that hold no real data. */
export async function testCapabilities(
  provider: LLMProvider,
  embeddings: boolean,
  logger: Logger,
): Promise<LlmCapabilities> {
  const attempt = async <T>(name: string, test: () => Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await test();
    } catch (error) {
      logger.info('llm capability test failed', {
        test: name,
        reason: (error as Error).message.slice(0, 300),
      });
      return otherwise;
    }
  };
  const result: LlmCapabilities = {
    chat: false,
    streaming: false,
    tools: false,
    parallelTools: false,
    structured: false,
    embeddings: false,
  };
  if (embeddings) {
    result.embeddings = await attempt('embeddings', () => testEmbeddings(provider), false);
    return result;
  }
  const [chat, tools, structured] = await Promise.all([
    attempt('chat', () => testChat(provider), false),
    attempt('tools', () => testTools(provider), [] as LlmToolCall[]),
    attempt('structured', () => testStructured(provider), false),
  ]);
  return {
    ...result,
    chat,
    streaming: chat,
    tools: tools.length > 0,
    parallelTools: new Set(tools.map((call) => call.args['city'])).size >= 2,
    structured,
  };
}

function context(): { principalKind: string; signal: AbortSignal } {
  return { principalKind: 'test', signal: AbortSignal.timeout(TIMEOUT_MS) };
}

async function testChat(provider: LLMProvider): Promise<boolean> {
  let text = '';
  for await (const delta of provider.chatStream({
    system: 'You answer in one word.',
    messages: [{ role: 'user', text: 'Say hello.' }],
    tools: [],
    maxTokens: MAX_TOKENS,
    context: context(),
  })) {
    if (delta.type === 'text') text += delta.text;
  }
  return text.trim() !== '';
}

async function testTools(provider: LLMProvider): Promise<LlmToolCall[]> {
  const calls: LlmToolCall[] = [];
  for await (const delta of provider.chatStream({
    system: 'You use the tools. Call a tool once per city, all in the same answer.',
    messages: [{ role: 'user', text: 'What is the weather in Paris and in Rome?' }],
    tools: [
      { name: 'get_weather', description: 'Gives the weather of one city.', inputSchema: WEATHER },
    ],
    maxTokens: MAX_TOKENS,
    context: context(),
  })) {
    if (delta.type === 'tool_call') calls.push(delta.call);
  }
  return calls.filter(
    (call) => call.name === 'get_weather' && typeof call.args['city'] === 'string',
  );
}

async function testStructured(provider: LLMProvider): Promise<boolean> {
  const { value } = await provider.structured({
    system: 'You extract the answer as JSON.',
    text: 'There are three blue balls.',
    name: 'answer',
    schema: ANSWER,
    maxTokens: MAX_TOKENS,
    context: context(),
  });
  return isObject(value) && value['color'] === 'blue' && typeof value['count'] === 'number';
}

async function testEmbeddings(provider: LLMProvider): Promise<boolean> {
  const { vectors } = await provider.embed(['hello', 'goodbye'], context());
  return vectors.length === 2 && (vectors[0]?.length ?? 0) > 0;
}
