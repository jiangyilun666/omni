/**
 * Model provider seam.
 *
 * The planner must not care whether the next token comes from a bundled 0.5B
 * model, a local llama.cpp server, or an OpenAI-compatible endpoint. What it *does*
 * care about is that a model can never invent an action: a provider may only choose
 * from the intent catalogue, and anything it returns that is not in the catalogue is
 * discarded in favour of the deterministic fallback. That keeps the trust model
 * intact while making the prose genuinely model-generated.
 */

export type ProviderKind = 'deterministic' | 'openai-compatible' | 'ollama';

export interface ModelDescriptor {
  /** Stable id used in Settings and in the audit log. */
  id: string;
  label: string;
  kind: ProviderKind;
  /** True when inference never leaves the machine. */
  local: boolean;
  contextTokens: number;
  /** USD per 1M tokens, only used for the ledger; 0 for local models. */
  costPerMTokIn: number;
  costPerMTokOut: number;
  /** Capability tier drives the honesty banner when a task is too complex. */
  tier: 'tiny' | 'standard' | 'large';
}

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ModelRequest {
  messages: ChatTurn[];
  maxTokens?: number;
  temperature?: number;
  /** Abort support is mandatory: the UI exposes "stop generating". */
  signal?: AbortSignal;
  /** Restrict the model to this closed set of intent ids (see intents.ts). */
  allowedIntents?: string[];
}

export type ModelChunk =
  | { type: 'text'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'done'; finishReason: 'stop' | 'length' | 'aborted' | 'error' };

export interface ModelHealth {
  ok: boolean;
  latencyMs: number;
  /** Machine-readable reason when ok is false (NET_*, MODEL_*). */
  errorCode?: string;
  detail?: string;
}

export interface ModelProvider {
  descriptor: ModelDescriptor;
  /** Server-sent-events or NDJSON stream; must throw only on transport failure. */
  stream(request: ModelRequest): AsyncIterable<ModelChunk>;
  /** Cheap liveness probe used by Settings and before a long task. */
  healthCheck(): Promise<ModelHealth>;
}

/**
 * The plan a model is allowed to influence: an intent id from the closed catalogue
 * plus optional prose. Everything else (steps, risk, approval) is derived by the
 * planner from the catalogue, never from the model.
 */
export interface ModelPlanPick {
  intentId: string;
  rationale: string;
  /** Free-form prose for the chat answer; trimmed and length-capped. */
  prose?: string;
  usage?: { inputTokens: number; outputTokens: number };
  latencyMs: number;
  providerId: string;
  /** Set when the model answered with something outside the catalogue. */
  rejectedReason?: 'unknown-intent' | 'invalid-json' | 'empty';
  /**
   * Clarifying questions from the model planner (RFC-005). When present and the intent is
   * valid, the task goes to `awaitingInput` and these are shown to the user before any
   * plan, permission check or approval runs.
   */
  questions?: string[];
}

export const MAX_QUESTIONS = 3;
export const MAX_QUESTION_CHARS = 200;

export const MAX_PROSE_CHARS = 1200;

/** Extract the first JSON object from a model reply (fenced blocks included). */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const text = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Validate a provider's answer against the closed catalogue. Pure, so the rules
 * are unit-testable without any network or model.
 */
export function validatePlanPick(
  raw: string,
  allowedIntents: readonly string[],
  providerId: string,
  latencyMs: number,
): ModelPlanPick {
  const parsed = extractJsonObject(raw);
  if (!parsed) {
    return { intentId: 'generic', rationale: 'fallback:invalid-json', latencyMs, providerId, rejectedReason: 'invalid-json' };
  }
  const intentId = typeof parsed.intentId === 'string' ? parsed.intentId : typeof parsed.intent === 'string' ? parsed.intent : '';
  const rationale = typeof parsed.rationale === 'string' ? parsed.rationale.slice(0, 240) : '';
  const proseRaw = typeof parsed.prose === 'string' ? parsed.prose : undefined;
  const prose = proseRaw ? proseRaw.slice(0, MAX_PROSE_CHARS) : undefined;
  const questions = Array.isArray(parsed.questions)
    ? parsed.questions
        .filter((question): question is string => typeof question === 'string')
        .map((question) => question.trim().slice(0, MAX_QUESTION_CHARS))
        .filter((question) => question.length > 0)
        .slice(0, MAX_QUESTIONS)
    : [];
  const withQuestions = questions.length > 0 ? { questions } : {};
  if (!intentId) {
    return { intentId: 'generic', rationale: rationale || 'fallback:empty', latencyMs, providerId, prose, ...withQuestions, rejectedReason: 'empty' };
  }
  if (!allowedIntents.includes(intentId)) {
    // A model that invents an action gets no action; the catalogue wins. Its questions are
    // dropped with the rejected pick: nothing from an invalid answer reaches the user.
    return { intentId: 'generic', rationale: `fallback:unknown-intent:${intentId.slice(0, 40)}`, latencyMs, providerId, prose, rejectedReason: 'unknown-intent' };
  }
  return { intentId, rationale: rationale || 'model', latencyMs, providerId, prose, ...withQuestions };
}

/** Registry: id → factory. Providers are created lazily from settings. */
export interface ModelProviderConfig {
  descriptor: ModelDescriptor;
  baseUrl: string;
  /** Vault reference, never plaintext. */
  apiKeyRef?: string;
  model: string;
}

export interface ModelProviderFactory {
  kind: ProviderKind;
  create(config: ModelProviderConfig, transport: import('../net/transport').HttpTransport): ModelProvider;
}
