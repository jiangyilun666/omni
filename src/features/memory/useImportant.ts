import { useEffect, useState } from 'react';

const STORAGE_KEY = 'omni.feature.memory.important.v1';

function read(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * "Important" is a review annotation. The core Memory entity (owned by the
 * shell) has no importance field and the feature may not change `src/core`, so
 * the mark is kept in a feature-local store and labelled as a local note.
 */
export function useImportantMemories() {
  const [ids, setIds] = useState<string[]>(() => (typeof window === 'undefined' ? [] : read()));

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
    } catch {
      /* A blocked storage write only costs the annotation, never data. */
    }
  }, [ids]);

  const important = new Set(ids);

  return {
    isImportant: (id: string) => important.has(id),
    toggleImportant: (id: string) =>
      setIds((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id])),
  };
}
