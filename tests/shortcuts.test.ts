/**
 * Workflow shortcuts: save a sentence (often a compound one) as a reusable button;
 * running it goes through the normal router/planner/policy pipeline, records use, and
 * persists; old workspaces without the field still load as a normal restore.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore, STORAGE_KEY } from '../src/core/store/store';
import { routeMessage, saveShortcutOf } from '../src/core/chat/router';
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

describe('saving shortcuts from chat', () => {
  it('parses “保存为快捷指令 名称：指令” in Chinese and English', () => {
    expect(saveShortcutOf('保存为快捷指令 发布检查：看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71')).toEqual({
      kind: 'saveShortcut',
      name: '发布检查',
      prompt: '看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71',
    });
    expect(saveShortcutOf('保存快捷指令 晨间简报 = 今日简报')).toEqual({ kind: 'saveShortcut', name: '晨间简报', prompt: '今日简报' });
    expect(saveShortcutOf('save shortcut Morning briefing: daily brief')).toEqual({
      kind: 'saveShortcut',
      name: 'Morning briefing',
      prompt: 'daily brief',
    });
    expect(saveShortcutOf('保存为快捷指令')).toEqual({ kind: 'saveShortcut', name: '', prompt: '' });
    expect(saveShortcutOf('保存为快捷指令 只有名字没内容')).toEqual({ kind: 'saveShortcut', name: '', prompt: '' });
  });

  it('wins over help even when the saved command contains a question word', () => {
    expect(routeMessage('保存为快捷指令 帮助：怎么切换主题').kind).toBe('saveShortcut');
    expect(routeMessage('给张三发 QQ 消息：今晚加班').kind).toBe('task');
    expect(routeMessage('今日简报').kind).toBe('briefing');
  });

  it('shows usage for an incomplete command, saves a complete one, and refuses duplicates', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.newSession();
    store.sendPrompt('保存为快捷指令');
    expect([...store.state.messages].reverse().find((message) => message.role === 'assistant')?.content).toContain('格式是');
    expect(store.state.shortcuts).toHaveLength(0);

    store.sendPrompt('保存为快捷指令 发布检查：看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71');
    const reply = [...store.state.messages].reverse().find((message) => message.role === 'assistant');
    expect(reply?.content).toContain('已保存快捷指令');
    expect(reply?.content).toContain('发布检查');
    expect(store.state.shortcuts).toHaveLength(1);
    expect(store.state.shortcuts[0]).toMatchObject({
      name: '发布检查',
      prompt: '看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71',
      runs: 0,
    });
    expect(store.state.audit.some((event) => event.action === 'shortcut.create')).toBe(true);

    store.sendPrompt('保存为快捷指令 发布检查：今日简报');
    expect(store.state.shortcuts).toHaveLength(1);
    expect([...store.state.messages].reverse().find((message) => message.role === 'assistant')?.content).toContain('已经有名为');
  });

  it('validates name, prompt, length, duplicates and removal at the store', () => {
    const store = makeStore();
    expect(store.saveShortcut('', 'x')).toEqual({ ok: false, error: 'SHORTCUT_NAME_REQUIRED' });
    expect(store.saveShortcut('x', '  ')).toEqual({ ok: false, error: 'SHORTCUT_PROMPT_REQUIRED' });
    expect(store.saveShortcut('n'.repeat(41), 'x')).toEqual({ ok: false, error: 'SHORTCUT_TOO_LONG' });
    expect(store.saveShortcut('x', 'p'.repeat(1001))).toEqual({ ok: false, error: 'SHORTCUT_TOO_LONG' });
    const saved = store.saveShortcut('晨间简报', '今日简报');
    expect(saved.ok).toBe(true);
    expect(store.saveShortcut(' 晨间简报 ', '别的')).toEqual({ ok: false, error: 'SHORTCUT_DUPLICATE' });
    if (saved.ok) {
      expect(store.removeShortcut(saved.shortcut.id)).toBe(true);
      expect(store.removeShortcut(saved.shortcut.id)).toBe(false);
    }
    expect(store.state.shortcuts).toHaveLength(0);
    expect(store.state.audit.some((event) => event.action === 'shortcut.delete')).toBe(true);
  });
});

describe('running shortcuts', () => {
  it('runs a saved compound command through the real planner, approvals and connector', async () => {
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
    const saved = store.saveShortcut('发布检查', '看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71');
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    github.requests.length = 0;
    const taskId = store.runShortcut(saved.shortcut.id);
    expect(taskId).toBeTruthy();
    expect(store.state.shortcuts[0]).toMatchObject({ runs: 1 });
    expect(store.state.shortcuts[0]?.lastRunAt).toBeTypeOf('number');
    expect(store.state.audit.some((event) => event.action === 'shortcut.run')).toBe(true);
    const task = await drive(store, taskId!);
    expect(task?.intentId).toBe('compound');
    expect(task?.status).toBe('succeeded');
    expect(github.requests.some((request) => request.method === 'GET' && request.path === '/repos/acme/omni-web/issues')).toBe(true);
    expect(github.requests.some((request) => request.method === 'PATCH' && request.path === '/repos/acme/omni-web/issues/71')).toBe(true);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === taskId)).toBe(false);
  });

  it('runs an answered command (briefing) and reports no task id', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.newSession();
    const saved = store.saveShortcut('晨间简报', '今日简报');
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(store.runShortcut(saved.shortcut.id)).toBeNull();
    const reply = [...store.state.messages].reverse().find((message) => message.role === 'assistant');
    expect(reply?.meta).toBe('digest');
    expect(store.state.shortcuts[0]?.runs).toBe(1);
    expect(store.runShortcut('short-does-not-exist')).toBeNull();
  });

  it('persists shortcuts and their run counts', () => {
    const storage = new MemoryStorage();
    const store = new OmniStore({ storage, now: Date.now() });
    const saved = store.saveShortcut('晨间简报', '今日简报');
    expect(saved.ok).toBe(true);
    if (saved.ok) store.runShortcut(saved.shortcut.id);
    store.flush();
    const reloaded = new OmniStore({ storage, now: Date.now() });
    expect(reloaded.state.shortcuts).toHaveLength(1);
    expect(reloaded.state.shortcuts[0]).toMatchObject({ name: '晨间简报', prompt: '今日简报', runs: 1 });
  });

  it('loads a workspace saved before shortcuts existed as a normal restore, not a repair', () => {
    const storage = new MemoryStorage();
    const store = new OmniStore({ storage, now: Date.now() });
    store.setLocale('zh');
    store.flush();
    const raw = JSON.parse(storage.getItem(STORAGE_KEY) as string);
    delete raw.shortcuts;
    storage.setItem(STORAGE_KEY, JSON.stringify(raw));
    const legacy = new OmniStore({ storage, now: Date.now() });
    expect(legacy.state.runtime.bootNote).toBe('restored');
    expect(legacy.state.shortcuts).toEqual([]);
  });
});
