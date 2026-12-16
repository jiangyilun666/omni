/**
 * Session export: a pure Markdown projection of one conversation (messages + its tasks
 * and approvals), localized headings, bounded message size, honest empty/missing cases.
 * Batch export combines several sessions into one Markdown document or a JSON bundle.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { buildBatchExport, buildSessionExport } from '../src/core/chat/export';
import type { Attachment, Message, Session } from '../src/core/types';
import { translate } from '../src/core/i18n';
import { exportSession, exportSessions } from '../src/features/chat/export-action';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';
import '../src/features/history/strings';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });
const tOf = (store: OmniStore) => (key: string, params?: Record<string, string | number>) => store.t(key, params);
const tEn = (key: string, params?: Record<string, string | number>) => translate('en', key, params);
const tZh = (key: string, params?: Record<string, string | number>) => translate('zh', key, params);

const makeSession = (id: string, title: string, updatedAt: number, archived = false): Session => ({
  id,
  title,
  source: 'main',
  createdAt: updatedAt - 100,
  updatedAt,
  archived,
  draft: '',
});

const makeMessage = (
  id: string,
  sessionId: string,
  role: Message['role'],
  content: string,
  createdAt: number,
  attachments: Attachment[] = [],
): Message => ({ id, sessionId, role, content, attachments, createdAt });

describe('buildSessionExport', () => {
  it('exports the real conversation with task steps in Chinese', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.sendPrompt('给张三发 QQ 消息：今晚加班', 'agent-maya');
    store.tick(Date.now() + 1000);
    store.tick(Date.now() + 2000);
    const sessionId = store.state.ui.selectedSessionId!;
    const data = buildSessionExport(store.state, sessionId, tOf(store));
    expect(data).toBeTruthy();
    expect(data!.fileName).toMatch(/^omni-chat-\d{8}-\d{4}\.md$/);
    expect(data!.content).toContain('（Omni 对话导出）');
    expect(data!.content).toContain('## 对话');
    expect(data!.content).toContain('### 你 ·');
    expect(data!.content).toContain('### Omni 助手 ·');
    expect(data!.content).toContain('给张三发 QQ 消息：今晚加班');
    expect(data!.content).toContain('## 任务');
    expect(data!.content).toContain('已取消');
    expect(data!.content).toContain('高风险');
    expect(data!.content).toContain('步骤 0/2');
    expect(data!.content).toContain('步骤 1');
  });

  it('includes approvals for a task that has one, and honours the English locale', () => {
    const store = makeStore();
    const task = store.state.tasks.find((entry) => entry.id === 'task-0002');
    expect(task).toBeTruthy();
    store.setLocale('zh');
    const zh = buildSessionExport(store.state, task!.sessionId, tOf(store));
    expect(zh?.content).toContain('## 审批');
    expect(zh?.content).toContain('审批：');
    expect(zh?.content).toContain('等待审批');

    store.setLocale('en');
    const en = buildSessionExport(store.state, task!.sessionId, tOf(store));
    expect(en?.content).toContain('Omni chat export');
    expect(en?.content).toContain('## Conversation');
    expect(en?.content).toContain('### You ·');
    expect(en?.content).toContain('## Approvals');
  });

  it('returns null for a missing session and handles an empty conversation', () => {
    const store = makeStore();
    expect(buildSessionExport(store.state, 'session-does-not-exist', tOf(store))).toBeNull();
    store.setLocale('zh');
    const sessionId = store.newSession();
    const data = buildSessionExport(store.state, sessionId, tOf(store));
    expect(data?.content).toContain('这个会话还没有消息');
    expect(data?.content).not.toContain('## 任务');
  });

  it('bounds very long messages with an ellipsis', () => {
    const store = makeStore();
    const sessionId = store.newSession();
    const long: Message = {
      id: 'msg-long',
      sessionId,
      role: 'user',
      content: `${'x'.repeat(9000)}END_MARKER`,
      attachments: [],
      createdAt: Date.now(),
    };
    store.state.messages = [...store.state.messages, long];
    const data = buildSessionExport(store.state, sessionId, tOf(store));
    expect(data!.content).toContain('…');
    expect(data!.content).not.toContain('END_MARKER');
    expect(data!.content.length).toBeLessThan(10_000);
  });
});

describe('buildBatchExport — Markdown', () => {
  it('combines every session in updatedAt order with clear separators and no message loss', () => {
    const sessions = [
      makeSession('s1', 'First talk', 100),
      makeSession('s2', 'Second talk', 300),
      makeSession('s3', 'Archived talk', 200, true),
    ];
    const messages = [
      makeMessage('m1', 's1', 'user', 'alpha message', 1),
      makeMessage('m2', 's1', 'assistant', 'beta reply', 2),
      makeMessage('m3', 's2', 'user', 'gamma text', 3),
      makeMessage('m4', 's3', 'user', 'delta text', 4),
      // Belongs to no supplied session: must not appear anywhere.
      makeMessage('m5', 'missing', 'user', 'orphan text', 5),
    ];
    const data = buildBatchExport({ sessions, messages, format: 'markdown', locale: 'en', now: 1_700_000_000_000, t: tEn });
    expect(data.format).toBe('markdown');
    expect(data.fileName).toMatch(/^omni-sessions-\d{8}\.md$/);
    expect(data.sessionCount).toBe(3);
    expect(data.messageCount).toBe(4);
    expect(data.content).toContain('# Omni sessions export');
    expect(data.content).toContain('3 sessions');
    expect(data.content).toContain('4 messages');

    // One separated section per session, in updatedAt descending order.
    expect(data.content.split('\n---\n')).toHaveLength(3);
    const second = data.content.indexOf('Second talk');
    const archived = data.content.indexOf('Archived talk');
    const first = data.content.indexOf('First talk');
    expect(second).toBeGreaterThan(-1);
    expect(archived).toBeGreaterThan(second);
    expect(first).toBeGreaterThan(archived);

    for (const content of ['alpha message', 'beta reply', 'gamma text', 'delta text']) {
      expect(data.content).toContain(content);
    }
    expect(data.content).not.toContain('orphan text');
  });

  it('keeps per-session task and approval sections when those rows are supplied', () => {
    const store = makeStore();
    const session = store.state.sessions.find((entry) => entry.id === store.state.tasks.find((task) => task.id === 'task-0002')?.sessionId);
    expect(session).toBeTruthy();
    const data = buildBatchExport({
      sessions: [session!],
      messages: store.state.messages,
      tasks: store.state.tasks,
      approvals: store.state.approvals,
      format: 'markdown',
      locale: 'en',
      t: tOf(store),
    });
    expect(data.content).toContain('## Approvals');
    expect(data.content).toContain('## Tasks');
  });

  it('localizes the document header in Chinese and handles an empty session list', () => {
    const zh = buildBatchExport({ sessions: [makeSession('s1', 'First talk', 1)], messages: [], format: 'markdown', locale: 'zh', t: tZh });
    expect(zh.content).toContain('# Omni 会话导出');
    expect(zh.content).toContain('1 个会话');

    const empty = buildBatchExport({ sessions: [], messages: [], format: 'markdown', now: 123, t: tEn });
    expect(empty.sessionCount).toBe(0);
    expect(empty.messageCount).toBe(0);
    expect(empty.content).toContain('# Omni sessions export');
    expect(empty.content.split('\n---\n')).toHaveLength(1);
  });
});

describe('buildBatchExport — JSON', () => {
  it('builds a clean bundle with ordered sessions and metadata-only attachments', () => {
    const sessions = [makeSession('s1', 'First talk', 100), makeSession('s2', 'Second talk', 300)];
    const secret = 'ATTACHMENT_SECRET_PREVIEW_TEXT';
    const messages = [
      makeMessage('m1', 's1', 'user', 'hello', 1, [
        { id: 'att-1', name: 'secret.txt', mime: 'text/plain', size: 42, textPreview: secret },
      ]),
      makeMessage('m2', 's1', 'assistant', 'world', 2),
      makeMessage('m3', 's2', 'user', 'other', 3),
    ];
    const now = 1_700_000_000_000;
    const data = buildBatchExport({ sessions, messages, format: 'json', locale: 'en', now, t: tEn });
    expect(data.format).toBe('json');
    expect(data.fileName).toMatch(/^omni-sessions-\d{8}\.json$/);
    expect(data.sessionCount).toBe(2);
    expect(data.messageCount).toBe(3);

    const bundle = JSON.parse(data.content) as {
      version: number;
      exportedAt: string;
      sessions: {
        id: string;
        title: string;
        createdAt: number;
        updatedAt: number;
        archived: boolean;
        messages: { id: string; role: string; content: string; createdAt: number; attachments: { name: string; mime: string; size: number }[] }[];
      }[];
    };
    expect(bundle.version).toBe(1);
    expect(bundle.exportedAt).toBe(new Date(now).toISOString());
    expect(bundle.sessions.map((session) => session.id)).toEqual(['s2', 's1']);
    expect(bundle.sessions[1]!.messages.map((message) => message.content)).toEqual(['hello', 'world']);
    expect(bundle.sessions[1]!.messages[0]!.attachments).toEqual([{ name: 'secret.txt', mime: 'text/plain', size: 42 }]);

    // No attachment preview/text, no store-only fields such as draft.
    expect(data.content).not.toContain(secret);
    expect(data.content).not.toContain('textPreview');
    expect(data.content).not.toContain('"draft"');
  });

  it('returns an empty but valid bundle for no sessions', () => {
    const data = buildBatchExport({ sessions: [], messages: [], format: 'json', now: 123, t: tEn });
    const bundle = JSON.parse(data.content) as { version: number; sessions: unknown[] };
    expect(bundle.version).toBe(1);
    expect(bundle.sessions).toEqual([]);
  });
});

describe('exportSessions action', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects an empty or unknown selection instead of writing an empty file', async () => {
    const store = makeStore();
    await expect(exportSessions(store, [], 'markdown')).resolves.toEqual({ ok: false, error: 'NO_SESSIONS' });
    await expect(exportSessions(store, ['session-does-not-exist'], 'json')).resolves.toEqual({ ok: false, error: 'NO_SESSIONS' });
    await expect(exportSession(store, null)).resolves.toEqual({ ok: false, error: 'NO_SESSION' });
  });

  it('saves selected sessions through the desktop bridge with a dated default name', async () => {
    const store = makeStore();
    store.setLocale('en');
    const sessionId = store.newSession();
    store.state.messages = [
      ...store.state.messages,
      makeMessage('msg-batch', sessionId, 'user', 'bridge batch content', Date.now()),
    ];
    const saveTextFile = vi.fn(async (input: { defaultName: string; content: string }) => ({
      ok: true as const,
      path: `C:/tmp/${input.defaultName}`,
    }));
    vi.stubGlobal('window', { omni: { saveTextFile } });

    const outcome = await exportSessions(store, [sessionId], 'json');
    expect(outcome.ok).toBe(true);
    expect(outcome.path).toMatch(/^C:\/tmp\/omni-sessions-\d{8}\.json$/);
    expect(outcome.file).toMatch(/^omni-sessions-\d{8}\.json$/);
    expect(saveTextFile).toHaveBeenCalledTimes(1);
    const saved = saveTextFile.mock.calls[0]![0];
    expect(saved.defaultName).toBe(outcome.file);
    const bundle = JSON.parse(saved.content) as { sessions: { id: string; messages: { content: string }[] }[] };
    expect(bundle.sessions[0]!.id).toBe(sessionId);
    expect(bundle.sessions[0]!.messages[0]!.content).toBe('bridge batch content');
  });

  it('reports cancellations and bridge failures consistently', async () => {
    const store = makeStore();
    const sessionId = store.newSession();

    const canceledBridge = vi.fn(async () => ({ ok: false as const, canceled: true, code: 'CANCELED' }));
    vi.stubGlobal('window', { omni: { saveTextFile: canceledBridge } });
    await expect(exportSessions(store, [sessionId], 'markdown')).resolves.toEqual({
      ok: false,
      canceled: true,
      error: 'CANCELED',
    });

    const failingBridge = vi.fn(async () => {
      throw new Error('bridge exploded');
    });
    vi.stubGlobal('window', { omni: { saveTextFile: failingBridge } });
    await expect(exportSessions(store, [sessionId], 'markdown')).resolves.toEqual({ ok: false, error: 'EXPORT_FAILED' });
  });

  it('still exports a single session through the same bridge', async () => {
    const store = makeStore();
    store.setLocale('en');
    const sessionId = store.newSession();
    const saveTextFile = vi.fn(async (input: { defaultName: string; content: string }) => ({
      ok: true as const,
      path: `C:/tmp/${input.defaultName}`,
    }));
    vi.stubGlobal('window', { omni: { saveTextFile } });
    const outcome = await exportSession(store, sessionId);
    expect(outcome.ok).toBe(true);
    expect(outcome.file).toMatch(/^omni-chat-\d{8}-\d{4}\.md$/);
    expect(saveTextFile.mock.calls[0]![0].content).toContain('Omni chat export');
  });
});
