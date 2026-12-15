/**
 * On-device assistant answers: grounded briefing, next-step suggestions, explanations
 * ("why") and local search — all computed from real store state with no model, and
 * routed deterministically so they never become tasks.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { localAssistantOf, routeMessage } from '../src/core/chat/router';
import { buildDigest } from '../src/core/chat/digest';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });

function lastReply(store: OmniStore) {
  return [...store.state.messages].reverse().find((message) => message.role === 'assistant');
}

describe('local assistant routing', () => {
  it('routes briefing, next-step, explain and find phrases', () => {
    expect(routeMessage('今日简报')).toEqual({ kind: 'briefing' });
    expect(routeMessage('给我一份工作概览')).toEqual({ kind: 'briefing' });
    expect(routeMessage('daily brief')).toEqual({ kind: 'briefing' });
    expect(routeMessage('下一步该做什么')).toEqual({ kind: 'nextStep' });
    expect(routeMessage('接下来做什么？')).toEqual({ kind: 'nextStep' });
    expect(routeMessage('what should I do next?')).toEqual({ kind: 'nextStep' });
    expect(routeMessage('为什么需要审批？').kind).toBe('explain');
    expect(routeMessage('为什么这条消息没发出去？').kind).toBe('explain');
    expect(routeMessage('why is it stuck?').kind).toBe('explain');
    expect(routeMessage('这个任务怎么样了？').kind).toBe('explain');
    expect(routeMessage('找一下收件箱')).toEqual({ kind: 'find', query: '收件箱' });
    expect(routeMessage('帮我搜一下 PR 的记录')).toEqual({ kind: 'find', query: 'PR' });
    expect(routeMessage('find Ada')).toEqual({ kind: 'find', query: 'Ada' });
    expect(routeMessage('找一下')).toEqual({ kind: 'find', query: '' });
  });

  it('never turns a real work order or unrelated question into a local answer', () => {
    expect(localAssistantOf('写一份今日简报')).toBeNull();
    expect(localAssistantOf('生成下周的每日简报')).toBeNull();
    expect(localAssistantOf('为什么天空是蓝的')).toBeNull();
    expect(routeMessage('为什么天空是蓝的').kind).toBe('question');
    expect(routeMessage('给张三发 QQ 消息：今晚加班').kind).toBe('task');
    expect(routeMessage('帮我审查昨天的 PR').kind).toBe('task');
    expect(routeMessage('我的任务有哪些').kind).toBe('status');
    expect(routeMessage('打开微信').kind).toBe('help');
  });
});

describe('grounded assistant answers', () => {
  it('briefing aggregates real state and offers action chips', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.sendPrompt('今日简报');
    const reply = lastReply(store);
    expect(reply?.meta).toBe('digest');
    expect(reply?.content).toContain('工作简报');
    expect(reply?.content).toContain('待审批');
    expect(reply?.content).toContain('真实连接：无');
    expect(reply?.content).toContain('仅演示');
    expect(reply?.content).toContain('GitHub');
    expect(reply?.content).toContain('还没有加密备份');
    expect(reply?.content).toContain('建议下一步');
    expect(reply?.approvalIds).toContain('appr-0001');
    const chipIds = (reply?.actions ?? []).map((action) => `${action.kind}:${action.id}`);
    expect(chipIds).toContain('panel:approvals');
    expect(chipIds).toContain('panel:credentials');
    expect(chipIds).toContain('panel:settings:backup');
    // No task was created for the briefing itself.
    expect(store.state.tasks.length).toBe(2);
  });

  it('digest rows expose real state for the briefing card', () => {
    const store = makeStore();
    store.setLocale('zh');
    const t = (key: string, params?: Record<string, string | number>) => store.t(key, params);
    const data = buildDigest(store.state, t);
    expect(data.title).toContain('工作简报');
    expect(data.plain).toContain('等你处理');
    expect(data.rows.map((row) => row.id)).toEqual(['running', 'waiting', 'failed', 'connections', 'backup']);
    const byId = Object.fromEntries(data.rows.map((row) => [row.id, row]));
    expect(byId.running?.value).toContain('整理收件箱');
    expect(byId.waiting?.value).toContain('审批 1');
    expect(byId.failed?.value).toBe('无');
    expect(byId.connections?.value).toContain('真实：无');
    expect(byId.connections?.value).toContain('GitHub');
    expect(byId.backup?.value).toContain('还没有加密备份');
    expect(byId.backup?.tone).toBe('warn');
    expect(byId.running?.action).toMatchObject({ kind: 'task', labelKey: 'chat.digest.openTask' });
    expect(byId.running?.action?.ref).toBe('task-0002');
    expect(byId.waiting?.action).toEqual({ kind: 'approvals', labelKey: 'chat.digest.reviewApprovals', ref: 'appr-0001' });
    expect(byId.failed?.action).toBeUndefined();
    expect(byId.connections?.action).toMatchObject({ kind: 'credentials', ref: 'github' });
    expect(byId.backup?.action).toEqual({ kind: 'backup', labelKey: 'chat.digest.makeBackup' });
    expect(data.next).toContain('待审批');
    expect(data.approvalIds).toContain('appr-0001');
    expect(data.flags).toMatchObject({ pendingApprovals: 1, missingConnections: true, noBackup: true });
  });

  it('next-step prioritises pending approvals, missing connections and backups', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.sendPrompt('下一步该做什么');
    const reply = lastReply(store);
    expect(reply?.meta).toBe('notice');
    expect(reply?.content).toContain('我建议的下一步');
    expect(reply?.content).toContain('待审批');
    expect(reply?.content).toContain('先看');
    expect(reply?.content).toContain('还没真实连接');
    expect(reply?.content).toContain('还没有加密备份');
    expect(reply?.approvalIds).toContain('appr-0001');
    const chipIds = (reply?.actions ?? []).map((action) => `${action.kind}:${action.id}`);
    expect(chipIds).toEqual(expect.arrayContaining(['panel:approvals', 'panel:credentials', 'panel:settings:backup']));
  });

  it('capabilities answer now includes live state and example questions', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.sendPrompt('你能干什么');
    const reply = lastReply(store);
    expect(reply?.meta).toBe('capabilities');
    expect(reply?.content).toContain('真实连接');
    expect(reply?.content).toContain('待审批');
    expect(reply?.content).toContain('今日简报');
    expect(reply?.content).toContain('下一步该做什么');
  });

  it('explains a pending approval with its action, step, risk and links', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.connectService('qq', 'QQ · 示例', ['qq:send']);
    store.sendPrompt('给张三发 QQ 消息：今晚加班', 'agent-maya');
    store.tick(Date.now() + 1000);
    store.tick(Date.now() + 2000);
    const task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.status).toBe('awaitingApproval');
    store.newSession();
    store.sendPrompt('为什么需要审批？');
    const reply = lastReply(store);
    expect(reply?.meta).toBe('notice');
    expect(reply?.content).toContain('第 2 步');
    expect(reply?.content).toContain('高风险');
    expect(reply?.content).toContain('QQ');
    expect(reply?.content).toContain('还没有执行');
    expect(reply?.approvalIds?.length).toBe(1);
    expect((reply?.actions ?? []).some((action) => action.id === 'approvals')).toBe(true);
  });

  it('explains a policy-blocked task (CONN_NOT_CONNECTED) and points at credentials', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.sendPrompt('给张三发 QQ 消息：今晚加班', 'agent-maya');
    store.tick(Date.now() + 1000);
    store.tick(Date.now() + 2000);
    const task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.status).toBe('cancelled');
    expect(task?.cancelReason).toBe('CONN_NOT_CONNECTED');
    store.sendPrompt('为什么这条消息没发出去？');
    const reply = lastReply(store);
    expect(reply?.content).toContain('策略内核');
    expect(reply?.content).toContain('CONN_NOT_CONNECTED');
    expect(reply?.content).toContain('没有连接真实凭证');
    expect((reply?.actions ?? []).some((action) => action.id === 'credentials')).toBe(true);
  });

  it('explains an awaiting-input task with its open questions', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.connectService('qq', 'QQ · 示例', ['qq:send']);
    store.sendPrompt('给张三发 QQ 图片', 'agent-maya');
    store.tick(Date.now() + 1000);
    store.sendPrompt('这个任务怎么样了？');
    const reply = lastReply(store);
    expect(reply?.content).toContain('等你补充信息');
    expect(reply?.content).toContain('图片地址');
    expect(reply?.taskIds?.length).toBe(1);
  });

  it('answers local find with real matches, an empty message and an honest ask', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.sendPrompt('找一下收件箱');
    let reply = lastReply(store);
    expect(reply?.content).toContain('在本地找到');
    expect(reply?.content).toContain('整理本周的收件箱');
    expect(reply?.content).toContain('整理收件箱');
    expect(reply?.taskIds).toContain('task-0002');
    expect((reply?.actions ?? []).some((action) => action.id === 'open-search')).toBe(true);

    store.sendPrompt('找一下不存在的词汇xyz');
    reply = lastReply(store);
    expect(reply?.content).toContain('没有找到');
    expect((reply?.actions ?? []).some((action) => action.id === 'open-search')).toBe(true);

    store.sendPrompt('找一下');
    reply = lastReply(store);
    expect(reply?.content).toContain('要搜什么');
  });

  it('says honestly when there is no task to explain', () => {
    const store = makeStore();
    store.setLocale('zh');
    store.state.tasks = [];
    store.sendPrompt('为什么需要审批？');
    const reply = lastReply(store);
    expect(reply?.content).toContain('还没有任务');
  });
});
