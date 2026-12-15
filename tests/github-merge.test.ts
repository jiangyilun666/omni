/**
 * Merge a pull request from chat: repo + PR number (+ optional squash/rebase) parsed
 * from the sentence, real `PUT /repos/:repo/pulls/:n/merge`, high-risk approval gate
 * (pr.merge is in the risk catalogue), and honest failure when GitHub says not mergeable.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { GitHubConnector } from '../src/core/connectors/github';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { MOCK_GITHUB_TOKEN, startMockGitHub, type MockGitHub } from './helpers/mock-github';
import { detectIntent, parsePrCommand, resolveStepParams } from '../src/core/engine/intents';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';
import '../src/features/approvals/strings';
import '../src/features/agents/strings';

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
  return new OmniStore({ persist: false, connectors, transport, secretStore: secrets, readSecret: (ref) => secrets.get(ref), now: Date.now() });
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

async function start(store: OmniStore, prompt: string, agentId = 'agent-ada') {
  store.sendPrompt(prompt, agentId);
  store.tick(Date.now() + 1000);
  await flush();
  store.tick(Date.now() + 2000);
  await flush();
  return store.state.tasks[store.state.tasks.length - 1];
}

async function drive(store: OmniStore, taskId: string) {
  for (let index = 0; index < 40; index += 1) {
    await flush();
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
    if (task?.status === 'awaitingApproval' || task?.status === 'inApproval') {
      const approval = store.state.approvals.find((entry) => entry.taskId === task.id && entry.status === 'pending');
      if (approval) store.approve(approval.id);
    }
    store.tick(Date.now() + 5000 + index * 2000);
  }
  return store.state.tasks.find((entry) => entry.id === taskId);
}

describe('merge parsing and routing', () => {
  it('extracts repo and PR number in Chinese and English, with optional method', () => {
    expect(parsePrCommand('合并 acme/omni-web 的 PR 73')).toEqual({ repo: 'acme/omni-web', number: 73 });
    expect(parsePrCommand('合并 acme/omni-web 的 PR 73 用 squash')).toEqual({ repo: 'acme/omni-web', number: 73 });
    expect(parsePrCommand('merge pull request 75 in acme/omni-web')).toEqual({ repo: 'acme/omni-web', number: 75 });
    expect(parsePrCommand('合并 PR')).toEqual({});
    expect(parsePrCommand('合并 acme/omni-web 的 PR')).toEqual({ repo: 'acme/omni-web' });
  });

  it('routes merge commands and never steals comments/reviews/issue work', () => {
    expect(detectIntent('合并 acme/omni-web 的 PR 73').intent.id).toBe('mergePr');
    expect(detectIntent('merge pull request 75 in acme/omni-web').intent.id).toBe('mergePr');
    expect(detectIntent('合并 acme/omni-web 的 PR 73 用 squash').intent.id).toBe('mergePr');
    expect(detectIntent('给 acme/omni-web 的 issue 71 评论：已合并').intent.id).toBe('commentIssue');
    expect(detectIntent('审查 acme/omni-web 的 PR 73').intent.id).toBe('reviewPr');
    expect(detectIntent('关闭 acme/omni-web 的 issue 71').intent.id).toBe('closeIssue');
    expect(detectIntent('给 acme/omni-web 提个 issue：登录页白屏').intent.id).toBe('createIssue');
    expect(detectIntent('写一份周报').intent.id).toBe('weeklyReport');
  });

  it('injects declared parameters and the merge method only', () => {
    expect(resolveStepParams('mergePr', '合并 acme/omni-web 的 PR 73', { repo: 'acme/omni-web', number: 73, merge_method: 'merge' })).toEqual({
      repo: 'acme/omni-web',
      number: 73,
      merge_method: 'merge',
    });
    expect(resolveStepParams('mergePr', '合并 acme/omni-web 的 PR 73 用 squash', { repo: 'acme/omni-web', number: 73, merge_method: 'merge' })).toEqual({
      repo: 'acme/omni-web',
      number: 73,
      merge_method: 'squash',
    });
    expect(resolveStepParams('mergePr', 'merge pull request 75 in acme/omni-web', { repo: 'acme/omni-web', number: 75, merge_method: 'merge' })).toEqual({
      repo: 'acme/omni-web',
      number: 75,
      merge_method: 'merge',
    });
    expect(resolveStepParams('mergePr', '合并 acme/omni-web 的 PR 73', { repo: 'acme/omni-web' })).toEqual({ repo: 'acme/omni-web' });
  });
});

describe('PR merge through the real connector with approval gate', () => {
  it('waits for explicit approval, then merges with PUT and reports the result', async () => {
    const store = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const started = await start(store, '合并 acme/omni-web 的 PR 73');
    expect(started?.intentId).toBe('mergePr');
    expect(started?.status).toBe('awaitingApproval');
    expect(started?.riskLevel).toBe('high');
    expect(started?.steps[1]?.action).toBe('pr.merge');
    const pending = store.state.approvals.filter((entry) => entry.taskId === started?.id && entry.status === 'pending');
    expect(pending).toHaveLength(1);
    expect(pending[0]?.riskLevel).toBe('high');
    expect(mock.requests.some((request) => request.method === 'PUT')).toBe(false);
    const finished = await drive(store, started!.id);
    expect(finished?.status).toBe('succeeded');
    const put = mock.requests.find((request) => request.method === 'PUT' && request.path === '/repos/acme/omni-web/pulls/73/merge');
    expect(put).toBeTruthy();
    expect(JSON.parse(put?.body ?? '{}')).toMatchObject({ merge_method: 'merge' });
    expect(put?.headers.authorization).toBe(`Bearer ${MOCK_GITHUB_TOKEN}`);
    expect(finished?.steps[1]?.output).toMatchObject({
      data: { repo: 'acme/omni-web', number: 73, merged: true, sha: 'merge-73-merge', mergeMethod: 'merge' },
    });
    expect(store.state.approvals.some((entry) => entry.taskId === started?.id && entry.status === 'approved')).toBe(true);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === started?.id)).toBe(false);
  });

  it('supports squash merge method from the sentence', async () => {
    const store = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const started = await start(store, '合并 acme/omni-web 的 PR 75 用 squash');
    expect(started?.status).toBe('awaitingApproval');
    expect(started?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 75, merge_method: 'squash' });
    const finished = await drive(store, started!.id);
    expect(finished?.status).toBe('succeeded');
    const put = mock.requests.find((request) => request.method === 'PUT' && request.path === '/repos/acme/omni-web/pulls/75/merge');
    expect(JSON.parse(put?.body ?? '{}')).toMatchObject({ merge_method: 'squash' });
    expect(finished?.steps[1]?.output).toMatchObject({ data: { merged: true, sha: 'merge-75-squash', mergeMethod: 'squash' } });
  });

  it('reports a real not-mergeable failure after approval instead of pretending success', async () => {
    const store = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const started = await start(store, '合并 acme/omni-web 的 PR 74');
    expect(started?.status).toBe('awaitingApproval');
    const finished = await drive(store, started!.id);
    expect(finished?.status).toBe('failed');
    expect(mock.requests.some((request) => request.method === 'PUT' && request.path === '/repos/acme/omni-web/pulls/74/merge')).toBe(true);
    expect(store.state.audit.some((event) => event.taskId === started?.id && event.result === 'failure')).toBe(true);
  });

  it('asks for the PR number or repo when missing, then plans with the answer', async () => {
    const store = makeStore();
    await connect(store);
    store.setLocale('zh');
    store.newSession();
    const first = store.sendPrompt('合并 acme/omni-web 的 PR', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === first);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['是哪个 PR？（编号，例如 73）']);
    expect(store.answerClarification(first, ['73'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === first);
    expect(task?.prompt).toBe('合并 acme/omni-web 的 PR 73');
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 73 });

    store.newSession();
    const second = store.sendPrompt('合并 PR 73', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    task = store.state.tasks.find((entry) => entry.id === second);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要在哪个仓库操作？（owner/repo）']);
    expect(store.answerClarification(second, ['acme/omni-web'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === second);
    expect(task?.prompt).toBe('合并 acme/omni-web 的 PR 73');
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 73 });
  });
});
