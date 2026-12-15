/**
 * Compound commands: “先 A，然后 B” becomes one task whose plan concatenates the two
 * intents' steps (each resolved/authorised from its own segment), with the normal
 * confirm/approval gates across all steps. Ambiguous or incomplete splits stay single
 * intents so no message body is ever cut at a connector word.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { GitHubConnector } from '../src/core/connectors/github';
import { OneBotConnector } from '../src/core/connectors/onebot';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { MOCK_GITHUB_TOKEN, startMockGitHub, type MockGitHub } from './helpers/mock-github';
import { MOCK_ONEBOT_TOKEN, startMockOneBot, type MockOneBot } from './helpers/mock-onebot';
import { deterministicProvider, splitCompoundPrompt } from '../src/core/engine/intents';
import { makePlan } from '../src/core/engine/planner';
import '../src/core/i18n/base';
import '../src/features/chat/strings';
import '../src/app/shell-strings';

let github: MockGitHub;
let onebot: MockOneBot;
const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

beforeAll(async () => {
  github = await startMockGitHub();
  onebot = await startMockOneBot();
});
afterAll(async () => {
  await github.close();
  await onebot.close();
});
beforeEach(() => {
  github.reset();
  onebot.reset();
});

function makeStore(connectors: ConnectorRegistry, baseUrl: string) {
  const secrets = new MemorySecretStore();
  const transport = new FetchTransport({ configuredBases: [baseUrl], ledger: new RequestLedger() });
  const store = new OmniStore({ persist: false, connectors, transport, secretStore: secrets, readSecret: (ref) => secrets.get(ref) });
  return store;
}

async function drive(store: OmniStore, prompt: string, agentId: string) {
  store.sendPrompt(prompt, agentId);
  store.tick(Date.now() + 1000);
  await flush();
  store.tick(Date.now() + 2000);
  await flush();
  for (let index = 0; index < 40; index += 1) {
    await flush();
    const task = store.state.tasks[store.state.tasks.length - 1];
    if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
    if (task?.status === 'awaitingApproval' || task?.status === 'inApproval') {
      const approval = store.state.approvals.find((entry) => entry.taskId === task.id && entry.status === 'pending');
      if (approval) store.approve(approval.id);
    }
    store.tick(Date.now() + 5000 + index * 2000);
  }
  return store.state.tasks[store.state.tasks.length - 1];
}

describe('splitCompoundPrompt', () => {
  it('splits complete two-intent commands in Chinese and English', () => {
    expect(splitCompoundPrompt('给张三发 QQ 消息：今晚加班，然后备份工作区')).toEqual([
      { intentId: 'sendQQMessage', text: '给张三发 QQ 消息：今晚加班' },
      { intentId: 'backupWorkspace', text: '备份工作区' },
    ]);
    expect(splitCompoundPrompt('看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71')).toEqual([
      { intentId: 'listIssues', text: '看看 acme/omni-web 的 issue' },
      { intentId: 'closeIssue', text: '关闭 acme/omni-web 的 issue 71' },
    ]);
    expect(splitCompoundPrompt('给张三发 QQ 消息：今晚加班，然后给爱丽丝发 QQ 消息：带伞')).toEqual([
      { intentId: 'sendQQMessage', text: '给张三发 QQ 消息：今晚加班' },
      { intentId: 'sendQQMessage', text: '给爱丽丝发 QQ 消息：带伞' },
    ]);
    expect(splitCompoundPrompt('给张三发 QQ 消息：hi；看看 acme/omni-web 的 issue')).toEqual([
      { intentId: 'sendQQMessage', text: '给张三发 QQ 消息：hi' },
      { intentId: 'listIssues', text: '看看 acme/omni-web 的 issue' },
    ]);
    expect(splitCompoundPrompt('review the pull requests, then backup the workspace')).toEqual([
      { intentId: 'reviewPr', text: 'review the pull requests' },
      { intentId: 'backupWorkspace', text: 'backup the workspace' },
    ]);
  });

  it('never splits a message body or a request with an incomplete/unknown segment', () => {
    expect(splitCompoundPrompt('给张三发 QQ 消息：今晚先吃饭然后看电影')).toBeNull();
    expect(splitCompoundPrompt('看看 acme/omni-web 的 issue，然后关闭它')).toBeNull();
    expect(splitCompoundPrompt('看看 issue，然后关闭 acme/omni-web 的 issue 71')).toBeNull();
    expect(splitCompoundPrompt('给张三发 QQ 消息：今晚加班')).toBeNull();
    expect(splitCompoundPrompt('给张三发 QQ 消息：a，然后给李四发 QQ 消息：b，然后备份工作区，然后看看 issue')).toBeNull();
  });
});

describe('compound plan', () => {
  it('concatenates steps from each segment, keeping each segment’s own parameters', () => {
    let counter = 0;
    const plan = makePlan('看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71', {
      agentId: 'agent-ada',
      provider: deterministicProvider,
      policy: {
        eStop: false,
        agent: { id: 'agent-ada', permissions: ['github.repo.read', 'github.issue.list', 'github.issue.close'] },
        rules: [],
        egressEnabled: { github: true },
        connectedServices: ['github'],
        allowedRoots: [],
        now: Date.now(),
      },
      now: Date.now(),
      idFactory: (prefix) => `${prefix}-${++counter}`,
    });
    expect(plan.intentId).toBe('compound');
    expect(plan.titleKey).toBe('intent.compound.title');
    expect(plan.rationale).toBe('compound:listIssues+closeIssue');
    expect(plan.steps.map((step) => step.action)).toEqual(['repo.read', 'issue.list', 'repo.read', 'issue.close']);
    expect(plan.steps.map((step) => step.intentId)).toEqual(['listIssues', 'listIssues', 'closeIssue', 'closeIssue']);
    expect(plan.steps[1]?.params).toMatchObject({ repo: 'acme/omni-web', state: 'open' });
    expect(plan.steps[3]?.params).toMatchObject({ repo: 'acme/omni-web', number: 71 });
    expect(plan.needsConfirm || plan.needsApproval).toBe(true);
    expect(plan.blocked).toBeNull();
  });
});

describe('compound tasks through the store', () => {
  it('lists then closes GitHub issues in one task, with the real calls in order', async () => {
    const store = makeStore(new ConnectorRegistry({ adapters: [new GitHubConnector()] }), github.baseUrl);
    store.setLocale('zh');
    const connected = await store.connectWithToken({
      service: 'github',
      name: 'GitHub · mock-user',
      scope: ['repo'],
      token: MOCK_GITHUB_TOKEN,
      baseUrl: github.baseUrl,
    });
    expect(connected.ok).toBe(true);
    github.requests.length = 0;
    const task = await drive(store, '看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71', 'agent-ada');
    expect(task?.intentId).toBe('compound');
    expect(task?.title).toBe('查看 GitHub issue + 关闭 GitHub issue');
    expect(task?.status).toBe('succeeded');
    expect(task?.steps.map((step) => step.action)).toEqual(['repo.read', 'issue.list', 'repo.read', 'issue.close']);
    const list = github.requests.find((request) => request.method === 'GET' && request.path === '/repos/acme/omni-web/issues');
    const close = github.requests.find((request) => request.method === 'PATCH' && request.path === '/repos/acme/omni-web/issues/71');
    expect(list).toBeTruthy();
    expect(close).toBeTruthy();
    expect(JSON.parse(close?.body ?? '{}')).toMatchObject({ state: 'closed' });
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
    // The medium-risk close step still required an explicit approval.
    expect(store.state.approvals.some((entry) => entry.taskId === task?.id && entry.status === 'approved')).toBe(true);
  });

  it('sends two QQ messages in one task, asking for each high-risk approval', async () => {
    const store = makeStore(new ConnectorRegistry({ adapters: [new OneBotConnector()] }), onebot.url);
    store.setLocale('zh');
    const connected = await store.connectWithToken({
      service: 'qq',
      name: 'QQ · 小助手',
      scope: ['qq:send'],
      token: MOCK_ONEBOT_TOKEN,
      baseUrl: onebot.url,
    });
    expect(connected.ok).toBe(true);
    onebot.requests.length = 0;
    const task = await drive(store, '给张三发 QQ 消息：今晚加班，然后给爱丽丝发 QQ 消息：带伞', 'agent-maya');
    expect(task?.intentId).toBe('compound');
    expect(task?.status).toBe('succeeded');
    expect(task?.steps.map((step) => step.action)).toEqual(['friend.find', 'message.send', 'friend.find', 'message.send']);
    expect(task?.steps[1]?.input).toMatchObject({ target: '张三', message: '今晚加班' });
    expect(task?.steps[3]?.input).toMatchObject({ target: '爱丽丝', message: '带伞' });
    const sends = onebot.requests.filter((request) => request.path === '/send_private_msg');
    expect(sends.length).toBe(2);
    expect(sends[0]?.json).toMatchObject({ user_id: 20001, message: '今晚加班' });
    expect(sends[1]?.json).toMatchObject({ user_id: 20002, message: '带伞' });
    const approvals = store.state.approvals.filter((entry) => entry.taskId === task?.id);
    expect(approvals.length).toBe(2);
    expect(approvals.every((entry) => entry.status === 'approved')).toBe(true);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
  });

  it('does not ask a single-intent ClarifyCard for a valid compound plan', async () => {
    const store = makeStore(new ConnectorRegistry({ adapters: [new GitHubConnector()] }), github.baseUrl);
    await store.connectWithToken({
      service: 'github',
      name: 'GitHub · mock-user',
      scope: ['repo'],
      token: MOCK_GITHUB_TOKEN,
      baseUrl: github.baseUrl,
    });
    const taskId = store.sendPrompt('看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    store.tick(Date.now() + 2000);
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).not.toBe('awaitingInput');
    expect(task?.steps.length).toBe(4);
  });
});
