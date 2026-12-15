/**
 * One-click presets for model providers.
 *
 * Any OpenAI-compatible endpoint already works through the adapter (base URL + model +
 * key). These presets remove the "what do I type here" step for the providers users in
 * China most often have accounts with, plus a local Ollama. Selecting a preset only fills
 * the form — nothing is enabled or sent until the user saves it, which keeps the egress
 * consent step intact.
 *
 * Base URLs are given without `/v1`: the adapter appends `/v1/chat/completions` (and
 * `/v1/models`) itself, and all listed endpoints accept that path.
 */
export interface ModelPreset {
  id: string;
  kind: 'openai-compatible' | 'ollama';
  baseUrl: string;
  model: string;
}

export const MODEL_PRESETS: ModelPreset[] = [
  { id: 'deepseek', kind: 'openai-compatible', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  { id: 'moonshot', kind: 'openai-compatible', baseUrl: 'https://api.moonshot.cn', model: 'moonshot-v1-8k' },
  { id: 'qwen', kind: 'openai-compatible', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode', model: 'qwen-plus' },
  { id: 'siliconflow', kind: 'openai-compatible', baseUrl: 'https://api.siliconflow.cn', model: 'deepseek-ai/DeepSeek-V3' },
  { id: 'openai', kind: 'openai-compatible', baseUrl: 'https://api.openai.com', model: 'gpt-4o-mini' },
  { id: 'ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b' },
];

export function modelPreset(id: string): ModelPreset | undefined {
  return MODEL_PRESETS.find((preset) => preset.id === id);
}
