/**
 * Pronoun follow-ups: “它呢 / 那这个呢 / what about it?” resolves the last task or
 * approval referenced in the conversation and reuses the grounded explain answer.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { followUpOf, routeMessage } from '../src/core/chat/router';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });
const lastReply = (store: OmniStore) => [...store.state.messages].reverse().find((message) => message.role === 'assistant');

describe('follow-up routing', () => {
  it('recognises short pronoun questions in Chinese and English', () => {
    for (const text of ['它呢', '它怎么样了？', '那这个呢', '这个审批呢', '刚才那个任务呢', '它的状态如何', 'what about it?', 'how is it going?', 'what happened to it']) {
      expect(followUpOf(text), text).toEqual({ kind: 'followUp' });
    }
    expect(routeMessage('它呢').kind).toBe('followUp');
    expect(routeMessage('那这个呢？').kind).toBe('followUp');
  });

  it('never steals real requests or explicit questions', () => {
    expect(followUpOf('给张三发 QQ 消息：今晚加班')).toBeNull();
    expect(followUpOf('这个任务为什么需要审批？')).toBeNull();
    expect(routeMessage('这个任务为什么需要审批？').kind).toBe('explain');
    expect(routeMessage('继续').kind).toBe('command');
    expect(routeMessage('它为什么没发出去？').kind).not.toBe('followUp');
    expect(routeMessage('看看 acme/omni-web 的 issue').kind).toBe('task');
  });
});

describe('follow-up answers', () => {
  it('resolves the task referenced by the last reply (e.g. after “找一下收件箱”)', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.newSession();
    store.sendPrompt('找一下收件箱');
    expect(lastReply(store)?.taskIds).toContain('task-0002');
    store.sendPrompt('它呢');
    const reply = lastReply(store);
    expect(reply?.meta).toBe('notice');
    expect(reply?.content).toContain('关于你最近的任务');
    expect(reply?.content).toContain('高风险');
    expect(reply?.content).toContain('审批');
    expect(reply?.taskIds).toContain('task-0002');
  });

  it('resolves the task behind an approval referenced by a briefing', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.newSession();
    store.sendPrompt('今日简报');
    store.sendPrompt('那这个呢');
    const reply = lastReply(store);
    expect(reply?.content).toContain('审批');
    expect(reply?.approvalIds).toContain('appr-0001');
  });

  it('falls back to the latest task in the session (e.g. one waiting for an answer)', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.newSession();
    store.sendPrompt('给张三发 QQ 图片');
    store.tick(Date.now() + 1000);
    store.sendPrompt('它呢');
    const reply = lastReply(store);
    expect(reply?.content).toContain('等你补充信息');
    expect(reply?.content).toContain('图片地址');
    expect(reply?.taskIds?.length).toBe(1);
  });

  it('answers honestly when nothing has been referenced yet', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.newSession();
    store.sendPrompt('它呢');
    const reply = lastReply(store);
    expect(reply?.content).toContain('还没有可追问的对象');
  });

  it('works in English', () => {
    const store = makeStore();
    store.setLocale('en');
    store.newSession();
    store.sendPrompt('list issues acme/omni-web');
    store.tick(Date.now() + 1000);
    store.sendPrompt('what about it?');
    const reply = lastReply(store);
    expect(reply?.content).toContain('About your latest task');
  });
});
