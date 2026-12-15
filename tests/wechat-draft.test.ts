/**
 * WeChat draft helper: Omni cannot send through WeChat automatically, so it copies the
 * text to the clipboard and opens WeChat — the user picks the contact and presses send.
 * Missing recipient/text is asked, never defaulted; nothing is ever marked as sent.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { parseWechatCommand } from '../src/core/engine/intents';
import { routeMessage } from '../src/core/chat/router';
import '../src/features/chat/strings';
import '../src/app/shell-strings';

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function makeStore(handlers: { writeClipboard?: (text: string) => Promise<boolean>; openApp?: (app: 'wechat' | 'qq') => Promise<boolean> } = {}) {
  return new OmniStore({
    persist: false,
    shellCommands: {
      minimize: () => false,
      ...(handlers.writeClipboard ? { writeClipboard: handlers.writeClipboard } : {}),
      ...(handlers.openApp ? { openApp: handlers.openApp } : {}),
    },
  });
}

async function run(store: OmniStore, prompt: string) {
  store.sendPrompt(prompt, 'agent-ada');
  store.tick(Date.now() + 1000);
  await flush();
  store.tick(Date.now() + 2000);
  for (let index = 0; index < 20; index += 1) {
    await flush();
    store.tick(Date.now() + 5000 + index * 2000);
  }
  return store.state.tasks[store.state.tasks.length - 1];
}

describe('parseWechatCommand', () => {
  it('extracts recipient and draft text from Chinese and English forms', () => {
    expect(parseWechatCommand('给张经理发微信消息：今晚聚餐')).toEqual({ target: '张经理', message: '今晚聚餐' });
    expect(parseWechatCommand('用微信给李四发消息：明天见')).toEqual({ target: '李四', message: '明天见' });
    expect(parseWechatCommand('发微信消息给王五：收到')).toEqual({ target: '王五', message: '收到' });
    expect(parseWechatCommand('send Alice a WeChat message: running late')).toEqual({ target: 'Alice', message: 'running late' });
  });

  it('parses partial commands without inventing defaults', () => {
    expect(parseWechatCommand('给张经理发微信消息')).toEqual({ target: '张经理' });
    expect(parseWechatCommand('发微信消息：今晚聚餐')).toEqual({ message: '今晚聚餐' });
    expect(parseWechatCommand('随便说句话')).toEqual({});
  });

  it('the phrase routes to the wechatDraft intent rather than a help entry', () => {
    const store = makeStore();
    store.sendPrompt('给张经理发微信消息：今晚聚餐', 'agent-ada');
    store.tick(Date.now() + 1000);
    const task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.intentId).toBe('wechatDraft');
    expect(routeMessage('给张经理发微信消息：今晚聚餐').kind).toBe('task');
    expect(routeMessage('打开微信').kind).toBe('help');
  });
});

describe('WeChat draft through the store', () => {
  it('copies the exact text, opens WeChat, and says the user must press send', async () => {
    const copied: string[] = [];
    const opened: string[] = [];
    const store = makeStore({
      writeClipboard: async (text) => {
        copied.push(text);
        return true;
      },
      openApp: async (app) => {
        opened.push(app);
        return true;
      },
    });
    store.setLocale('zh');
    const task = await run(store, '给张经理发微信消息：今晚聚餐');
    expect(task?.intentId).toBe('wechatDraft');
    expect(task?.status).toBe('succeeded');
    expect(copied).toEqual(['今晚聚餐']);
    expect(opened).toEqual(['wechat']);
    const draftOutput = task?.steps[0]?.output as { data?: Record<string, unknown> } | undefined;
    const openOutput = task?.steps[1]?.output as { data?: Record<string, unknown> } | undefined;
    expect(draftOutput?.data).toMatchObject({ target: '张经理', message: '今晚聚餐', copied: true, sent: false });
    expect(openOutput?.data).toMatchObject({ opened: true, copied: true, sent: false });
    const notice = [...store.state.messages].reverse().find((message) => message.role === 'assistant');
    expect(notice?.content).toContain('张经理');
    expect(notice?.content).toContain('不会代你按下发送');
    // Nothing in the flow claims the message was sent.
    expect(JSON.stringify(task?.steps ?? [])).not.toContain('"sent":true');
  });

  it('without a desktop bridge it says so instead of pretending to copy', async () => {
    const store = makeStore();
    store.setLocale('zh');
    const task = await run(store, '给张经理发微信消息：今晚聚餐');
    expect(task?.status).toBe('succeeded');
    const draftOutput = task?.steps[0]?.output as { data?: Record<string, unknown> } | undefined;
    expect(draftOutput?.data).toMatchObject({ copied: false, sent: false });
    const notice = [...store.state.messages].reverse().find((message) => message.role === 'assistant');
    expect(notice?.content).toContain('桌面版');
  });

  it('asks for the missing draft text before planning, then uses exactly the supplied details', async () => {
    const copied: string[] = [];
    const store = makeStore({
      writeClipboard: async (text) => {
        copied.push(text);
        return true;
      },
      openApp: async () => true,
    });
    store.setLocale('zh');
    const taskId = store.sendPrompt('给张经理发微信消息', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    const waiting = store.state.tasks.find((entry) => entry.id === taskId);
    expect(waiting?.status).toBe('awaitingInput');
    expect(waiting?.questions?.map((question) => question.text)).toEqual(['要发送的消息内容是什么？']);
    expect(store.answerClarification(taskId, ['今晚聚餐'])).toBe(true);
    const planned = store.state.tasks.find((entry) => entry.id === taskId);
    expect(planned?.steps[0]?.input).toMatchObject({ target: '张经理', message: '今晚聚餐' });
    expect(planned?.steps[1]?.input).toMatchObject({ target: '张经理' });
    for (let index = 0; index < 20; index += 1) {
      await flush();
      store.tick(Date.now() + 5000 + index * 2000);
    }
    expect(copied).toEqual(['今晚聚餐']);
  });

  it('asks for the contact when only the text was given', async () => {
    const store = makeStore({ writeClipboard: async () => true, openApp: async () => true });
    store.setLocale('zh');
    const taskId = store.sendPrompt('发微信消息：今晚聚餐', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    const waiting = store.state.tasks.find((entry) => entry.id === taskId);
    expect(waiting?.status).toBe('awaitingInput');
    expect(waiting?.questions?.map((question) => question.text)).toEqual(['要发给哪位微信联系人？']);
    expect(store.answerClarification(taskId, ['李四'])).toBe(true);
    const planned = store.state.tasks.find((entry) => entry.id === taskId);
    expect(planned?.steps[0]?.input).toMatchObject({ target: '李四', message: '今晚聚餐' });
  });
});
