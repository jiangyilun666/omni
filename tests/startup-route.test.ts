/**
 * "Open where I left off."
 *
 * `settings.startupPage` existed as a select in Settings that nothing read: the app always
 * booted into chat. These tests pin both halves — `rememberLastRoute` (default on) reopens
 * the page the user left on, an explicit startup page wins when it is switched off, and
 * the mini window (which shares the same profile storage) can never decide where the main
 * window reopens.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore, STORAGE_KEY } from '../src/core/store/store';
import { DEFAULT_SETTINGS } from '../src/core/store/seed';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

const openMain = (storage: Storage) => new OmniStore({ storage, now: Date.now() });

describe('startup page', () => {
  it('remembers the last page by default', () => {
    expect(DEFAULT_SETTINGS.rememberLastRoute).toBe(true);
    // A fresh workspace has nothing to remember, so it opens the empty greeting.
    expect(openMain(new MemoryStorage()).state.ui.route).toBe('chat');
  });

  it('reopens the page the user left on', () => {
    const storage = new MemoryStorage();
    const first = openMain(storage);
    first.navigate('tasks');
    first.flush();

    expect(openMain(storage).state.ui.route).toBe('tasks');
  });

  it('maps a detail route to its list instead of opening a stale record', () => {
    const storage = new MemoryStorage();
    const first = openMain(storage);
    first.navigate('task', { id: 'task-0001' });
    first.flush();

    const second = openMain(storage);
    expect(second.state.ui.route).toBe('tasks');
    expect(second.state.ui.params).toEqual({});
  });

  it('pins the startup page when remembering is turned off', () => {
    const storage = new MemoryStorage();
    const first = openMain(storage);
    first.navigate('settings');
    first.setSettings({ rememberLastRoute: false, startupPage: 'approvals' });
    first.flush();

    expect(openMain(storage).state.ui.route).toBe('approvals');
  });

  it('a profile saved before the setting existed remembers the last page', () => {
    const storage = new MemoryStorage();
    const first = openMain(storage);
    first.navigate('agents');
    first.flush();
    const raw = JSON.parse(storage.getItem(STORAGE_KEY) as string) as { settings: Record<string, unknown> };
    delete raw.settings.rememberLastRoute;
    storage.setItem(STORAGE_KEY, JSON.stringify(raw));

    expect(openMain(storage).state.ui.route).toBe('agents');
  });

  it('an unknown saved route falls back to chat', () => {
    const storage = new MemoryStorage();
    const first = openMain(storage);
    first.flush();
    const raw = JSON.parse(storage.getItem(STORAGE_KEY) as string) as { ui: { route: string } };
    raw.ui.route = 'no-such-page';
    storage.setItem(STORAGE_KEY, JSON.stringify(raw));

    expect(openMain(storage).state.ui.route).toBe('chat');
  });

  it('a mini-window store never overwrites the main window’s last route', () => {
    const storage = new MemoryStorage();
    const main = openMain(storage);
    main.navigate('settings');
    main.flush();

    // The mini window has its own store sharing the same profile; creating a session makes
    // it navigate to chat internally — that must stay inside the mini window.
    const mini = new OmniStore({ storage, windowRole: 'mini', now: Date.now() });
    expect(mini.state.ui.route).toBe('chat');
    mini.newSession();
    mini.flush();

    expect(openMain(storage).state.ui.route).toBe('settings');
  });
});
