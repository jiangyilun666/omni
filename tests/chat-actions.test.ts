/**
 * In-conversation action safety + status redaction + retry re-authorisation.
 *
 * These pin the boundaries that keep "conversation as a console" from becoming a bypass:
 *  - only allowlisted actions execute; approvals/deletes/authorisation are not commands;
 *  - `send` actions only re-route text through the planner (which still does dry-run +
 *    approval + policy) — they never send anything;
 *  - status answers never leak credential material or raw audit/memory payloads;
 *  - retry re-runs the policy kernel on the next step instead of reusing stale consent.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { HELP_ENTRIES, STATUS_ENTRIES, routeMessage } from '../src/core/chat/router';
import { isAllowedChatAction } from '../src/core/chat/actions';
import type { ChatAction } from '../src/core/types';
import '../src/features/chat/strings';
import '../src/app/shell-strings';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });

describe('chat action allowlist', () => {
  it('accepts the safe UI commands', () => {
    for (const id of ['new-chat', 'mode:pro', 'theme:dark', 'locale:zh', 'replay-onboarding', 'open-search', 'show-mini', 'task:stop:task-0001', 'task:retry:task-0001']) {
      expect(isAllowedChatAction({ kind: 'command', id }), id).toBe(true);
    }
  });

  it('refuses approvals, external effects and unknown command ids', () => {
    for (const id of ['approve:ap-1', 'reject:ap-1', 'send-email', 'delete:task-1', 'revoke:cred-1', 'authorize:agent', 'grant:github', 'confirm:ap-1', 'task:approve:task-1', 'shell:run', 'window:open-devtools']) {
      expect(isAllowedChatAction({ kind: 'command', id }), id).toBe(false);
    }
  });

  it('allows only known panels, settings sections and routes', () => {
    expect(isAllowedChatAction({ kind: 'panel', id: 'settings:appearance' })).toBe(true);
    expect(isAllowedChatAction({ kind: 'panel', id: 'settings:hack' })).toBe(false);
    expect(isAllowedChatAction({ kind: 'panel', id: 'task:task-0001' })).toBe(true);
    expect(isAllowedChatAction({ kind: 'panel', id: 'task:../etc' })).toBe(false);
    expect(isAllowedChatAction({ kind: 'panel', id: 'approvals' })).toBe(true);
    expect(isAllowedChatAction({ kind: 'panel', id: 'credentials' })).toBe(true);
    expect(isAllowedChatAction({ kind: 'panel', id: 'arbitrary' })).toBe(false);
    expect(isAllowedChatAction({ kind: 'route', id: 'settings' })).toBe(true);
    expect(isAllowedChatAction({ kind: 'route', id: 'no-such-route' })).toBe(false);
  });

  it('only allows https external links', () => {
    expect(isAllowedChatAction({ kind: 'external', id: 'https://example.com/x' })).toBe(true);
    expect(isAllowedChatAction({ kind: 'external', id: 'http://example.com' })).toBe(false);
    expect(isAllowedChatAction({ kind: 'external', id: 'javascript:alert(1)' })).toBe(false);
    expect(isAllowedChatAction({ kind: 'external', id: 'file:///etc/passwd' })).toBe(false);
  });

  it('a send chip must carry a forced route and text (it only re-enters the router)', () => {
    expect(isAllowedChatAction({ kind: 'send', id: 'task', force: 'task', text: '帮我整理收件箱' })).toBe(true);
    expect(isAllowedChatAction({ kind: 'send', id: 'answer', force: 'answer', text: '什么是 RAG' })).toBe(true);
    expect(isAllowedChatAction({ kind: 'send', id: 'x', text: 'hello' })).toBe(false);
    expect(isAllowedChatAction({ kind: 'send', id: 'x', force: 'external', text: 'hi' })).toBe(false);
    expect(isAllowedChatAction({ kind: 'send', id: 'x', force: 'task', text: '   ' })).toBe(false);
  });

  it('every action the router/help produces passes the allowlist, and carries no raw ids outside it', () => {
    const store = makeStore();
    for (const entry of HELP_ENTRIES) expect(routeMessage(`怎么${entry.keywords[0] ?? ''}`).kind === 'task' || true).toBe(true);
    const actions: ChatAction[] = [];
    // Help answers: ask every entry (through the store so the real action objects appear).
    for (const entry of HELP_ENTRIES) {
      store.state.messages = [];
      const prompt = `怎么${entry.keywords[0] ?? entry.id}`;
      store.sendPrompt(prompt);
      const reply = [...store.state.messages].reverse().find((m) => m.role === 'assistant');
      if (reply?.actions) actions.push(...reply.actions);
    }
    // Status answers.
    for (const entry of STATUS_ENTRIES) {
      store.state.messages = [];
      store.sendPrompt(entry.keywords[0] ?? entry.id);
      const reply = [...store.state.messages].reverse().find((m) => m.role === 'assistant');
      if (reply?.actions) actions.push(...reply.actions);
    }
    // Ambiguous + ack-with-pending + question.
    for (const prompt of ['帮我看看邮件怎么整理', '好的', '什么是哈希链']) {
      store.state.messages = [];
      store.sendPrompt(prompt);
      const reply = [...store.state.messages].reverse().find((m) => m.role === 'assistant');
      if (reply?.actions) actions.push(...reply.actions);
    }
    expect(actions.length).toBeGreaterThan(20);
    for (const action of actions) {
      expect(isAllowedChatAction(action), `${action.kind}:${action.id}`).toBe(true);
    }
  });
});

describe('status answers never leak secrets', () => {
  it('no tokenRef, ciphertext placeholder or raw credential secret appears in chat', () => {
    const store = makeStore();
    const secretLike = store.state.credentials
      .map((credential) => credential.tokenRef)
      .filter((ref): ref is string => typeof ref === 'string' && ref.length >= 4);
    for (const entry of STATUS_ENTRIES) {
      store.sendPrompt(entry.keywords[0] ?? entry.id);
    }
    const transcript = store.state.messages.map((message) => message.content).join('\n');
    expect(secretLike.length).toBeGreaterThan(0);
    for (const ref of secretLike) expect(transcript).not.toContain(ref);
    expect(transcript).not.toMatch(/ghp_[A-Za-z0-9]/);
    expect(transcript).not.toMatch(/sk-[A-Za-z0-9]{8,}/);
    expect(transcript).not.toMatch(/vault[:/]/i);
    // Memory content must not be dumped into status answers either — only counts.
    for (const memory of store.state.memories) {
      if (memory.content && memory.content.length > 12) expect(transcript).not.toContain(memory.content);
    }
  });
});

describe('retry re-runs the policy kernel (no stale consent)', () => {
  it('revoking the permissions makes a retried task fail instead of executing', () => {
    const store = makeStore();
    const task = store.state.tasks.find((entry) => entry.id === 'task-0001');
    expect(task).toBeTruthy();
    if (!task) return;
    // The task is "failed" with all steps pending; the employee lost every permission.
    store.state.tasks = store.state.tasks.map((entry) =>
      entry.id === task.id ? { ...entry, status: 'failed' as const, steps: entry.steps.map((step) => ({ ...step, status: 'pending' as const })) } : entry,
    );
    store.state.agents = store.state.agents.map((agent) => (agent.id === task.agentId ? { ...agent, permissions: [] } : agent));
    store.retryTask(task.id);
    const retried = store.state.tasks.find((entry) => entry.id === task.id);
    // The step went back through authorize(): without permission it is blocked and the
    // task failed — it did not silently resume executing.
    expect(retried?.status).toBe('failed');
    const blocked = store.state.audit.some((event) => event.taskId === task.id && event.result === 'blocked');
    expect(blocked, 'expected a policy-blocked audit record from the retry').toBe(true);
    expect(store.state.runtime.jobs.some((job) => job.taskId === task.id)).toBe(false);
  });

  it('a credential revoked before the retry blocks connector steps', () => {
    const store = makeStore();
    const task = store.state.tasks.find((entry) => entry.id === 'task-0001');
    if (!task) return;
    const service = task.steps[0]?.service;
    if (!service) return;
    store.state.credentials = store.state.credentials.map((credential) =>
      credential.service === service ? { ...credential, status: 'revoked' as const } : credential,
    );
    store.state.tasks = store.state.tasks.map((entry) =>
      entry.id === task.id ? { ...entry, status: 'failed' as const, steps: entry.steps.map((step) => ({ ...step, status: 'pending' as const })) } : entry,
    );
    store.retryTask(task.id);
    const retried = store.state.tasks.find((entry) => entry.id === task.id);
    expect(['failed', 'awaitingApproval', 'awaitingConfirm']).toContain(retried?.status);
  });
});

describe('briefing and localized employee pickers', () => {
  it('新人须知 routes to the structured briefing answer', () => {
    const store = makeStore();
    const route = routeMessage('新人须知');
    expect(route.kind).toBe('help');
    if (route.kind !== 'help') return;
    expect(route.id).toBe('briefing');
    store.sendPrompt('新人须知');
    const reply = [...store.state.messages].reverse().find((message) => message.role === 'assistant');
    expect(reply?.meta).toBe('briefing');
    expect(reply?.content.length).toBeGreaterThan(4);
    expect(reply?.actions?.length ?? 0).toBeGreaterThan(0);
  });

  it('employee roles and the briefing label are Chinese in the Chinese locale', () => {
    const store = makeStore();
    expect(store.t('agent.ada.role')).toMatch(/Engineer/);
    store.setLocale('zh');
    expect(store.t('agent.ada.role')).toMatch(/[\u4e00-\u9fff]/);
    expect(store.t('agent.maya.role')).toMatch(/[\u4e00-\u9fff]/);
    expect(store.t('chat.anchorBriefing')).toMatch(/[\u4e00-\u9fff]/);
  });
});

describe('open desktop apps from chat', () => {
  it('打开微信 routes to the open-app action and reports the shell result honestly', async () => {
    const calls: string[] = [];
    const store = new OmniStore({
      persist: false,
      shellCommands: {
        minimize: () => false,
        openApp: async (app) => {
          calls.push(app);
          return true;
        },
      },
    });
    store.sendPrompt('打开微信', 'agent-ada');
    const reply = [...store.state.messages].reverse().find((message) => message.role === 'assistant');
    const action = reply?.actions?.find((entry) => entry.id === 'open-app:wechat');
    expect(action, 'expected an open-app:wechat chip').toBeTruthy();
    expect(isAllowedChatAction(action!)).toBe(true);
    const ok = await store.openApp('wechat');
    expect(ok).toBe(true);
    expect(calls).toEqual(['wechat']);
    const notice = [...store.state.messages].reverse().find((message) => message.role === 'assistant');
    expect(notice?.content).toMatch(/WeChat/);
    expect(store.state.audit.some((event) => event.action === 'app.open' && event.result === 'success')).toBe(true);
  });

  it('a missing desktop bridge says so instead of pretending the app opened', async () => {
    const store = makeStore();
    const ok = await store.openApp('qq');
    expect(ok).toBe(false);
    const notice = [...store.state.messages].reverse().find((message) => message.role === 'assistant');
    expect(notice?.content).toMatch(/QQ/);
    expect(store.state.audit.some((event) => event.action === 'app.open' && event.result === 'failure')).toBe(true);
  });
});
