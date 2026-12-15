/**
 * GitHub issues as real work: list open issues and create an issue (title + optional body)
 * through the real connector, with ClarifyCard for missing repo/title and the normal
 * confirm/approval gate on the external write.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { GitHubConnector } from '../src/core/connectors/github';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { MOCK_GITHUB_TOKEN, startMockGitHub, type MockGitHub } from './helpers/mock-github';
import { detectIntent, parseIssueCommand, resolveStepParams } from '../src/core/engine/intents';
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

function makeStore(secrets = new MemorySecretStore(), transport = new FetchTransport({ configuredBases: [mock.baseUrl], ledger: new RequestLedger() })) {
  const connectors = new ConnectorRegistry({ adapters: [new GitHubConnector()] });
  const store = new OmniStore({ persist: false, connectors, transport, secretStore: secrets, readSecret: (ref) => secrets.get(ref) });
  return { store, secrets };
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

async function run(store: OmniStore, prompt: string, agent = 'agent-ada') {
  store.sendPrompt(prompt, agent);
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

describe('issue command parsing and routing', () => {
  it('parses repo, title and optional body in Chinese and English', () => {
    expect(parseIssueCommand('给 acme/omni-web 提个 issue：登录页在 Safari 下白屏')).toEqual({
      repo: 'acme/omni-web',
      title: '登录页在 Safari 下白屏',
    });
    expect(parseIssueCommand('给 acme/omni-web 提个 issue：标题：登录页白屏 正文：打开就白屏')).toEqual({
      repo: 'acme/omni-web',
      title: '登录页白屏',
      body: '打开就白屏',
    });
    expect(parseIssueCommand('create an issue on acme/omni-web: Login page is blank\nDetails: Safari only')).toEqual({
      repo: 'acme/omni-web',
      title: 'Login page is blank',
      body: 'Safari only',
    });
    expect(parseIssueCommand('给 acme/omni-web 提个 issue 登录页白屏')).toEqual({ repo: 'acme/omni-web', title: '登录页白屏' });
    expect(parseIssueCommand('提个 issue：登录页白屏')).toEqual({ title: '登录页白屏' });
  });

  it('routes create/list phrases to the right intents without stealing PR review', () => {
    expect(detectIntent('给 acme/omni-web 提个 issue：登录页在 Safari 下白屏').intent.id).toBe('createIssue');
    expect(detectIntent('create an issue on acme/omni-web: Login page blank').intent.id).toBe('createIssue');
    expect(detectIntent('看看 acme/omni-web 的 issue').intent.id).toBe('listIssues');
    expect(detectIntent('列出 acme/omni-web 的 issue').intent.id).toBe('listIssues');
    expect(detectIntent('Review the pull requests in acme/omni-web').intent.id).toBe('reviewPr');
    expect(detectIntent('给张三发 QQ 消息：hi').intent.id).toBe('sendQQMessage');
  });

  it('resolveStepParams applies repo/title/body only to fields the step defines', () => {
    const readStep = resolveStepParams('createIssue', '给 acme/omni-web 提个 issue：登录页白屏', { repo: 'acme/omni-web' });
    expect(readStep).toEqual({ repo: 'acme/omni-web' });
    const createStep = resolveStepParams('createIssue', '给 acme/omni-web 提个 issue：登录页白屏\n正文：复现步骤', {
      repo: 'acme/omni-web',
      title: '',
      body: '',
    });
    expect(createStep).toEqual({ repo: 'acme/omni-web', title: '登录页白屏', body: '复现步骤' });
    const list = resolveStepParams('listIssues', '看看 api/other 的 issue', { repo: 'acme/omni-web', state: 'open', count: 10 });
    expect(list).toMatchObject({ repo: 'api/other', state: 'open', count: 10 });
  });
});

describe('GitHub issue connector', () => {
  it('creates an issue via POST /repos/:repo/issues with title and body', async () => {
    const { store } = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const task = await run(store, '给 acme/omni-web 提个 issue：登录页在 Safari 下白屏\n正文：打开登录页直接空白');
    expect(task?.intentId).toBe('createIssue');
    expect(task?.status).toBe('succeeded');
    const post = mock.requests.find((request) => request.method === 'POST' && request.path === '/repos/acme/omni-web/issues');
    expect(JSON.parse(post?.body ?? '{}')).toMatchObject({ title: '登录页在 Safari 下白屏', body: '打开登录页直接空白' });
    expect(post?.headers.authorization).toBe(`Bearer ${MOCK_GITHUB_TOKEN}`);
    expect(mock.violations).toEqual([]);
    const createStep = task?.steps[1];
    expect(createStep?.output).toMatchObject({ ok: true });
    const output = createStep?.output as { data?: Record<string, unknown> } | undefined;
    expect(output?.data).toMatchObject({ number: 80, title: '登录页在 Safari 下白屏', htmlUrl: 'https://github.example.com/acme/omni-web/issues/80' });
    // The write step required approval before anything was posted.
    expect(store.state.approvals.some((entry) => entry.taskId === task?.id && entry.status === 'approved')).toBe(true);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
  });

  it('rejects an issue without a title before calling the API', async () => {
    const result = await new GitHubConnector().execute(
      { service: 'github', action: 'issue.create', resource: 'acme/omni-web', params: { repo: 'acme/omni-web', title: '   ' } },
      {
        tokenRef: 'vault:connector:github:test',
        baseUrl: mock.baseUrl,
        transport: new FetchTransport({ configuredBases: [mock.baseUrl], ledger: new RequestLedger() }),
        readSecret: async () => MOCK_GITHUB_TOKEN,
      },
    );
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('CONN_BAD_RESPONSE');
    expect(mock.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('lists real open issues (excluding pull requests) through the connector', async () => {
    const { store } = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const task = await run(store, '看看 acme/omni-web 的 issue');
    expect(task?.intentId).toBe('listIssues');
    expect(task?.status).toBe('succeeded');
    const list = mock.requests.find((request) => request.method === 'GET' && request.path === '/repos/acme/omni-web/issues');
    expect(list).toBeTruthy();
    const output = task?.steps[1]?.output as { data?: Array<Record<string, unknown>> } | undefined;
    expect(Array.isArray(output?.data)).toBe(true);
    expect(output?.data?.some((issue) => issue.number === 71)).toBe(true);
    expect(output?.data?.every((issue) => issue.isPullRequest === false)).toBe(true);
  });
});

describe('issue clarifications', () => {
  it('create: missing repo is asked, then the plan uses the supplied repo and the original title', async () => {
    const { store } = makeStore();
    await connect(store);
    store.setLocale('zh');
    const taskId = store.sendPrompt('提个 issue：登录页白屏', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要在哪个仓库操作？（owner/repo）']);
    expect(store.answerClarification(taskId, ['acme/omni-web'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[0]?.input).toMatchObject({ repo: 'acme/omni-web' });
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', title: '登录页白屏' });
    expect(task?.status).toBe('awaitingConfirm');
  });

  it('create: missing title is asked when the repo is present', async () => {
    const { store } = makeStore();
    await connect(store);
    store.setLocale('zh');
    const taskId = store.sendPrompt('给 acme/omni-web 提个 issue', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['issue 的标题是什么？']);
    expect(store.answerClarification(taskId, ['登录页白屏'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', title: '登录页白屏' });
    expect(task?.status).toBe('awaitingConfirm');
  });

  it('list: missing repo is asked and then planned with the supplied repo', async () => {
    const { store } = makeStore();
    await connect(store);
    store.setLocale('zh');
    const taskId = store.sendPrompt('列出 issue', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要在哪个仓库操作？（owner/repo）']);
    expect(store.answerClarification(taskId, ['api/other'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.intentId).toBe('listIssues');
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'api/other', state: 'open' });
  });
});
