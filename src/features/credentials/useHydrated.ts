import { useEffect, useState } from 'react';

/**
 * First-paint hydration flag.
 *
 * The desktop build restores the workspace from disk *after* the first paint, so
 * the honest initial state of every data surface is "skeleton", not "empty" —
 * otherwise a user with credentials briefly sees "nothing connected" and may
 * start re-connecting services. The delay is short enough to be invisible on a
 * warm cache and long enough that the skeleton is a real rendered state.
 */
export function useHydrated(delayMs = 320): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const handle = window.setTimeout(() => setReady(true), delayMs);
    return () => window.clearTimeout(handle);
  }, [delayMs]);
  return ready;
}
