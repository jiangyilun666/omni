/**
 * Session export: a pure Markdown projection of one conversation (messages + its tasks
 * and approvals), localized headings, bounded message size, honest empty/missing cases.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { buildSessionExport } from '../src/core/chat/export';
import type { Message } from '../src/core/types';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });
const tOf = (store: OmniStore) => (key: string, params?: Record<string, string | number>) => store.t(key, params);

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
