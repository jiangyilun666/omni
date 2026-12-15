/**
 * Model port — the store's only view of the model layer.
 *
 * Why a port instead of importing the adapters directly: the store is the domain's
 * single writer and must stay free of transport/protocol concerns (and of React).
 * The port is one small interface the store calls before planning; everything about
 * "how a provider is configured, resolved and streamed" lives behind it.
 *
 * The trust rule is unchanged by this seam: a plan pick may only choose an intent id
 * from the closed catalogue. `validatePlanPick()` enforces that, and a rejected pick
 * silently falls back to the deterministic planner.
 */
import {
  createModelProvider,
  isProviderConfigured,
  loadStoredProvider,
  toProviderConfig,
  MODEL_PROVIDER_SECRET_REF,
  lookupFrom,
  type SecretStore,
} from '../core/model';
import type { ModelPlanPick, ModelProvider } from '../core/model/types';
import { validatePlanPick } from '../core/model/types';
export { offlineModelPort } from '../core/model/port';
export type { ModelAnswer, ModelAnswerInput, ModelPort, ModelPrompt } from '../core/model/port';
import type { ModelPort, ModelPrompt, ModelAnswerInput } from '../core/model/port';
import type { HttpTransport } from '../core/net/transport';

export interface ModelPortOptions {
  storage: Storage | null;
  transport: HttpTransport;
  secrets: SecretStore;
  now?: () => number;
}

const SYSTEM_PROMPT = (catalogue: ModelPrompt['catalogue']) =>
  [
    'You are the planning step of Omni, a desktop automation product.',
    'Choose exactly ONE intent from the catalogue below for the user request.',
    'Only use an intent id that appears in the catalogue. Never invent one.',
    'Answer with a single JSON object and nothing else:',
    '{"intentId": "<id from catalogue>", "rationale": "<one short sentence>", "prose": "<at most 3 sentences to the user>", "questions": ["<optional clarifying question>"]}',
    'If nothing fits, use "generic".',
    'If the request is too vague to plan safely, include up to 3 short "questions" for the user (in the user\'s language) and use "generic" as the intent; a question never executes anything.',
    '',
    'Catalogue:',
    ...catalogue.map((entry) => `- ${entry.id}: ${entry.title} — ${entry.summary}`),
  ].join('\n');

const ANSWER_PROMPT = (locale: string) =>
  [
    'You are Omni, a desktop assistant running on the user\'s own machine.',
    'Answer the user\'s question directly and concisely (at most four short paragraphs; no markdown tables).',
    'If you are unsure, or the question needs live data you do not have, say so plainly instead of guessing.',
    `Reply in ${locale === 'zh' ? 'Simplified Chinese' : 'English'}.`,
  ].join('\n');

/** Never let a runaway answer flood the chat transcript. */
const MAX_ANSWER_CHARS = 4000;

/**
 * The real port. Resolution is lazy and cached: a provider is created on first use
 * and rebuilt when the stored configuration changes.
 */
export function createModelPort(options: ModelPortOptions): ModelPort {
  let cached: { configKey: string; provider: ModelProvider | null } | null = null;

  const resolve = (): ModelProvider | null => {
    const stored = loadStoredProvider(options.storage);
    const configKey = `${stored.kind}|${stored.baseUrl}|${stored.model}|${stored.enabled}|${stored.apiKeyRef ?? ''}`;
    if (cached && cached.configKey === configKey) return cached.provider;
    let provider: ModelProvider | null = null;
    if (isProviderConfigured(stored)) {
      try {
        provider = createModelProvider(toProviderConfig(stored), {
          transport: options.transport,
          readSecret: lookupFrom(options.secrets),
          now: options.now,
        });
      } catch {
        // A broken configuration degrades to the deterministic planner instead of
        // breaking the chat surface.
        provider = null;
      }
    }
    cached = { configKey, provider };
    return provider;
  };

  return {
    label: () => {
      const provider = resolve();
      return provider ? provider.descriptor.label : 'Omni Planner (deterministic, on-device)';
    },
    available: () => resolve() !== null,
    plan: async (input) => {
      const provider = resolve();
      if (!provider) return null;
      const started = options.now?.() ?? Date.now();
      let text = '';
      let inputTokens = 0;
      let outputTokens = 0;
      try {
        for await (const chunk of provider.stream({
          messages: [
            { role: 'system', content: SYSTEM_PROMPT(input.catalogue) },
            { role: 'user', content: input.prompt },
          ],
          maxTokens: 300,
          temperature: 0,
          ...(input.signal ? { signal: input.signal } : {}),
        })) {
          if (chunk.type === 'text') text += chunk.text;
          else if (chunk.type === 'usage') {
            inputTokens = chunk.inputTokens;
            outputTokens = chunk.outputTokens;
          }
        }
      } catch {
        // Transport/model failure: the caller falls back to the deterministic planner
        // and the audit log records the provider that failed to answer.
        return null;
      }
      const latencyMs = (options.now?.() ?? Date.now()) - started;
      const pick = validatePlanPick(text, input.allowedIntents, provider.descriptor.id, latencyMs);
      if (inputTokens || outputTokens) pick.usage = { inputTokens, outputTokens };
      return pick;
    },
    answer: async (input: ModelAnswerInput) => {
      const provider = resolve();
      if (!provider) return null;
      const started = options.now?.() ?? Date.now();
      let text = '';
      let inputTokens = 0;
      let outputTokens = 0;
      try {
        for await (const chunk of provider.stream({
          messages: [
            { role: 'system', content: ANSWER_PROMPT(input.locale ?? 'en') },
            { role: 'user', content: input.prompt },
          ],
          maxTokens: 700,
          temperature: 0.3,
          ...(input.signal ? { signal: input.signal } : {}),
        })) {
          if (chunk.type === 'text') text += chunk.text;
          else if (chunk.type === 'usage') {
            inputTokens = chunk.inputTokens;
            outputTokens = chunk.outputTokens;
          }
        }
      } catch {
        // Transport/model failure: the store falls back to the honest "needs a model"
        // reply and the audit log records the failed provider. No invented answer.
        return null;
      }
      const cleaned = text.trim().slice(0, MAX_ANSWER_CHARS);
      if (!cleaned) return null;
      return {
        text: cleaned,
        providerId: provider.descriptor.id,
        latencyMs: (options.now?.() ?? Date.now()) - started,
        ...(inputTokens || outputTokens ? { usage: { inputTokens, outputTokens } } : {}),
      };
    },
  };
}

export { MODEL_PROVIDER_SECRET_REF };
