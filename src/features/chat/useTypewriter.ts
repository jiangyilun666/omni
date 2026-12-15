import { useEffect, useRef, useState } from 'react';

/**
 * Character reveal for assistant answers (§5.7 "助手回复逐段出现").
 *
 * The full text already exists in the store — this only animates how much of it
 * is visible, so "stop generating" freezes at the current character and keeps
 * everything produced so far instead of discarding it.
 */
export function useTypewriter(text: string, enabled: boolean, charsPerTick = 4, tickMs = 16) {
  const [count, setCount] = useState(enabled ? 0 : text.length);
  const [typing, setTyping] = useState(enabled);
  const frozen = useRef(false);

  useEffect(() => {
    frozen.current = false;
    if (!enabled) {
      setCount(text.length);
      setTyping(false);
      return;
    }
    setCount(0);
    setTyping(true);
    const handle = window.setInterval(() => {
      if (frozen.current) {
        window.clearInterval(handle);
        setTyping(false);
        return;
      }
      setCount((current) => {
        if (current >= text.length) {
          window.clearInterval(handle);
          setTyping(false);
          return current;
        }
        return Math.min(text.length, current + charsPerTick);
      });
    }, tickMs);
    return () => window.clearInterval(handle);
  }, [text, enabled, charsPerTick, tickMs]);

  const stop = () => {
    frozen.current = true;
    setTyping(false);
  };

  return {
    shown: text.slice(0, count),
    typing,
    stop,
    done: count >= text.length,
  };
}
