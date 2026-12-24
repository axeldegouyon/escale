import type { LlmProviderFactory } from '../../domain/ports/llm.ts';
import { AnthropicCompatibleProvider } from './anthropic-provider.ts';
import type { LlmClientOptions } from './llm-errors.ts';
import { OpenAICompatibleProvider } from './openai-provider.ts';

/** Gives the factory that builds the adapter speaking the protocol of a provider. */
export function llmProviderFactory(options: LlmClientOptions): LlmProviderFactory {
  return (config, model) => {
    switch (config.kind) {
      case 'openai':
        return new OpenAICompatibleProvider(config, model, options);
      case 'anthropic':
        return new AnthropicCompatibleProvider(config, model, options);
    }
  };
}
