/**
 * Model settings + vault contract.
 *
 * These are the assertions that keep the "configured provider" from quietly
 * becoming an always-on network client: the stored record never contains a key,
 * a disabled provider is never considered configured, `local` follows the
 * endpoint instead of the user's hopes, and the secret stores round-trip through
 * the vault primitives without ever persisting plaintext.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STORED_PROVIDER,
  DesktopKeychainSecretStore,
  MemorySecretStore,
  MODEL_PROVIDER_STORAGE_KEY,
  isProviderConfigured,
  loadStoredProvider,
  lookupFrom,
  normalizeStoredProvider,
  parseRetryAfterMs,
  providerDescriptor,
  saveStoredProvider,
  scrubSecret,
  toProviderConfig,
  validateProviderDraft,
  type StoredModelProvider,
} from '../src/core/model';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

const remote: StoredModelProvider = {
  kind: 'openai-compatible',
  baseUrl: 'https://api.openai.com',
  model: 'gpt-4o-mini',
  apiKeyRef: 'vault:model-provider',
  enabled: true,
};

describe('stored provider record', () => {
  it('starts deterministic and disabled', () => {
    expect(DEFAULT_STORED_PROVIDER.kind).toBe('deterministic');
    expect(DEFAULT_STORED_PROVIDER.enabled).toBe(false);
    expect(isProviderConfigured(DEFAULT_STORED_PROVIDER)).toBe(false);
  });

  it('falls back to the default on corrupt input', () => {
    expect(normalizeStoredProvider(null)).toEqual(DEFAULT_STORED_PROVIDER);
    expect(normalizeStoredProvider('nonsense')).toEqual(DEFAULT_STORED_PROVIDER);
    expect(normalizeStoredProvider({ kind: 'telepathy', model: 3 })).toEqual(DEFAULT_STORED_PROVIDER);
  });

  it('never enables a deterministic record, even if the file says so', () => {
    const restored = normalizeStoredProvider({ kind: 'deterministic', enabled: true });
    expect(restored.enabled).toBe(false);
  });

  it('ignores an apiKeyRef that is not a vault reference (no plaintext key on disk)', () => {
    const restored = normalizeStoredProvider({ ...remote, apiKeyRef: 'sk-plain-text' });
    expect(restored.apiKeyRef).toBeUndefined();
    expect(JSON.stringify(restored)).not.toContain('sk-plain-text');
  });

  it('round-trips through storage and degrades on read failure', () => {
    const storage = memoryStorage();
    expect(saveStoredProvider(storage, remote)).toBe(true);
    expect(storage.map.get(MODEL_PROVIDER_STORAGE_KEY)).toContain('api.openai.com');
    expect(loadStoredProvider(storage)).toEqual(remote);

    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadStoredProvider(broken)).toEqual(DEFAULT_STORED_PROVIDER);
    expect(saveStoredProvider(broken, remote)).toBe(false);
    expect(loadStoredProvider(null)).toEqual(DEFAULT_STORED_PROVIDER);
  });
});

describe('validation', () => {
  it('accepts a complete provider', () => {
    expect(validateProviderDraft(remote)).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('accepts the deterministic planner with no fields at all', () => {
    expect(validateProviderDraft(DEFAULT_STORED_PROVIDER)).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('rejects a base URL that is not http(s), and one carrying credentials', () => {
    expect(validateProviderDraft({ ...remote, baseUrl: 'not a url' }).errors).toContain('base-url-invalid');
    expect(validateProviderDraft({ ...remote, baseUrl: 'ftp://example.com' }).errors).toContain('base-url-invalid');
    expect(validateProviderDraft({ ...remote, baseUrl: 'https://user:pw@example.com' }).errors).toContain('base-url-invalid');
  });

  it('requires a model name', () => {
    expect(validateProviderDraft({ ...remote, model: '  ' }).errors).toContain('model-missing');
  });

  it('warns about plain http to a remote host, but does not block a LAN endpoint', () => {
    const lan = validateProviderDraft({ ...remote, baseUrl: 'http://192.168.1.10:11434', model: 'llama3' });
    expect(lan.ok).toBe(true);
    expect(lan.warnings).toContain('base-url-insecure');
    expect(validateProviderDraft({ ...remote, baseUrl: 'http://127.0.0.1:11434', model: 'llama3' }).warnings).toEqual([]);
  });

  it('warns when a remote endpoint has no key at all', () => {
    expect(validateProviderDraft({ ...remote, apiKeyRef: undefined }).warnings).toContain('key-missing');
    expect(validateProviderDraft(remote).warnings).toEqual([]);
    // A loopback endpoint legitimately needs no key.
    expect(validateProviderDraft({ ...remote, baseUrl: 'http://127.0.0.1:8080', model: 'local' }).warnings).toEqual([]);
  });
});

describe('descriptors tell the truth about egress', () => {
  it('marks a loopback endpoint local and a hosted one not local', () => {
    expect(providerDescriptor({ ...remote, baseUrl: 'http://127.0.0.1:8000' }).local).toBe(true);
    expect(providerDescriptor(remote).local).toBe(false);
    expect(providerDescriptor({ kind: 'ollama', baseUrl: 'http://10.0.0.7:11434', model: 'llama3', enabled: true }).local).toBe(false);
    expect(providerDescriptor(DEFAULT_STORED_PROVIDER).local).toBe(true);
  });

  it('does not invent pricing or a context window', () => {
    const descriptor = providerDescriptor(remote);
    expect(descriptor.costPerMTokIn).toBe(0);
    expect(descriptor.costPerMTokOut).toBe(0);
    expect(descriptor.contextTokens).toBe(0);
    expect(descriptor.kind).toBe('openai-compatible');
  });

  it('builds a provider config with a normalised base URL and no plaintext key', () => {
    const config = toProviderConfig({ ...remote, baseUrl: 'https://api.openai.com///', apiKeyRef: 'vault:model-provider' });
    expect(config.baseUrl).toBe('https://api.openai.com');
    expect(config.model).toBe('gpt-4o-mini');
    expect(config.apiKeyRef).toBe('vault:model-provider');
    expect(JSON.stringify(config)).not.toContain('Bearer');
    expect(toProviderConfig({ ...remote, baseUrl: 'https://api.openai.com', apiKeyRef: undefined }).apiKeyRef).toBeUndefined();
  });

  it('requires the provider to be enabled and valid before it counts as configured', () => {
    expect(isProviderConfigured(remote)).toBe(true);
    expect(isProviderConfigured({ ...remote, enabled: false })).toBe(false);
    expect(isProviderConfigured({ ...remote, baseUrl: 'nope' })).toBe(false);
    expect(isProviderConfigured({ ...remote, model: '' })).toBe(false);
  });
});

describe('error helpers', () => {
  it('parses Retry-After in seconds and as an HTTP date', () => {
    expect(parseRetryAfterMs({ 'retry-after': '2' })).toBe(2_000);
    expect(parseRetryAfterMs({ 'retry-after': '0.5' })).toBe(500);
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfterMs({ 'retry-after': 'Thu, 01 Jan 2026 00:00:30 GMT' }, now)).toBe(30_000);
    expect(parseRetryAfterMs({ 'retry-after': 'soon' })).toBeUndefined();
    expect(parseRetryAfterMs(undefined)).toBeUndefined();
  });

  it('scrubs the resolved key, the Bearer shape and the sk- shape', () => {
    expect(scrubSecret('token sk-real-secret-123 used', 'sk-real-secret-123')).toBe('token [redacted] used');
    expect(scrubSecret('Authorization: Bearer abc.def-123')).toBe('Authorization: Bearer [redacted]');
    expect(scrubSecret('inline sk-abcdef123456 here')).toBe('inline [redacted] here');
  });
});

describe('secret stores (vault contract)', () => {
  it('round-trips through the WebCrypto device key and forgets on demand', async () => {
    const store = new MemorySecretStore();
    const ref = 'vault:model-provider';
    expect(await store.held(ref)).toBe(false);
    expect(await store.get(ref)).toBeNull();

    await store.put(ref, 'sk-test-value-123');
    expect(await store.held(ref)).toBe(true);
    expect(await store.get(ref)).toBe('sk-test-value-123');
    expect(lookupFrom(store)).toBeTypeOf('function');
    expect(await lookupFrom(store)(ref)).toBe('sk-test-value-123');

    await store.forget(ref);
    expect(await store.held(ref)).toBe(false);
    expect(await store.get(ref)).toBeNull();
  });

  it('delegates to the OS keychain bridge when the desktop shell provides one', async () => {
    let sealed: string | null = null;
    const store = new DesktopKeychainSecretStore(async (operation, payload) => {
      if (operation === 'seal') {
        sealed = payload ?? '';
        return { ok: true };
      }
      return sealed ? { ok: true, value: sealed } : { ok: false, code: 'EMPTY' };
    });
    const ref = 'vault:model-provider';
    expect(await store.held(ref)).toBe(false);
    await store.put(ref, 'sk-desktop-123');
    expect(await store.get(ref)).toBe('sk-desktop-123');
    await store.forget(ref);
    expect(await store.get(ref)).toBeNull();
  });

  it('surfaces a keychain that refuses to seal instead of pretending', async () => {
    const store = new DesktopKeychainSecretStore(async () => ({ ok: false, code: 'KEYCHAIN_UNAVAILABLE' }));
    await expect(store.put('vault:model-provider', 'sk-x')).rejects.toThrow('KEYCHAIN_UNAVAILABLE');
  });
});
