/**
 * The store's view of the model layer.
 *
 * Declared in `core/` so the domain does not import from the app shell; implemented
 * by `src/app/model-port.ts`, which is the only place that knows how a provider is
 * configured, resolved and streamed. The trust rule lives here too: a pick may only
 * name an intent id from the closed catalogue.
 */
import type { ModelPlanPick } from './types';

export interface ModelPrompt {
  prompt: string;
  allowedIntents: readonly string[];
  /** Human-readable catalogue entries used to ground the model. */
  catalogue: { id: string; title: string; summary: string }[];
  signal?: AbortSignal;
}

export interface ModelAnswerInput {
  prompt: string;
  locale?: string;
  signal?: AbortSignal;
}

export interface ModelAnswer {
  /** The model's reply, already trimmed and length-capped by the port. */
  text: string;
  providerId: string;
  latencyMs: number;
  usage?: { inputTokens: number; outputTokens: number };
}

export interface ModelPort {
  /** Stable label for the UI and the audit log. */
  label(): string;
  /** True when a real provider is configured, enabled and valid. */
  available(): boolean;
  /** Null when no provider is configured or the call fails. */
  plan(input: ModelPrompt): Promise<ModelPlanPick | null>;
  /**
   * Optional free-form answer for knowledge questions (not planning). Only real
   * providers implement this; the offline port leaves it undefined, which is what keeps
   * the "connect a model to answer questions" honesty message accurate.
   */
  answer?(input: ModelAnswerInput): Promise<ModelAnswer | null>;
}

/** The shipped default: no network, deterministic planning only. */
export const offlineModelPort: ModelPort = {
  label: () => 'Omni Planner (deterministic, on-device)',
  available: () => false,
  plan: async () => null,
};
