import { useEffect, useState } from 'react';

export type LoadPhase = 'loading' | 'ready' | 'error';

/**
 * Every surface needs a loading and an error state (§9.3). The store is
 * synchronous, so a short skeleton phase is simulated and the error phase is
 * driven by a real integrity check over the records the page is about to draw.
 */
export function usePageLoad(validate: () => boolean, delayMs = 240) {
  const [phase, setPhase] = useState<LoadPhase>(typeof window === 'undefined' ? 'ready' : 'loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setPhase('loading');
    const timer = window.setTimeout(() => {
      setPhase(validate() ? 'ready' : 'error');
    }, delayMs);
    return () => window.clearTimeout(timer);
    // `validate` reads the latest store snapshot when the timer fires, so it is
    // deliberately not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, delayMs]);

  return { phase, retry: () => setAttempt((value) => value + 1) };
}
