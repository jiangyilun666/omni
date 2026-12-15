/**
 * Durability: hydrating a damaged workspace never crashes the app, readable data is kept,
 * the unreadable copy is preserved, and the shell has a calm error boundary for render
 * crashes.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { OmniStore, STORAGE_KEY, SCHEMA_VERSION } from '../src/core/store/store';
import { AppErrorBoundary } from '../src/app/AppErrorBoundary';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';

class MemoryStorage implements Storage {
  readonly map = new Map<string, string>();
  throwOnSet = false;
  throwOnGet = false;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.throwOnGet) throw new Error('storage denied');
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.throwOnSet) throw new Error('quota'); 
    this.map.set(key, value);
  }
}

describe('workspace hydration recovery', () => {
  it('boots fresh on unreadable JSON, keeps the corrupt copy and says so', () => {
    const storage = new MemoryStorage();
    storage.setItem(STORAGE_KEY, '{not json');
    const store = new OmniStore({ storage });
    expect(store.state.schemaVersion).toBe(SCHEMA_VERSION);
    expect(store.state.agents.length).toBeGreaterThanOrEqual(6);
    expect(store.state.runtime.bootNote).toBe('recovered');
    expect(storage.getItem(`${STORAGE_KEY}.corrupt`)).toBe('{not json');
    // The app keeps working and the next flush writes a healthy workspace again.
    store.sendPrompt('你好');
    expect(store.state.messages.length).toBeGreaterThan(0);
    store.flush();
    expect(() => JSON.parse(storage.getItem(STORAGE_KEY) as string)).not.toThrow();
  });

  it('treats a non-object payload as unreadable', () => {
    for (const raw of ['null', '[]', '"text"']) {
      const storage = new MemoryStorage();
      storage.setItem(STORAGE_KEY, raw);
      const store = new OmniStore({ storage });
      expect(store.state.runtime.bootNote, raw).toBe('recovered');
      expect(storage.getItem(`${STORAGE_KEY}.corrupt`), raw).toBe(raw);
    }
  });

  it('keeps readable collections and repairs missing or malformed ones', () => {
    const storage = new MemoryStorage();
    const first = new OmniStore({ storage });
    first.setLocale('zh');
    const customSession = first.newSession();
    first.flush();
    const raw = JSON.parse(storage.getItem(STORAGE_KEY) as string);
    delete raw.tasks;
    raw.ui = 'broken';
    raw.audit = [{ bad: true }];
    raw.runtime = { jobs: 'oops', quit: true, lastTick: 0, bootNote: 'none' };
    storage.setItem(STORAGE_KEY, JSON.stringify(raw));

    const store = new OmniStore({ storage });
    expect(store.state.runtime.bootNote).toBe('repaired');
    expect(store.state.sessions.some((session) => session.id === customSession)).toBe(true);
    expect(store.state.settings.locale).toBe('zh');
    expect(Array.isArray(store.state.tasks)).toBe(true);
    expect(store.state.tasks.length).toBeGreaterThan(0);
    expect(Array.isArray(store.state.runtime.jobs)).toBe(true);
    expect(store.state.runtime.quit).toBe(false);
    expect(Array.isArray(store.runningTasks)).toBe(true);
    // A malformed audit trail is reported honestly instead of throwing at boot.
    expect(store.state.auditVerdict.ok).toBe(false);
  });

  it('surfaces a storage write failure in the shell state and clears it when writing works again', () => {
    const storage = new MemoryStorage();
    const store = new OmniStore({ storage });
    expect(store.state.runtime.storageWarning).toBe(false);
    storage.throwOnSet = true;
    store.setLocale('zh');
    store.flush();
    expect(store.state.runtime.storageWarning).toBe(true);
    storage.throwOnSet = false;
    store.flush();
    expect(store.state.runtime.storageWarning).toBe(false);
    storage.throwOnSet = true;
    store.flush();
    expect(store.state.runtime.storageWarning).toBe(true);
    // A healthy reload never restores a stale warning.
    storage.throwOnSet = false;
    const raw = JSON.parse(JSON.stringify(store.state));
    raw.runtime.storageWarning = true;
    storage.setItem(STORAGE_KEY, JSON.stringify(raw));
    const reloaded = new OmniStore({ storage });
    expect(reloaded.state.runtime.storageWarning).toBe(false);
  });

  it('survives a storage that throws on read or write', () => {
    const readBlocked = new MemoryStorage();
    readBlocked.throwOnGet = true;
    expect(() => new OmniStore({ storage: readBlocked })).not.toThrow();

    const writeBlocked = new MemoryStorage();
    writeBlocked.setItem(STORAGE_KEY, '{not json');
    writeBlocked.throwOnSet = true;
    const store = new OmniStore({ storage: writeBlocked });
    // The corrupt copy could not be saved, but the recovery is still reported.
    expect(store.state.runtime.bootNote).toBe('recovered');
    expect(() => store.flush()).not.toThrow();
  });
});

describe('AppErrorBoundary', () => {
  const t = (key: string) => {
    const map: Record<string, string> = {
      'crash.title': 'Something went wrong on this screen',
      'crash.body': 'Omni caught the error so the rest of the app stays usable. Your data is not lost.',
      'crash.hint': 'Go back to chat, or reload to try again.',
      'crash.back': 'Back to chat',
      'crash.reload': 'Reload',
    };
    return map[key] ?? key;
  };

  it('derives an error state and renders a calm fallback with recovery actions', () => {
    expect(AppErrorBoundary.getDerivedStateFromError()).toEqual({ error: true });
    const Boundary = AppErrorBoundary as unknown as new (props: { t: (key: string) => string; resetKey: string; onReset: () => void; children: null }) => AppErrorBoundary;
    const instance = new Boundary({ t, resetKey: 'chat', onReset: () => undefined, children: null });
    instance.state = { error: true };
    const markup = renderToStaticMarkup(instance.render() as ReactElement);
    expect(markup).toContain('Something went wrong on this screen');
    expect(markup).toContain('Your data is not lost');
    expect(markup).toContain('Back to chat');
    expect(markup).toContain('Reload');
    expect(markup).toContain('role="alert"');
    // Raw error text is never part of the fallback.
    expect(markup).not.toContain('Error:');
  });

  it('renders children normally when there is no error', () => {
    const Boundary = AppErrorBoundary as unknown as new (props: { t: (key: string) => string; resetKey: string; onReset: () => void; children: ReactElement }) => AppErrorBoundary;
    const instance = new Boundary({ t, resetKey: 'chat', onReset: () => undefined, children: <span>ok</span> });
    const markup = renderToStaticMarkup(instance.render() as ReactElement);
    expect(markup).toContain('ok');
  });
});
