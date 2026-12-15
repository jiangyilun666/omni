/**
 * Label a GitHub issue from chat: labels are parsed from “加标签 bug, p1” / “labels: …”,
 * missing repo/number/labels is asked via ClarifyCard, and the real issue.label endpoint
 * receives exactly those labels.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { GitHubConnector } from '../src/core/connectors/github';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { MOCK_GITHUB_TOKEN, startMockGitHub, type MockGitHub } from './helpers/mock-github';
import { detectIntent, parseIssueLabels, resolveStepParams } from '../src/core/engine/intents';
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

describe('label parsing and routing', () => {
  it('parses comma/、-separated labels, dedupes, caps at five, and ignores “label issue 71”', () => {
    expect(parseIssueLabels('给 acme/omni-web 的 issue 71 加标签 bug, p1')).toEqual(['bug', 'p1']);
    expect(parseIssueLabels('给 acme/omni-web 的 issue 71 加标签：bug、docs；bug')).toEqual(['bug', 'docs']);
    expect(parseIssueLabels('issue 71 add labels bug, ui')).toEqual(['bug', 'ui']);
    expect(parseIssueLabels('给 acme/omni-web 的 issue 71 加标签')).toEqual([]);
    expect(parseIssueLabels('label issue 71')).toEqual([]);
    expect(parseIssueLabels('标签：a, b, c, d, e, f')).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('routes label commands and keeps comment/close/create/list/triage intact', () => {
    expect(detectIntent('给 acme/omni-web 的 issue 71 加标签 bug, p1').intent.id).toBe('labelIssue');
    expect(detectIntent('issue 71 add labels bug, ui').intent.id).toBe('labelIssue');
    expect(detectIntent('tags: bug, p1').intent.id).toBe('labelIssue');
    // A comment that merely mentions labels stays a comment.
    expect(detectIntent('给 acme/omni-web 的 issue 71 评论：请加标签').intent.id).toBe('commentIssue');
    expect(detectIntent('关闭 acme/omni-web 的 issue 71').intent.id).toBe('closeIssue');
    expect(detectIntent('给 acme/omni-web 提个 issue：登录页白屏').intent.id).toBe('createIssue');
    expect(detectIntent('看看 acme/omni-web 的 issue').intent.id).toBe('listIssues');
    expect(detectIntent('Triage the issues').intent.id).toBe('triageIssues');
    expect(detectIntent('Review the pull requests in acme/omni-web').intent.id).toBe('reviewPr');
  });

  it('resolveStepParams injects only declared fields and sends labels as one comma list', () => {
    expect(resolveStepParams('labelIssue', '给 acme/omni-web 的 issue 71 加标签 bug, p1', { repo: 'acme/omni-web' })).toEqual({
      repo: 'acme/omni-web',
    });
    expect(resolveStepParams('labelIssue', '给 acme/omni-web 的 issue 71 加标签 bug, p1', { repo: 'acme/omni-web', number: 71, labels: '' })).toEqual({
      repo: 'acme/omni-web',
      number: 71,
      labels: 'bug,p1',
    });
  });
});

describe('label issue through the real connector', () => {
  it('applies the parsed labels to the issue', async () => {
    const store = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const task = await run(store, '给 acme/omni-web 的 issue 71 加标签 bug, p1');
    expect(task?.intentId).toBe('labelIssue');
    expect(task?.status).toBe('succeeded');
    const post = mock.requests.find((request) => request.method === 'POST' && request.path === '/repos/acme/omni-web/issues/71/labels');
    expect(post).toBeTruthy();
    expect(JSON.parse(post?.body ?? '{}')).toMatchObject({ labels: ['bug', 'p1'] });
    expect(post?.headers.authorization).toBe(`Bearer ${MOCK_GITHUB_TOKEN}`);
    expect(mock.violations).toEqual([]);
    const output = task?.steps[1]?.output as { data?: Record<string, unknown> } | undefined;
    expect(output?.data).toMatchObject({ labels: ['bug', 'p1'], requested: ['bug', 'p1'], count: 2 });
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
  });
});

describe('label clarifications', () => {
  it('asks for labels when none were given, then uses exactly what the user supplied', async () => {
    const store = makeStore();
    await connect(store);
    store.setLocale('zh');
    const taskId = store.sendPrompt('给 acme/omni-web 的 issue 71 加标签', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要加哪些标签？（逗号分隔，例如 bug,p1）']);
    expect(store.answerClarification(taskId, ['bug, p1'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71, labels: 'bug,p1' });
  });

  it('asks for the issue number when it is missing and keeps the given labels', async () => {
    const store = makeStore();
    await connect(store);
    store.setLocale('zh');
    const taskId = store.sendPrompt('给 acme/omni-web 的 issue 加标签 bug', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['是哪一条 issue？（编号，例如 71）']);
    expect(store.answerClarification(taskId, ['71'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71, labels: 'bug' });
  });
});
