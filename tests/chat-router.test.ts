/**
 * The conversation router, pinned by whole categories of sentences.
 *
 * The user-reported regression was that everyday questions kept becoming task plans:
 * "你好" went to the planner, "你还能干什么" was not recognised, "现在几点" had no answer.
 * These tables cover each family the product promises to handle, and assert that real
 * work orders still reach the planner untouched.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import {
  HELP_ENTRIES,
  STATUS_ENTRIES,
  classifyChatIntent,
  routeMessage,
} from '../src/core/chat/router';
import { hasKey, translate } from '../src/core/i18n';
import '../src/features/chat/strings';
import '../src/app/shell-strings';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });

const lastReply = (store: OmniStore) =>
  [...store.state.messages].reverse().find((message) => message.role === 'assistant');

describe('small talk families', () => {
  const cases: [string, string][] = [
    ['你好', 'greeting'],
    ['您好', 'greeting'],
    ['嗨', 'greeting'],
    ['哈喽', 'greeting'],
    ['在吗', 'greeting'],
    ['在不在', 'greeting'],
    ['有人吗', 'greeting'],
    ['早上好', 'greeting'],
    ['下午好', 'greeting'],
    ['晚上好', 'greeting'],
    ['hello', 'greeting'],
    ['hi!', 'greeting'],
    ['谢谢', 'greeting'],
    ['多谢', 'greeting'],
    ['辛苦了', 'greeting'],
    ['thanks', 'greeting'],
    ['好的', 'ack'],
    ['收到', 'ack'],
    ['明白了', 'ack'],
    ['ok', 'ack'],
    ['你是谁', 'identity'],
    ['你叫什么', 'identity'],
    ['who are you', 'identity'],
    ['你能干什么', 'capabilities'],
    ['你还能干什么', 'capabilities'],
    ['你会什么', 'capabilities'],
    ['你有什么功能', 'capabilities'],
    ['what can you do', 'capabilities'],
    ['现在几点', 'time'],
    ['现在几点了？', 'time'],
    ['what time is it', 'time'],
    ['今天几号', 'date'],
    ['今天星期几', 'date'],
    ['what is the date', 'date'],
  ];
  for (const [text, family] of cases) {
    it(`routes "${text}" to ${family}`, () => {
      const route = routeMessage(text);
      const actual = route.kind === 'thanks' ? 'greeting' : route.kind;
      expect(actual).toBe(family);
    });
  }

  it('keeps the historical classifyChatIntent contract', () => {
    expect(classifyChatIntent('你好')).toBe('greeting');
    expect(classifyChatIntent('谢谢')).toBe('greeting');
    expect(classifyChatIntent('好的')).toBeNull();
    expect(classifyChatIntent('帮我审查 PR')).toBeNull();
  });
});

describe('product help index', () => {
  it('has a body string in both locales for every entry', () => {
    for (const entry of HELP_ENTRIES) {
      for (const locale of ['en', 'zh'] as const) {
        expect(hasKey(locale, `chat.help.${entry.id}.body`), `${entry.id} (${locale})`).toBe(true);
      }
    }
  });

  it('covers every promised help topic', () => {
    const missing = HELP_ENTRIES.filter((entry) => !hasKey('en', `chat.help.${entry.id}.body`) || !hasKey('zh', `chat.help.${entry.id}.body`));
    expect(missing).toEqual([]);
    expect(HELP_ENTRIES.length).toBeGreaterThanOrEqual(30);
  });

  for (const text of [
    '怎么切换主题',
    '怎么切换语言',
    '怎么切换模式',
    '怎么连接 GitHub',
    '怎么连接 Gmail',
    '怎么审批',
    '怎么撤销',
    '怎么备份',
    '怎么新建对话',
    '怎么查看任务',
    '怎么招聘员工',
    '怎么安装技能',
    '怎么查看记忆',
    '怎么创建 Flow',
    '怎么导出数据',
    '怎么重置工作区',
    '怎么重播引导',
    '怎么打开全局搜索',
    '怎么查看历史',
    '怎么唤起小窗',
    'how do I connect github',
    'how to switch themes',
  ]) {
    it(`answers "${text}" as product help`, () => {
      expect(routeMessage(text).kind).toBe('help');
    });
  }

  it('never matches help on a plain work order that happens to mention backup or search', () => {
    expect(routeMessage('Back up the workspace').kind).toBe('task');
    expect(routeMessage('Research the three vendors').kind).toBe('task');
  });
});

describe('status queries', () => {
  it('answers from real state without creating tasks', () => {
    const store = makeStore();
    const tasksBefore = store.state.tasks.length;
    const cases: [string, RegExp][] = [
      ['我的任务有哪些', /\d/],
      ['哪些任务在跑', /./],
      ['我的审批有几条', /./],
      ['我的员工在干什么', /\d/],
      ['我的连接状态', /\d/],
      ['我的记忆里有什么', /\d/],
      ['当前模式是什么', /mode|模式/i],
      ['当前语言是什么', /en|zh|语言|language/i],
      ['当前主题是什么', /light|dark|system|浅色|深色/i],
      ['我的版本是什么', /setting|设置/i],
      ['我的存储用了多少', /KB/i],
      ['我的审计有多少条', /\d/],
      ['我的备份在哪里', /./],
      ['我的日志在哪里', /./],
      ['上一个任务是什么', /./],
    ];
    for (const [text, pattern] of cases) {
      expect(routeMessage(text).kind, text).toBe('status');
      store.sendPrompt(text);
    }
    expect(store.state.tasks.length).toBe(tasksBefore);
    const replies = store.state.messages.filter((message) => message.role === 'assistant' && message.meta === 'status');
    expect(replies.length).toBe(cases.length);
    for (const reply of replies) {
      expect(reply.content.length).toBeGreaterThan(0);
      expect(reply.content).not.toMatch(/^chat\./);
    }
    // Every status id has a string in both locales.
    for (const entry of STATUS_ENTRIES) {
      for (const locale of ['en', 'zh'] as const) {
        const line = translate(locale, `chat.status.${entry.id}`, { n: 1, total: 1, succeeded: 1, failed: 0, running: 1 });
        expect(line, `${entry.id} (${locale})`).not.toBe('');
        expect(line, `${entry.id} (${locale})`).not.toBe(`chat.status.${entry.id}`);
      }
    }
  });

  it('echoes the real clock', () => {
    const store = makeStore();
    store.sendPrompt('现在几点');
    const reply = lastReply(store);
    const hh = String(new Date().getHours()).padStart(2, '0');
    expect(reply?.content).toContain(hh);
    expect(reply?.meta).toBe('time');
  });
});

describe('general questions answer honestly instead of planning', () => {
  for (const text of [
    '今天天气怎么样',
    '什么是哈希链',
    '解释一下什么是 RAG',
    '帮我写一首诗',
    '翻译成英文：你好世界',
    '为什么天空是蓝色的',
    'A 和 B 哪个好',
    '帮我算一下 1+1',
  ]) {
    it(`"${text}" does not create a task`, () => {
      const store = makeStore();
      const before = store.state.tasks.length;
      const pendingBefore = (store.state.runtime.pending ?? []).length;
      store.sendPrompt(text);
      expect(store.state.tasks.length).toBe(before);
      expect((store.state.runtime.pending ?? []).length).toBe(pendingBefore);
      const reply = lastReply(store);
      expect(reply?.meta).toBe('notice');
      expect(reply?.content).toContain('model');
      expect(reply?.actions?.[0]?.kind).toBe('panel');
    });
  }
});

describe('ambiguous sentences ask instead of guessing', () => {
  it('offers answer / delegate chips', () => {
    const store = makeStore();
    const before = store.state.tasks.length;
    store.sendPrompt('帮我看看邮件怎么整理');
    expect(store.state.tasks.length).toBe(before);
    const reply = lastReply(store);
    expect(reply?.actions?.map((action) => action.kind)).toEqual(['send', 'send']);
    expect(reply?.actions?.[0]?.force).toBe('answer');
    expect(reply?.actions?.[1]?.force).toBe('task');
  });

  it('choosing "delegate" runs the planner', () => {
    const store = makeStore();
    store.sendPrompt('帮我整理收件箱', undefined, 'task');
    expect((store.state.runtime.pending ?? []).length).toBeGreaterThan(0);
  });
});

describe('contextual commands', () => {
  it('stop echoes the plan being prepared and cancels it', () => {
    const store = makeStore();
    store.sendPrompt('帮我审查 PR');
    expect((store.state.runtime.pending ?? []).length).toBe(1);
    store.sendPrompt('停止');
    expect((store.state.runtime.pending ?? []).length).toBe(0);
    const reply = lastReply(store);
    expect(reply?.content).toContain('帮我审查 PR');
  });

  it('stop and retry say so when there is nothing to stop or retry', () => {
    const store = makeStore();
    store.sendPrompt('停止');
    expect(lastReply(store)?.content).toMatch(/nothing|没有/);
    store.sendPrompt('重试');
    expect(lastReply(store)?.content).toMatch(/nothing|没有/);
  });

  it('a bare "好的" never approves a pending approval', () => {
    const store = makeStore();
    const pending = store.state.approvals.filter((approval) => approval.status === 'pending' || approval.status === 'reviewing');
    const target = pending[0];
    expect(target).toBeTruthy();
    if (!target) return;
    store.sendPrompt('好的');
    const after = store.state.approvals.find((approval) => approval.id === target.id);
    expect(after?.status).toBe(target.status);
    const reply = lastReply(store);
    expect(reply?.approvalIds).toContain(target.id);
    expect(reply?.meta).toBe('notice');
  });

  it('an explicit approve call is still what actually decides', () => {
    const store = makeStore();
    const pending = store.state.approvals.filter((approval) => approval.status === 'pending' || approval.status === 'reviewing');
    const target = pending[0];
    if (!target) return;
    const result = store.approve(target.id);
    expect(result.ok).toBe(true);
    const after = store.state.approvals.find((approval) => approval.id === target.id);
    expect(after?.status).toBe('approved');
  });
});

describe('action requests still reach the planner', () => {
  for (const text of [
    '帮我审查 PR',
    '整理收件箱',
    'Review the pull requests in acme/omni-web',
    'Back up the workspace',
    'Research the three vendors',
  ]) {
    it(`"${text}" creates a task`, () => {
      const store = makeStore();
      const before = (store.state.runtime.pending ?? []).length;
      const id = store.sendPrompt(text);
      expect(id).not.toBeNull();
      expect((store.state.runtime.pending ?? []).length).toBe(before + 1);
    });
  }
});
