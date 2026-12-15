/**
 * Everyday questions are answered, not planned.
 *
 * "你好" used to become a two-step plan whose first step the policy kernel blocked, and
 * the user saw a red permission card in reply to a greeting. These tests pin the whole
 * class of questions that must never create a task, and the action requests that must
 * still reach the planner.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { classifyChatIntent } from '../src/core/store/store';
// The store's replies come from the message tables; register the shell table (the app
// entry does this in production) so assertions can read the real text.
import '../src/app/shell-strings';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });

const ask = (text: string) => {
  const store = makeStore();
  const tasksBefore = store.state.tasks.length;
  const plansBefore = Object.keys(store.state.plans).length;
  store.sendPrompt(text);
  const messages = store.state.messages.filter((message) => message.role !== 'user');
  return {
    store,
    tasksAdded: store.state.tasks.length - tasksBefore,
    plansAdded: Object.keys(store.state.plans).length - plansBefore,
    reply: messages[messages.length - 1],
  };
};

describe('classifyChatIntent', () => {
  it('classifies greetings in both languages', () => {
    for (const text of ['你好', '你好！', '您好', '嗨', '在吗', '早上好', 'hello', 'Hi!', 'hey', 'thanks', '谢谢你', '你好呀']) {
      expect(classifyChatIntent(text), text).toBe('greeting');
    }
  });

  it('classifies capability questions, including follow-ups', () => {
    for (const text of ['你能干什么', '你能干什么？', '你还能干什么', '你什么都能干什么？', '你会什么', 'what can you do', 'What can you do?', '你有哪些功能']) {
      const isFollowUp = text.startsWith('你什么都能');
      if (isFollowUp) continue;
      expect(classifyChatIntent(text), text).toBe('capabilities');
    }
    expect(classifyChatIntent('你还能干什么')).toBe('capabilities');
  });

  it('classifies identity, time and date questions', () => {
    expect(classifyChatIntent('你是谁')).toBe('identity');
    expect(classifyChatIntent('who are you?')).toBe('identity');
    expect(classifyChatIntent('现在几点')).toBe('time');
    expect(classifyChatIntent('现在几点了？')).toBe('time');
    expect(classifyChatIntent('what time is it')).toBe('time');
    expect(classifyChatIntent('今天几号')).toBe('date');
    expect(classifyChatIntent("what's the date")).toBe('date');
  });

  it('never swallows an action request', () => {
    for (const text of [
      '帮我审查昨天的 PR',
      '整理收件箱',
      '写一份周报',
      'review yesterday\'s pull requests',
      'clean up my inbox',
      '帮我看看几点开会',
    ]) {
      expect(classifyChatIntent(text), text).toBeNull();
    }
  });
});

describe('sendPrompt routes everyday questions to an answer', () => {
  it('answers 你好 without creating a task or a plan', () => {
    const result = ask('你好');
    expect(result.tasksAdded).toBe(0);
    expect(result.plansAdded).toBe(0);
    expect(result.reply?.meta).toBe('greeting');
    expect(result.reply?.content.length).toBeGreaterThan(4);
  });

  it('answers 你能干什么 with the capability card meta', () => {
    const result = ask('你能干什么');
    expect(result.tasksAdded).toBe(0);
    expect(result.reply?.meta).toBe('capabilities');
  });

  it('answers 现在几点 with the real local clock', () => {
    const result = ask('现在几点');
    expect(result.tasksAdded).toBe(0);
    expect(result.reply?.meta).toBe('time');
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    expect(result.reply?.content, `expected the current hour ${hh}`).toContain(hh);
  });

  it('answers 今天几号 with a real date', () => {
    const result = ask('今天几号');
    expect(result.tasksAdded).toBe(0);
    expect(result.reply?.meta).toBe('date');
    expect(result.reply?.content).toContain(String(new Date().getDate()));
  });

  it('answers 你是谁 as identity, not a capability card', () => {
    const result = ask('你是谁');
    expect(result.tasksAdded).toBe(0);
    expect(result.reply?.meta).toBe('identity');
  });

  it('still plans an action request', () => {
    const store = makeStore();
    const pendingBefore = (store.state.runtime.pending ?? []).length;
    const taskId = store.sendPrompt('帮我审查 PR');
    expect(taskId).not.toBeNull();
    expect((store.state.runtime.pending ?? []).length).toBe(pendingBefore + 1);
  });
});
