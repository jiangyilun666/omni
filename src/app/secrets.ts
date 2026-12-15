/**
 * Shared secret store.
 *
 * The Models settings page seals the provider API key and keeps only a vault
 * reference; the model port resolves that reference at call time. If those two
 * created their own instances they would never see each other's key — the provider
 * would silently fall back to the deterministic planner. One singleton, chosen by
 * environment, removes that failure mode.
 */
import {
  DesktopKeychainSecretStore,
  EmptySecretStore,
  MemorySecretStore,
  type SecretStore,
} from '../core/model/secrets';

let singleton: SecretStore | null = null;

export function sharedSecretStore(): SecretStore {
  if (singleton) return singleton;
  if (typeof window === 'undefined') {
    singleton = new EmptySecretStore();
    return singleton;
  }
  const bridge = window.omni?.keychain;
  // Desktop: the OS keychain (safeStorage) holds the key material. Browser preview:
  // a per-session device key, which the Credentials and Models pages both say.
  singleton = bridge ? new DesktopKeychainSecretStore(bridge) : new MemorySecretStore();
  return singleton;
}

/** Test seam: replace the singleton (null resets). */
export function setSharedSecretStore(store: SecretStore | null): void {
  singleton = store;
}
