/**
 * Which capabilities to *feature*, and in which order.
 *
 * The card that answers "what can you do?" used to be four hard-coded rows. That is the
 * same defect the drift test exists to prevent, one layer up: the UI claimed capabilities
 * that the workspace might not have (Gmail card with no Gmail connected) and hid ones it
 * did have (Notion connected, no row). So the selection lives here, driven by the intent
 * catalogue and the actual connection state, and the component only renders props.
 *
 * Rules:
 *  1. an intent is eligible only if every connector it needs is connected and usable;
 *  2. at most one per `category`, so the first screen is not four read operations;
 *  3. the first screen is at most `limit` rows (4) — this is onboarding, not documentation;
 *  4. if fewer than `limit` are ready (fresh install, nothing connected), fall back to
 *     local-only intents so every row on screen can actually run.
 */
import { INTENTS, type IntentDef } from './intents';

export type CapabilityCategory = 'read' | 'write' | 'generate' | 'system';

/** Which connections exist and are usable right now. */
export interface ConnectorReadiness {
  isConnected: (service: string) => boolean;
}

export interface FeaturedOptions {
  limit?: number;
  readiness: ConnectorReadiness;
}

const needsNothing = (intent: IntentDef): boolean => !intent.requires || intent.requires.length === 0;

const ready = (intent: IntentDef, readiness: ConnectorReadiness): boolean =>
  needsNothing(intent) || (intent.requires ?? []).every((service) => readiness.isConnected(service));

/**
 * The rows on the capability card. Deterministic: same catalogue + same readiness gives
 * the same list, so a screenshot and a test can agree.
 */
export function featuredCapabilities({ limit = 4, readiness }: FeaturedOptions): IntentDef[] {
  const eligible = INTENTS.filter((intent) => intent.featured && ready(intent, readiness));

  const seen = new Set<string>();
  const picked: IntentDef[] = [];
  for (const intent of eligible) {
    const category = intent.category ?? 'other';
    if (seen.has(category)) continue;
    seen.add(category);
    picked.push(intent);
    if (picked.length >= limit) break;
  }

  if (picked.length < limit) {
    // Nothing connected yet: show what works out of the box rather than four dead rows.
    for (const intent of INTENTS) {
      if (picked.length >= limit) break;
      if (picked.includes(intent)) continue;
      if (!needsNothing(intent)) continue;
      picked.push(intent);
    }
  }

  return picked.slice(0, limit);
}

/**
 * Every capability, grouped for the "see all" surface, split by whether it can run now.
 * Not rendered yet — the type is here so the expanded list and the first screen cannot
 * diverge when it ships.
 */
export interface CapabilityGroups {
  ready: IntentDef[];
  needsConnection: { intent: IntentDef; requires: string[] }[];
}

export function allCapabilities(readiness: ConnectorReadiness): CapabilityGroups {
  const groups: CapabilityGroups = { ready: [], needsConnection: [] };
  for (const intent of INTENTS) {
    const missing = (intent.requires ?? []).filter((service) => !readiness.isConnected(service));
    if (missing.length === 0) groups.ready.push(intent);
    else groups.needsConnection.push({ intent, requires: missing });
  }
  return groups;
}
