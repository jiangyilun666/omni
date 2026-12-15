/**
 * GitHub issue threads as chat work: comment on an issue and close an issue through the
 * real GitHub connector (confirm + approval for the writes), with ClarifyCard for a
 * missing repo/number/comment and no defaulted parameters.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { GitHubConnector } from '../src/core/connectors/github';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { MOCK_GITHUB_TOKEN, startMockGitHub, type MockGitHub } from './helpers/mock-github';
import { detectIntent, parseIssueThreadCommand, resolveStepParams } from '../src/core/engine/intents';
import '../src/features/chat/strings';
import '../src/app/shell-strings';
import '../src/core/i18n/base';

let mock: MockGitHub;
const flush = () => new Promise((resolve) => setTimeout(resolve, 25));
beforeAll(async () => {
  mock = await startMockGitHub();
});
afterAll(async () => {
  await mock.close();
});
beforeEach(() => {
  mock.reset();
});

function makeStore() {
  const secrets = new MemorySecretStore();
  const connectors = new ConnectorRegistry({ adapters: [new GitHubConnector()] });
  const transport = new FetchTransport({ configuredBases: [mock.baseUrl], ledger: new RequestLedger() });
  const store = new OmniStore({ persist: false, connectors, transport, secretStore: secrets, readSecret: (ref) => secrets.get(ref) });
  return store;
}

async function connect(store: OmniStore) {
  const result = await store.connectWithToken({
    service: 'github',
    name: 'GitHub · mock-user',
    scope: ['repo'],
    token: MOCK_GITHUB_TOKEN,
    baseUrl: mock.baseUrl,
  });
  expect(result.ok).toBe(true);
}

async function run(store: OmniStore, prompt: string) {
  store.sendPrompt(prompt, 'agent-ada');
  store.tick(Date.now() + 1000);
  await flush();
  store.tick(Date.now() + 2000);
  await flush();
  for (let step = 0; step < 25; step += 1) {
    await flush();
    const task = store.state.tasks[store.state.tasks.length - 1];
    if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
    if (task?.status === 'awaitingApproval') {
      const approval = store.state.approvals.find((entry) => entry.taskId === task.id && entry.status === 'pending');
      if (approval) store.approve(approval.id);
    }
    store.tick(Date.now() + 5000 + step * 2000);
  }
  return store.state.tasks[store.state.tasks.length - 1];
}

describe('issue thread parsing and routing', () => {
  it('parses comment and close commands in Chinese and English', () => {
    expect(parseIssueThreadCommand('给 acme/omni-web 的 issue 71 评论：已确认，正在修复')).toEqual({
      repo: 'acme/omni-web',
      number: 71,
      body: '已确认，正在修复',
    });
    expect(parseIssueThreadCommand('给 acme/omni-web 的 issue 71 评论：第 3 步失败')).toEqual({
      repo: 'acme/omni-web',
      number: 71,
      body: '第 3 步失败',
    });
    expect(parseIssueThreadCommand('关闭 acme/omni-web 的 issue #71')).toEqual({ repo: 'acme/omni-web', number: 71 });
    expect(parseIssueThreadCommand('comment on acme/omni-web#71: looks good')).toEqual({
      repo: 'acme/omni-web',
      number: 71,
      body: 'looks good',
    });
    expect(parseIssueThreadCommand('close issue 71 in acme/omni-web')).toEqual({ repo: 'acme/omni-web', number: 71 });
    expect(parseIssueThreadCommand('关闭 acme/omni-web 的 issue 71 原因：not_planned')).toEqual({
      repo: 'acme/omni-web',
      number: 71,
      stateReason: 'not_planned',
    });
  });

  it('routes comment/close phrases while triage, review and create stay intact', () => {
    expect(detectIntent('给 acme/omni-web 的 issue 71 评论：已确认，正在修复').intent.id).toBe('commentIssue');
    expect(detectIntent('comment on acme/omni-web#71: looks good').intent.id).toBe('commentIssue');
    expect(detectIntent('评论 acme/omni-web 的 issue 71').intent.id).toBe('commentIssue');
    expect(detectIntent('关闭 acme/omni-web 的 issue 71').intent.id).toBe('closeIssue');
    expect(detectIntent('close issue 71 in acme/omni-web').intent.id).toBe('closeIssue');
    expect(detectIntent('关闭 acme/omni-web 的 issue').intent.id).toBe('closeIssue');
    expect(detectIntent('Triage the issues').intent.id).toBe('triageIssues');
    expect(detectIntent('Review the pull requests in acme/omni-web').intent.id).toBe('reviewPr');
    expect(detectIntent('给 acme/omni-web 提个 issue：登录页白屏').intent.id).toBe('createIssue');
    expect(detectIntent('看看 acme/omni-web 的 issue').intent.id).toBe('listIssues');
    expect(detectIntent('帮我关掉这个窗口').intent.id).not.toBe('closeIssue');
  });

  it('resolveStepParams fills only the fields each step declares', () => {
    expect(resolveStepParams('commentIssue', '给 acme/omni-web 的 issue 71 评论：好', { repo: 'acme/omni-web' })).toEqual({
      repo: 'acme/omni-web',
    });
    expect(
      resolveStepParams('commentIssue', '给 acme/omni-web 的 issue 71 评论：好', { repo: 'acme/omni-web', number: 71, body: '' }),
    ).toEqual({ repo: 'acme/omni-web', number: 71, body: '好' });
    expect(
      resolveStepParams('closeIssue', '关闭 api/other 的 issue 9', { repo: 'acme/omni-web', number: 71, state_reason: 'completed' }),
    ).toEqual({ repo: 'api/other', number: 9, state_reason: 'completed' });
  });
});

describe('comment & close through the real connector', () => {
  it('comments on an issue after confirmation and approval', async () => {
    const store = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const task = await run(store, '给 acme/omni-web 的 issue 71 评论：已确认，正在修复');
    expect(task?.intentId).toBe('commentIssue');
    expect(task?.status).toBe('succeeded');
    const post = mock.requests.find((request) => request.method === 'POST' && request.path === '/repos/acme/omni-web/issues/71/comments');
    expect(post).toBeTruthy();
    expect(JSON.parse(post?.body ?? '{}')).toMatchObject({ body: '已确认，正在修复' });
    expect(post?.headers.authorization).toBe(`Bearer ${MOCK_GITHUB_TOKEN}`);
    expect(mock.violations).toEqual([]);
    expect(store.state.approvals.some((entry) => entry.taskId === task?.id && entry.status === 'approved')).toBe(true);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
  });

  it('closes an issue after confirmation and approval', async () => {
    const store = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const task = await run(store, '关闭 acme/omni-web 的 issue 71');
    expect(task?.intentId).toBe('closeIssue');
    expect(task?.status).toBe('succeeded');
    const patch = mock.requests.find((request) => request.method === 'PATCH' && request.path === '/repos/acme/omni-web/issues/71');
    expect(patch).toBeTruthy();
    expect(JSON.parse(patch?.body ?? '{}')).toMatchObject({ state: 'closed' });
    const output = task?.steps[1]?.output as { data?: Record<string, unknown> } | undefined;
    expect(output?.data).toMatchObject({ number: 71, state: 'closed' });
    expect(store.state.approvals.some((entry) => entry.taskId === task?.id && entry.status === 'approved')).toBe(true);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
  });
});

describe('issue thread clarifications', () => {
  it('comment: asks for the issue number when missing, then keeps the supplied comment', async () => {
    const store = makeStore();
    await connect(store);
    store.setLocale('zh');
    const taskId = store.sendPrompt('给 acme/omni-web 的 issue 评论：内容', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['是哪一条 issue？（编号，例如 71）']);
    expect(store.answerClarification(taskId, ['71'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71, body: '内容' });
    expect(task?.status).toBe('awaitingConfirm');
  });

  it('comment: asks for the comment text when only repo and number were given', async () => {
    const store = makeStore();
    await connect(store);
    store.setLocale('zh');
    const taskId = store.sendPrompt('评论 acme/omni-web 的 issue 71', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['评论内容是什么？']);
    expect(store.answerClarification(taskId, ['已修复'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71, body: '已修复' });
  });

  it('close: asks for the repo or the number when missing', async () => {
    const store = makeStore();
    await connect(store);
    store.setLocale('zh');
    let taskId = store.sendPrompt('关闭 issue 71', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要在哪个仓库操作？（owner/repo）']);
    expect(store.answerClarification(taskId, ['acme/omni-web'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71 });

    store.newSession();
    taskId = store.sendPrompt('关闭 acme/omni-web 的 issue', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['是哪一条 issue？（编号，例如 71）']);
    expect(store.answerClarification(taskId, ['71'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71 });
  });
});
