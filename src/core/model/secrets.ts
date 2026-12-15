/**
 * Secret resolution for model providers.
 *
 * The contract from the vault (§6.10 / D6) is that the UI and the store only
 * ever hold a `tokenRef`; plaintext appears transiently while a call is made and
 * is never logged, never rendered and never returned by a provider. Providers
 * therefore take a `SecretLookup` function (the same shape as
 * `ConnectorContext.readSecret`) and call it immediately before the request.
 *
 * Two stores implement it:
 *  - `MemorySecretStore` seals with a WebCrypto device key (`sealSecret` from
 *    `security/vault`, the same primitive the vault uses) and keeps the sealed
 *    blob in memory for the session. It is what the browser preview can offer,
 *    and it is honest: a reload loses the key.
 *  - `DesktopKeychainSecretStore` delegates to the Electron preload's
 *    `omni:keychain` bridge, which seals with `safeStorage` (OS keychain). This
 *    is the shipping path; the renderer still only persists the `tokenRef`.
 */
import { openSecret, sealSecret, type SealedSecret } from '../security/vault';

export type SecretLookup = (ref: string) => Promise<string | null>;

export interface SecretStore {
  /** Seal and keep; afterwards only `ref` is persisted by the caller. */
  put(ref: string, plaintext: string): Promise<void>;
  /** Resolve for the duration of one request. */
  get(ref: string): Promise<string | null>;
  /** Whether anything is still held for this ref (drives the UI status). */
  held(ref: string): Promise<boolean>;
  /** Drop the value; the ref may stay as a tombstone. */
  forget(ref: string): Promise<void>;
}

/** The vault-reference prefix used by the Models setting. */
export const MODEL_PROVIDER_SECRET_REF = 'vault:model-provider';

/**
 * Sealed with a per-session device key. The key is not persisted anywhere, which
 * is why the plaintext cannot be recovered after a restart — by design.
 */
export class MemorySecretStore implements SecretStore {
  private readonly sealed = new Map<string, SealedSecret>();
  private readonly keys = new Map<string, CryptoKey>();

  async put(ref: string, plaintext: string): Promise<void> {
    const deviceKey = await globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    const sealed = await sealSecret(plaintext, { deviceKey });
    this.sealed.set(ref, sealed);
    this.keys.set(ref, deviceKey);
  }

  async get(ref: string): Promise<string | null> {
    const sealed = this.sealed.get(ref);
    const deviceKey = this.keys.get(ref);
    if (!sealed || !deviceKey) return null;
    return openSecret(sealed, { deviceKey });
  }

  async held(ref: string): Promise<boolean> {
    return this.sealed.has(ref);
  }

  async forget(ref: string): Promise<void> {
    this.sealed.delete(ref);
    this.keys.delete(ref);
  }
}

/** The subset of the preload bridge this store needs (injectable for tests). */
export type KeychainBridge = (operation: 'seal' | 'open', payload?: string) => Promise<{ ok: boolean; value?: string; code?: string }>;

/**
 * OS-keychain-backed store. The bridge keeps one blob, so it holds at most one
 * model key; that is exactly the shape of the Models setting (one provider).
 */
export class DesktopKeychainSecretStore implements SecretStore {
  constructor(private readonly bridge: KeychainBridge) {}

  async put(_ref: string, plaintext: string): Promise<void> {
    const result = await this.bridge('seal', plaintext);
    if (!result.ok) throw new Error(result.code ?? 'KEYCHAIN_UNAVAILABLE');
  }

  async get(_ref: string): Promise<string | null> {
    try {
      const result = await this.bridge('open');
      return result.ok && typeof result.value === 'string' && result.value.length > 0 ? result.value : null;
    } catch {
      return null;
    }
  }

  async held(_ref: string): Promise<boolean> {
    return (await this.get(_ref)) !== null;
  }

  async forget(_ref: string): Promise<void> {
    // Sealing an empty payload is the bridge's way of clearing the blob.
    await this.bridge('seal', '');
  }
}

/** A store that holds nothing — used by the offline default and by tests. */
export class EmptySecretStore implements SecretStore {
  async put(): Promise<void> {
    throw new Error('VAULT_DISABLED');
  }
  async get(): Promise<string | null> {
    return null;
  }
  async held(): Promise<boolean> {
    return false;
  }
  async forget(): Promise<void> {
    /* nothing to drop */
  }
}

/** Adapt a store to the lookup function the providers take. */
export function lookupFrom(store: SecretStore): SecretLookup {
  return (ref) => store.get(ref);
}
