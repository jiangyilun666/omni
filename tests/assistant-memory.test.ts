/**
 * Chat memory commands: “记住：…” stores a real shared memory (audited, no task),
 * “还记得关于…吗” recalls matches, and the “你记得什么” status now lists real entries.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { memoryCommandOf, routeMessage } from '../src/core/chat/router';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });
const lastReply = (store: OmniStore) => [...store.state.messages].reverse().find((message) => message.role === 'assistant');

describe('memory command routing', () => {
  it('recognises remember commands in Chinese and English', () => {
    expect(memoryCommandOf('记住：明天下午三点和 Ada 对齐发布')).toEqual({ kind: 'remember', content: '明天下午三点和 Ada 对齐发布' });
    expect(memoryCommandOf('记住 明天交周报')).toEqual({ kind: 'remember', content: '明天交周报' });
    expect(memoryCommandOf('请帮我记住：带伞')).toEqual({ kind: 'remember', content: '带伞' });
    expect(memoryCommandOf('Remember: release freeze on Thursday')).toEqual({ kind: 'remember', content: 'release freeze on Thursday' });
    // An explicit memory command wins over the help index.
    expect(routeMessage('记住：打开微信怎么用').kind).toBe('remember');
    // “记住了什么” is a question, not a remember command.
    expect(memoryCommandOf('记住了什么')).toBeNull();
    expect(routeMessage('记住了什么').kind).toBe('status');
  });

  it('recognises recall questions with a topic', () => {
    expect(memoryCommandOf('你还记得关于发布的事吗')).toEqual({ kind: 'recall', query: '发布' });
    expect(memoryCommandOf('do you remember about release?')).toEqual({ kind: 'recall', query: 'release' });
    expect(memoryCommandOf('回忆一下')).toEqual({ kind: 'recall', query: '' });
    expect(memoryCommandOf('为什么需要审批')).toBeNull();
  });
});

describe('chat memory through the store', () => {
  it('“记住：…” writes a real shared memory with an audit entry and no task', () => {
    const store = makeStore();
    store.setLocale('zh');
    const before = store.state.memories.length;
    const tasksBefore = store.state.tasks.length;
    store.sendPrompt('记住：明天下午三点和 Ada 对齐发布');
    const reply = lastReply(store);
    expect(reply?.meta).toBe('notice');
    expect(reply?.content).toContain('记住了');
    expect(reply?.content).toContain('明天下午三点和 Ada 对齐发布');
    expect(store.state.memories.length).toBe(before + 1);
    const memory = store.state.memories[0]!;
    expect(memory).toMatchObject({
      content: '明天下午三点和 Ada 对齐发布',
      source: '你 · 对话',
      trustLevel: 'trusted',
      tags: ['chat'],
      privacyZone: 'work',
    });
    expect(store.state.audit.some((event) => event.action === 'memory.write' && event.resource === memory.id && event.result === 'success')).toBe(true);
    expect(store.state.tasks.length).toBe(tasksBefore);
    expect((reply?.actions ?? []).some((action) => action.kind === 'route' && action.id === 'memory')).toBe(true);
  });

  it('does not duplicate an identical memory and asks when the content is empty', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.sendPrompt('记住：每周五 16:00 前提交发布清单');
    const count = store.state.memories.length;
    store.sendPrompt('记住：每周五 16:00 前提交发布清单');
    expect(lastReply(store)?.content).toContain('已经记住了');
    expect(store.state.memories.length).toBe(count);
    store.sendPrompt('记住：');
    expect(lastReply(store)?.content).toContain('要记住什么');
    expect(store.state.memories.length).toBe(count);
    store.sendPrompt(`记住：${'长'.repeat(501)}`);
    expect(lastReply(store)?.content).toContain('太长');
    expect(store.state.memories.length).toBe(count);
  });

  it('recalls matching memories, says when nothing matches, and lists on an empty recall', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.sendPrompt('记住：明天下午三点和 Ada 对齐发布');
    store.sendPrompt('你还记得关于发布的事吗');
    let reply = lastReply(store);
    expect(reply?.content).toContain('关于“发布”的记忆');
    expect(reply?.content).toContain('明天下午三点和 Ada 对齐发布');
    expect((reply?.actions ?? []).some((action) => action.id === 'memory')).toBe(true);

    store.sendPrompt('你还记得关于 nonexistentxyz 的事吗');
    reply = lastReply(store);
    expect(reply?.content).toContain('还没有关于');

    store.sendPrompt('回忆一下');
    reply = lastReply(store);
    expect(reply?.content).toContain('我记得这些');
    expect(reply?.content).toContain('共');
  });

  it('“你记得什么” now lists real entries and links to Memory', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.sendPrompt('你记得什么');
    const reply = lastReply(store);
    expect(reply?.meta).toBe('status');
    expect(reply?.content).toContain(`记忆库里有 ${store.state.memories.length} 条记忆`);
    expect(reply?.content).toContain('• ');
    expect((reply?.actions ?? []).some((action) => action.kind === 'route' && action.id === 'memory')).toBe(true);
  });

  it('stores English remember commands and keeps the help index reachable elsewhere', () => {
    const store = makeStore();
    store.sendPrompt('Remember: release freeze on Thursday');
    const reply = lastReply(store);
    expect(reply?.content).toContain('Remembered');
    expect(store.state.memories[0]?.content).toBe('release freeze on Thursday');
    expect(store.state.memories[0]?.source).toBe('You · chat');
    // “打开微信” alone is still the help action, not a memory.
    store.sendPrompt('打开微信');
    expect(lastReply(store)?.meta).toBe('help');
  });
});
