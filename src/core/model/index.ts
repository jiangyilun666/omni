/**
 * Model layer entry point.
 *
 * `createModelProvider` is the single place the shell needs: give it the stored
 * settings (via `toProviderConfig`) and the injected transport, and it returns a
 * `ModelProvider` from `./types`. Nothing else in the app imports an adapter
 * directly, which keeps the closed-catalogue rule and the transport rule in one
 * place.
 */
import type { HttpTransport } from '../net/transport';
import type { ModelProvider, ModelProviderConfig } from './types';
import type { SecretLookup } from './secrets';
import { OpenAICompatibleProvider } from './openai-compatible';
import { OllamaProvider } from './ollama';

export interface ModelProviderDeps {
  transport: HttpTransport;
  readSecret?: SecretLookup;
  streamTimeoutMs?: number;
  healthTimeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
}

/**
 * `deterministic` has no network provider: it lives in `engine/intents.ts`
 * (`deterministicProvider`) and is the planner's fallback, so asking for one
 * here is a programming error, not a configuration.
 */
export function createModelProvider(config: ModelProviderConfig, deps: ModelProviderDeps): ModelProvider {
  switch (config.descriptor.kind) {
    case 'openai-compatible':
      return new OpenAICompatibleProvider(config, deps);
    case 'ollama':
      return new OllamaProvider(config, deps);
    case 'deterministic':
      throw new Error('MODEL_PROVIDER_DETERMINISTIC');
  }
}

export * from './types';
export * from './errors';
export * from './sse';
export * from './ndjson';
export * from './http';
export * from './secrets';
export * from './settings';
export * from './openai-compatible';
export * from './ollama';
