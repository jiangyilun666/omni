/**
 * Provider presets: every preset must pass the same validation as a hand-typed provider,
 * and the Chinese providers users asked for (DeepSeek first) must be present.
 */
import { describe, expect, it } from 'vitest';
import { MODEL_PRESETS } from '../src/core/model/presets';
import { DEFAULT_STORED_PROVIDER, validateProviderDraft } from '../src/core/model/settings';

describe('model provider presets', () => {
  it('includes DeepSeek and other mainland-China OpenAI-compatible providers', () => {
    const ids = MODEL_PRESETS.map((preset) => preset.id);
    expect(ids).toEqual(expect.arrayContaining(['deepseek', 'moonshot', 'qwen', 'siliconflow', 'ollama']));
    const deepseek = MODEL_PRESETS.find((preset) => preset.id === 'deepseek');
    expect(deepseek?.baseUrl).toBe('https://api.deepseek.com');
    expect(deepseek?.model).toBe('deepseek-chat');
  });

  it('every preset validates as a real provider draft', () => {
    for (const preset of MODEL_PRESETS) {
      const draft = { ...DEFAULT_STORED_PROVIDER, kind: preset.kind, baseUrl: preset.baseUrl, model: preset.model };
      // base-url / model must be valid; key-missing is expected because no key is filled yet.
      const result = validateProviderDraft(draft);
      expect(result.errors.filter((error) => error !== 'key-missing'), preset.id).toEqual([]);
    }
  });

  it('only uses https for remote endpoints (loopback http allowed only for ollama)', () => {
    for (const preset of MODEL_PRESETS) {
      const isLoopback = /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(preset.baseUrl);
      expect(preset.baseUrl.startsWith('https://') || (isLoopback && preset.kind === 'ollama'), preset.id).toBe(true);
    }
  });
});
