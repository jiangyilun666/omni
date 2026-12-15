/**
 * Hydration guards for persisted workspace data.
 *
 * A workspace can come back from localStorage partially damaged (an interrupted write,
 * a hand-edited file, an older schema). Instead of trusting the parsed object — which
 * used to crash later on a missing array — we sanitize it against the shape of a fresh
 * state: readable collections are kept, missing/invalid ones fall back to defaults, and
 * the caller is told whether anything had to be repaired.
 */
import { verifyAuditChain, type ChainVerdict } from '../security/audit';
import type { AppState } from './store';

export type RecoveryMode = 'none' | 'recovered' | 'repaired';

const ARRAY_KEYS = [
  'sessions',
  'messages',
  'tasks',
  'approvals',
  'agents',
  'flows',
  'skills',
  'memories',
  'credentials',
  'models',
  'networkExits',
  'backups',
  'diagnostics',
  'approvalRules',
  'snapshots',
  'audit',
  'notifications',
  'shortcuts',
] as const;

const OBJECT_KEYS = ['settings', 'ui', 'runtime', 'window'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function sanitizeHydratedState(candidate: Partial<AppState>, base: AppState): { state: AppState; repaired: boolean } {
  let repaired = false;
  const record = candidate as unknown as Record<string, unknown>;
  const baseRecord = base as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { ...baseRecord };

  for (const key of ARRAY_KEYS) {
    if (Array.isArray(record[key])) {
      out[key] = record[key];
    } else {
      out[key] = baseRecord[key];
      // `shortcuts` is a newer, optional collection: a state saved before it existed
      // (undefined) is a compatible load, not a repair.
      if (key !== 'shortcuts' || record[key] !== undefined) repaired = true;
    }
  }

  if (isPlainObject(record.plans)) out.plans = record.plans;
  else {
    out.plans = base.plans;
    repaired = true;
  }

  for (const key of OBJECT_KEYS) {
    if (isPlainObject(record[key])) {
      out[key] = { ...(baseRecord[key] as object), ...(record[key] as object) };
    } else {
      out[key] = baseRecord[key];
      repaired = true;
    }
  }

  // Nested shapes that later code indexes directly.
  const ui = { ...(out.ui as AppState['ui']) };
  if (!isPlainObject(ui.params)) {
    ui.params = {};
    repaired = true;
  }
  if (typeof ui.route !== 'string' || !ui.route) {
    ui.route = 'chat';
    repaired = true;
  }
  out.ui = ui;

  const runtime = { ...(out.runtime as AppState['runtime']) };
  if (!Array.isArray(runtime.jobs)) {
    runtime.jobs = [];
    repaired = true;
  }
  if (runtime.pending !== undefined && !Array.isArray(runtime.pending)) {
    runtime.pending = [];
    repaired = true;
  }
  if (typeof runtime.storageWarning !== 'boolean') runtime.storageWarning = false;
  out.runtime = runtime;

  if (!isPlainObject(out.user) || typeof (out.user as { displayName?: unknown }).displayName !== 'string') {
    out.user = base.user;
    repaired = true;
  }
  if (typeof out.eStop !== 'boolean') {
    out.eStop = false;
    repaired = true;
  }
  if (!isPlainObject(out.settings)) {
    out.settings = base.settings;
    repaired = true;
  }

  out.schemaVersion = base.schemaVersion;
  return { state: out as unknown as AppState, repaired };
}

/** Verify the audit chain without letting a malformed entry crash boot. */
export function safeAuditVerdict(events: unknown): ChainVerdict {
  if (!Array.isArray(events)) return { ok: false, checked: 0 };
  try {
    return verifyAuditChain(events);
  } catch {
    return { ok: false, checked: events.length };
  }
}
