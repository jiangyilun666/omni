/**
 * Store ↔ React bridge.
 *
 * `useSyncExternalStore` is fed a monotonically increasing version number, so a
 * mutation always re-renders every subscriber. At this data volume (hundreds of
 * records, not millions) that is cheaper and far less error-prone than hand-rolled
 * selector memoisation, and it keeps the store framework-free for tests.
 */
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { AppState } from '../core/store/store';
import type { OmniStore } from '../core/store/store';

const StoreContext = createContext<OmniStore | null>(null);

export function StoreProvider({ store, children }: { store: OmniStore; children: ReactNode }) {
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore(): OmniStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useStore must be used inside <StoreProvider>');
  return store;
}

/** Subscribe to a slice; the selector runs on every version bump. */
export function useAppState<T>(selector: (state: AppState) => T): T {
  const store = useStore();
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  return selector(store.state);
}

/** Convenience: the whole state (only for pages that genuinely need it). */
export function useSnapshot(): AppState {
  const store = useStore();
  useSyncExternalStore(store.subscribe, store.getVersion, store.getVersion);
  return store.state;
}

export function useUi() {
  return useAppState((state) => state.ui);
}

export function useSettings() {
  return useAppState((state) => state.settings);
}
