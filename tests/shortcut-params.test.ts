/**
 * Shortcut parameters, editing and ordering: `{编号}` placeholders are filled at run
 * time (unfilled values send nothing), shortcuts can be renamed/edited/reordered, and
 * all of it persists; a filled prompt still goes through the ordinary pipeline.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore, STORAGE_KEY } from '../src/core/store/store';
import {
  extractPlaceholders,
  fillShortcutPrompt,
  hasUnfilledPlaceholders,
  suggestShortcutName,
} from '../src/core/chat/shortcuts';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { GitHubConnector } from '../src/core/connectors/github';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { MOCK_GITHUB_TOKEN, startMockGitHub, type MockGitHub } from './helpers/mock-github';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
}

let github: MockGitHub;
const flush = () => new Promise((resolve) => setTimeout(resolve, 25));
beforeAll(async () => {
  github = await startMockGitHub();
});
afterAll(async () => {
  await github.close();
});
beforeEach(() => {
  github.reset();
});

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });

async function drive(store: OmniStore, taskId: string) {
  store.tick(Date.now() + 1000);
  await flush();
  store.tick(Date.now() + 2000);
  await flush();
  for (let index = 0; index < 40; index += 1) {
    await flush();
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
    if (task?.status === 'awaitingApproval' || task?.status === 'inApproval') {
      const approval = store.state.approvals.find((entry) => entry.taskId === task.id && entry.status === 'pending');
      if (approval) store.approve(approval.id);
    }
    store.tick(Date.now() + 5000 + index * 2000);
  }
  return store.state.tasks.find((entry) => entry.id === taskId);
}

describe('shortcut placeholder helpers', () => {
  it('extracts unique placeholders in order and fills trimmed/capped values', () => {
    expect(extractPlaceholders('关闭 acme/omni-web 的 issue {编号}')).toEqual(['编号']);
    expect(extractPlaceholders('{repo} 的 issue {编号}，再看 {repo}')).toEqual(['repo', '编号']);
    expect(extractPlaceholders('没有占位符')).toEqual([]);
    expect(extractPlaceholders('{ }')).toEqual([]);
    expect(fillShortcutPrompt('关闭 acme/omni-web 的 issue {编号}', { 编号: ' 71 ' })).toBe('关闭 acme/omni-web 的 issue 71');
    expect(fillShortcutPrompt('关闭 {repo} 的 issue {编号}', { repo: 'acme/omni-web' })).toBe('关闭 acme/omni-web 的 issue {编号}');
    expect(fillShortcutPrompt('x {a}', { a: 'y'.repeat(300) })).toBe(`x ${'y'.repeat(200)}`);
    expect(hasUnfilledPlaceholders('issue {编号}')).toBe(true);
    expect(hasUnfilledPlaceholders('issue 71')).toBe(false);
  });

  it('suggests a short default name from a message', () => {
    expect(suggestShortcutName('  看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71。 ')).toBe('看看 acme/omni-web 的 issue');
    expect(suggestShortcutName('关闭 issue 71')).toBe('关闭 issue 71');
  });
});

describe('shortcut editing and ordering', () => {
  it('renames/edits with validation, audits, and deletes', () => {
    const store = makeStore();
    const first = store.saveShortcut('发布检查', '看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71');
    const second = store.saveShortcut('晨间简报', '今日简报');
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    const renamed = store.updateShortcut(first.shortcut.id, { name: '发布复查' });
    expect(renamed.ok).toBe(true);
    expect(store.state.shortcuts.map((entry) => entry.name)).toEqual(['发布复查', '晨间简报']);
    expect(store.state.audit.some((event) => event.action === 'shortcut.update' && event.resource === first.shortcut.id)).toBe(true);

    expect(store.updateShortcut(second.shortcut.id, { name: '发布复查' })).toEqual({ ok: false, error: 'SHORTCUT_DUPLICATE' });
    expect(store.updateShortcut(second.shortcut.id, { name: ' 晨间简报 ' }).ok).toBe(true);
    expect(store.updateShortcut(first.shortcut.id, { prompt: '' })).toEqual({ ok: false, error: 'SHORTCUT_PROMPT_REQUIRED' });
    expect(store.updateShortcut(first.shortcut.id, { name: '' })).toEqual({ ok: false, error: 'SHORTCUT_NAME_REQUIRED' });
    expect(store.updateShortcut(first.shortcut.id, { prompt: 'p'.repeat(1001) })).toEqual({ ok: false, error: 'SHORTCUT_TOO_LONG' });
    expect(store.updateShortcut('short-missing', { name: 'x' })).toEqual({ ok: false, error: 'SHORTCUT_NOT_FOUND' });

    const edited = store.updateShortcut(second.shortcut.id, { prompt: '今日简报 和 下一步' });
    expect(edited.ok).toBe(true);
    expect(store.state.shortcuts[1]?.prompt).toBe('今日简报 和 下一步');
  });

  it('reorders buttons within bounds and reports no-op moves', () => {
    const store = makeStore();
    const first = store.saveShortcut('A', '今日简报');
    const second = store.saveShortcut('B', '下一步该做什么');
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(store.moveShortcut(first.shortcut.id, -1)).toBe(false);
    expect(store.moveShortcut(second.shortcut.id, 1)).toBe(false);
    expect(store.moveShortcut(first.shortcut.id, 1)).toBe(true);
    expect(store.state.shortcuts.map((entry) => entry.name)).toEqual(['B', 'A']);
    expect(store.moveShortcut(first.shortcut.id, 1)).toBe(false);
    expect(store.moveShortcut(second.shortcut.id, -1)).toBe(false);
    expect(store.moveShortcut(second.shortcut.id, 1)).toBe(true);
    expect(store.state.shortcuts.map((entry) => entry.name)).toEqual(['A', 'B']);
    expect(store.state.audit.some((event) => event.action === 'shortcut.reorder')).toBe(true);
  });

  it('persists edits and order across a reload', () => {
    const storage = new MemoryStorage();
    const store = new OmniStore({ storage, now: Date.now() });
    const first = store.saveShortcut('A', '今日简报 和 {编号}');
    const second = store.saveShortcut('B', '下一步该做什么');
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    store.updateShortcut(first.shortcut.id, { name: 'A2' });
    store.moveShortcut(first.shortcut.id, 1);
    store.flush();
    const raw = storage.getItem(STORAGE_KEY) as string;
    const reloaded = new OmniStore({ storage, now: Date.now() });
    // the constructor may reset the storage to its own load; read once more after a flush
    expect(raw.length).toBeGreaterThan(0);
    expect(reloaded.state.shortcuts.map((entry) => entry.name)).toEqual(['B', 'A2']);
    expect(reloaded.state.shortcuts[1]?.prompt).toBe('今日简报 和 {编号}');
  });
});

describe('running shortcuts with placeholders', () => {
  it('sends nothing until every placeholder is filled, then runs the real close action', async () => {
    const secrets = new MemorySecretStore();
    const transport = new FetchTransport({ configuredBases: [github.baseUrl], ledger: new RequestLedger() });
    const store = new OmniStore({
      persist: false,
      connectors: new ConnectorRegistry({ adapters: [new GitHubConnector()] }),
      transport,
      secretStore: secrets,
      readSecret: (ref) => secrets.get(ref),
      now: Date.now(),
    });
    const connected = await store.connectWithToken({
      service: 'github',
      name: 'GitHub · mock-user',
      scope: ['repo'],
      token: MOCK_GITHUB_TOKEN,
      baseUrl: github.baseUrl,
    });
    expect(connected.ok).toBe(true);
    const saved = store.saveShortcut('关闭指定 issue', '关闭 acme/omni-web 的 issue {编号}');
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const tasksBefore = store.state.tasks.length;
    expect(store.runShortcut(saved.shortcut.id)).toBeNull();
    expect(store.runShortcut(saved.shortcut.id, { 编号: '   ' })).toBeNull();
    expect(store.state.tasks.length).toBe(tasksBefore);
    expect(store.state.shortcuts[0]?.runs).toBe(0);

    github.requests.length = 0;
    const taskId = store.runShortcut(saved.shortcut.id, { 编号: ' 71 ' });
    expect(taskId).toBeTruthy();
    expect(store.state.shortcuts[0]?.runs).toBe(1);
    store.tick(Date.now() + 1000);
    await flush();
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.prompt).toBe('关闭 acme/omni-web 的 issue 71');
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71 });
    const finished = await drive(store, taskId!);
    expect(finished?.status).toBe('succeeded');
    expect(finished?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71 });
    const close = github.requests.find((request) => request.method === 'PATCH' && request.path === '/repos/acme/omni-web/issues/71');
    expect(close).toBeTruthy();
    expect(JSON.parse(close?.body ?? '{}')).toMatchObject({ state: 'closed' });
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === taskId)).toBe(false);
  });

  it('fills a compound prompt and keeps both segments’ parameters', async () => {
    const secrets = new MemorySecretStore();
    const transport = new FetchTransport({ configuredBases: [github.baseUrl], ledger: new RequestLedger() });
    const store = new OmniStore({
      persist: false,
      connectors: new ConnectorRegistry({ adapters: [new GitHubConnector()] }),
      transport,
      secretStore: secrets,
      readSecret: (ref) => secrets.get(ref),
      now: Date.now(),
    });
    await store.connectWithToken({
      service: 'github',
      name: 'GitHub · mock-user',
      scope: ['repo'],
      token: MOCK_GITHUB_TOKEN,
      baseUrl: github.baseUrl,
    });
    const saved = store.saveShortcut('发布检查', '看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue {编号}');
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    github.requests.length = 0;
    const taskId = store.runShortcut(saved.shortcut.id, { 编号: '71' });
    expect(taskId).toBeTruthy();
    const finished = await drive(store, taskId!);
    expect(finished?.intentId).toBe('compound');
    expect(finished?.status).toBe('succeeded');
    expect(finished?.prompt).toBe('看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71');
    expect(finished?.steps[3]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71 });
    expect(github.requests.some((request) => request.method === 'PATCH' && request.path === '/repos/acme/omni-web/issues/71')).toBe(true);
  });
});
