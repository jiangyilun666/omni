/**
 * The configured model provider, as persisted by Settings.
 *
 * Until the shell grows a `settings.modelProvider` field (store-owned, so not
 * touched here), the record lives in one localStorage key. The shape is exactly
 * what `ModelProviderConfig` needs, so wiring the store later is
 * `loadStoredProvider(...)` → `toProviderConfig(...)` → `createModelProvider(...)`
 * and nothing else.
 *
 * Two invariants the UI depends on:
 *  - the plaintext API key is never part of this record — only `apiKeyRef`, a
 *    vault reference (§6.10 / D6);
 *  - `enabled` is set by an explicit user action, so the offline default stays
 *    the default: with `enabled: false` the app makes no model requests at all.
 */
import type { ModelDescriptor, ModelProviderConfig, ProviderKind } from './types';
import { hostOfUrl, isLoopbackUrl, isPlainHttp, normalizeBaseUrl } from './http';

export interface StoredModelProvider {
  kind: ProviderKind;
  /** Base URL without `/v1` or `/api`; the adapters append their own path. */
  baseUrl: string;
  model: string;
  /** Vault reference for the key. Never the key itself. */
  apiKeyRef?: string;
  /** Explicit opt-in. Nothing is requested while this is false. */
  enabled: boolean;
}

export const MODEL_PROVIDER_STORAGE_KEY = 'omni.model.provider.v1';

export const DEFAULT_BASE_URLS: Record<ProviderKind, string> = {
  deterministic: '',
  'openai-compatible': 'https://api.openai.com',
  ollama: 'http://127.0.0.1:11434',
};

export const DEFAULT_STORED_PROVIDER: StoredModelProvider = {
  kind: 'deterministic',
  baseUrl: '',
  model: '',
  enabled: false,
};

const KINDS: readonly ProviderKind[] = ['deterministic', 'openai-compatible', 'ollama'];

export type ProviderIssue = 'base-url-invalid' | 'base-url-insecure' | 'model-missing' | 'key-missing';

export interface ProviderValidation {
  ok: boolean;
  /** Blocking problems: the provider cannot be enabled. */
  errors: ProviderIssue[];
  /** Worth saying out loud, but the user may proceed. */
  warnings: ProviderIssue[];
}

/** Defensive parse: a corrupted or hand-edited record degrades to the default. */
export function normalizeStoredProvider(value: unknown): StoredModelProvider {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_STORED_PROVIDER };
  const record = value as Record<string, unknown>;
  const kind = KINDS.includes(record.kind as ProviderKind) ? (record.kind as ProviderKind) : 'deterministic';
  const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : '';
  const model = typeof record.model === 'string' ? record.model.trim() : '';
  const apiKeyRef = typeof record.apiKeyRef === 'string' && record.apiKeyRef.startsWith('vault:') ? record.apiKeyRef : undefined;
  return { kind, baseUrl, model, enabled: record.enabled === true && kind !== 'deterministic', ...(apiKeyRef ? { apiKeyRef } : {}) };
}

export interface ReadableStorage {
  getItem(key: string): string | null;
}

export interface WritableStorage {
  setItem(key: string, value: string): void;
}

/** Storage may be absent (SSR/tests) or blocked; both mean "use the default". */
export function loadStoredProvider(storage: ReadableStorage | null): StoredModelProvider {
  if (!storage) return { ...DEFAULT_STORED_PROVIDER };
  try {
    const raw = storage.getItem(MODEL_PROVIDER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STORED_PROVIDER };
    return normalizeStoredProvider(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_STORED_PROVIDER };
  }
}

/** Returns false when the write failed (quota/blocked), so the UI can say so. */
export function saveStoredProvider(storage: WritableStorage | null, value: StoredModelProvider): boolean {
  if (!storage) return false;
  try {
    storage.setItem(MODEL_PROVIDER_STORAGE_KEY, JSON.stringify(normalizeStoredProvider(value)));
    return true;
  } catch {
    return false;
  }
}

export function validateProviderDraft(value: StoredModelProvider): ProviderValidation {
  if (value.kind === 'deterministic') return { ok: true, errors: [], warnings: [] };
  const errors: ProviderIssue[] = [];
  const warnings: ProviderIssue[] = [];

  const baseUrl = (value.baseUrl ?? '').trim();
  let parsed: URL | null = null;
  try {
    parsed = new URL(baseUrl);
  } catch {
    parsed = null;
  }
  if (!parsed || !parsed.hostname || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    errors.push('base-url-invalid');
  } else if (parsed.username || parsed.password) {
    // Credentials in a URL end up in logs, redirects and audit entries.
    errors.push('base-url-invalid');
  } else if (isPlainHttp(baseUrl) && !isLoopbackUrl(baseUrl)) {
    warnings.push('base-url-insecure');
  }

  if (!value.model || value.model.trim().length === 0) errors.push('model-missing');
  if (value.kind === 'openai-compatible' && baseUrl && !isLoopbackUrl(baseUrl) && !value.apiKeyRef) {
    warnings.push('key-missing');
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Descriptor for the configured provider.
 *
 * `local` is derived from the endpoint instead of taken from the user, and the
 * cost fields are 0 rather than a made-up price: a generic endpoint reports no
 * pricing, so the ledger can record tokens but must not invent money. The UI
 * says "cost not tracked" for exactly this reason.
 */
export function providerDescriptor(value: StoredModelProvider): ModelDescriptor {
  const kind = value.kind;
  if (kind === 'deterministic') {
    return {
      id: 'omni-planner-v1',
      label: 'Omni Planner (deterministic, on-device)',
      kind: 'deterministic',
      local: true,
      contextTokens: 0,
      costPerMTokIn: 0,
      costPerMTokOut: 0,
      tier: 'standard',
    };
  }
  const host = hostOfUrl(value.baseUrl) ?? 'custom';
  const model = value.model.trim();
  return {
    id: `${kind}:${host}`.slice(0, 120),
    label: model ? `${host} · ${model}` : host,
    kind,
    local: isLoopbackUrl(value.baseUrl),
    // The endpoint does not report its window; 0 means "unknown", not "zero".
    contextTokens: 0,
    costPerMTokIn: 0,
    costPerMTokOut: 0,
    tier: 'standard',
  };
}

export function toProviderConfig(value: StoredModelProvider): ModelProviderConfig {
  const config: ModelProviderConfig = {
    descriptor: providerDescriptor(value),
    baseUrl: normalizeBaseUrl(value.baseUrl),
    model: value.model.trim(),
  };
  if (value.apiKeyRef) config.apiKeyRef = value.apiKeyRef;
  return config;
}

/** A provider the app is allowed to use: chosen, enabled, and valid. */
export function isProviderConfigured(value: StoredModelProvider): boolean {
  if (value.kind === 'deterministic' || !value.enabled) return false;
  return validateProviderDraft(value).ok;
}
