/**
 * Gitea (self-hosted) is a real connector: token verified against /api/v1/user, sealed,
 * then repo.read / issue.list / issue.create / issue.comment / issue.close over REST.
 * Chat can list (with ClarifyCard for the repo) and close issues; all through the same
 * policy/approval kernel as GitHub.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { GiteaConnector, GITEA_CONNECTOR_ACTIONS, verifyGiteaToken } from '../src/core/connectors/gitea';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { MOCK_GITEA_TOKEN, startMockGitea, type MockGitea } from './helpers/mock-gitea';
import { detectIntent } from '../src/core/engine/intents';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';
import '../src/features/agents/strings';
import '../src/features/approvals/strings';
import '../src/features/credentials/strings';

let mock: MockGitea;
const flush = () => new Promise((resolve) => setTimeout(resolve, 25));
beforeAll(async () => {
  mock = await startMockGitea();
});
afterAll(async () => {
  await mock.close();
});
beforeEach(() => {
  mock.reset();
});

function makeStore() {
  const secrets = new MemorySecretStore();
  const connectors = new ConnectorRegistry({ adapters: [new GiteaConnector()] });
  const transport = new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() });
  const store = new OmniStore({ persist: false, connectors, transport, secretStore: secrets, readSecret: (ref) => secrets.get(ref), now: Date.now() });
  return { secrets, transport, store };
}

async function connect(store: OmniStore) {
  const result = await store.connectWithToken({
    service: 'gitea',
    name: '',
    scope: ['read:repo', 'write:issue'],
    token: MOCK_GITEA_TOKEN,
    baseUrl: mock.url,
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

describe('Gitea token verification and connector actions', () => {
  it('verifies a token against /api/v1/user and reports bad tokens / non-Gitea bases', async () => {
    const transport = new FetchTransport({ ledger: new RequestLedger() });
    expect(await verifyGiteaToken(transport, MOCK_GITEA_TOKEN, mock.url)).toEqual({ ok: true, login: 'gitea-user', name: 'Gitea User' });
    expect(await verifyGiteaToken(transport, 'wrong-token', mock.url)).toMatchObject({ ok: false, errorCode: 'CONN_TOKEN_EXPIRED' });
    expect(await verifyGiteaToken(transport, MOCK_GITEA_TOKEN)).toMatchObject({ ok: false, detail: 'base-url-required' });
    expect(await verifyGiteaToken(transport, MOCK_GITEA_TOKEN, `${mock.url}/not-gitea`)).toMatchObject({
      ok: false,
      errorCode: 'CONN_BAD_RESPONSE',
      detail: 'not-gitea',
    });
    expect(await verifyGiteaToken(transport, 'bad token', mock.url)).toMatchObject({ ok: false, detail: 'malformed-token' });
    const user = mock.requests.find((request) => request.path === '/api/v1/user');
    expect(user?.headers.authorization).toBe(`token ${MOCK_GITEA_TOKEN}`);
    expect(mock.violations).toEqual([]);
  });

  it('supports its own actions, and creates/comments/closes against the real API shape', async () => {
    const connector = new GiteaConnector();
    for (const action of GITEA_CONNECTOR_ACTIONS) expect(connector.supports(action)).toBe(true);
    expect(connector.supports('pr.merge')).toBe(false);
    expect(connector.service).toBe('gitea');

    const transport = new FetchTransport({ ledger: new RequestLedger() });
    const context = {
      tokenRef: 'vault:gitea-test',
      baseUrl: mock.url,
      transport,
      readSecret: async () => MOCK_GITEA_TOKEN,
    };
    const created = await connector.execute(
      { service: 'gitea', action: 'issue.create', resource: 'acme/omni-web', params: { repo: 'acme/omni-web', title: '自托管缺陷', body: '详情' } },
      context,
    );
    expect(created.ok).toBe(true);
    expect(created.data).toMatchObject({ repo: 'acme/omni-web', number: 90, title: '自托管缺陷', state: 'open' });
    const posted = mock.requests.find((request) => request.method === 'POST' && request.path === '/api/v1/repos/acme/omni-web/issues');
    expect(JSON.parse(posted?.body ?? '{}')).toMatchObject({ title: '自托管缺陷', body: '详情' });

    const commented = await connector.execute(
      { service: 'gitea', action: 'issue.comment', resource: 'acme/omni-web', params: { repo: 'acme/omni-web', number: 71, body: '收到，正在看' } },
      context,
    );
    expect(commented.ok).toBe(true);
    expect(commented.data).toMatchObject({ id: 501, htmlUrl: 'https://gitea.example.test/acme/omni-web/issues/71#issuecomment-501' });

    const closed = await connector.execute(
      { service: 'gitea', action: 'issue.close', resource: 'acme/omni-web', params: { repo: 'acme/omni-web', number: 71 } },
      context,
    );
    expect(closed.ok).toBe(true);
    expect(closed.data).toMatchObject({ repo: 'acme/omni-web', number: 71, state: 'closed' });
    const patched = mock.requests.find((request) => request.method === 'PATCH' && request.path === '/api/v1/repos/acme/omni-web/issues/71');
    expect(JSON.parse(patched?.body ?? '{}')).toEqual({ state: 'closed' });

    const noSecret = await connector.execute(
      { service: 'gitea', action: 'issue.list', resource: 'acme/omni-web', params: { repo: 'acme/omni-web' } },
      { transport, baseUrl: mock.url, readSecret: async () => null, tokenRef: 'vault:missing' },
    );
    expect(noSecret.ok).toBe(false);
    expect(noSecret.errorCode).toBe('CONN_NOT_CONNECTED');
    expect(mock.violations).toEqual([]);
  });

  it('lists issues over REST and drops pull requests from /issues', async () => {
    const connector = new GiteaConnector();
    const transport = new FetchTransport({ ledger: new RequestLedger() });
    const listed = await connector.execute(
      { service: 'gitea', action: 'issue.list', resource: 'acme/omni-web', params: { repo: 'acme/omni-web', count: 20 } },
      { tokenRef: 'vault:x', baseUrl: mock.url, transport, readSecret: async () => MOCK_GITEA_TOKEN },
    );
    expect(listed.ok).toBe(true);
    const data = listed.data as { repo: string; state: string; count: number; issues: { number: number; title: string; labels?: string[] }[] };
    expect(data).toMatchObject({ repo: 'acme/omni-web', state: 'open', count: 2 });
    expect(data.issues.map((issue) => issue.number)).toEqual([71, 72]);
    expect(data.issues[0]).toMatchObject({ title: 'Self-hosted crash on start', labels: ['bug'] });
    const request = mock.requests.find((entry) => entry.path === '/api/v1/repos/acme/omni-web/issues');
    expect(request?.query).toMatchObject({ state: 'open', type: 'issues', limit: '20' });
  });
});

describe('connecting Gitea for real', () => {
  it('verifies, seals and stores a real Gitea credential (default name from the verified login)', async () => {
    const { store } = makeStore();
    const result = await store.connectWithToken({
      service: 'gitea',
      name: '',
      scope: ['read:repo', 'write:issue'],
      token: MOCK_GITEA_TOKEN,
      baseUrl: mock.url,
    });
    expect(result).toMatchObject({ ok: true, account: 'gitea-user' });
    const credential = store.state.credentials.find((entry) => entry.service === 'gitea');
    expect(credential).toMatchObject({
      service: 'gitea',
      name: 'Gitea · gitea-user',
      credentialType: 'Personal access token (self-hosted)',
      baseUrl: mock.url,
      status: 'active',
    });
    expect(credential?.demo).toBeUndefined();
    expect(credential?.authorizedAgents).toContain('agent-ada');
    expect(JSON.stringify(store.state)).not.toContain(MOCK_GITEA_TOKEN);
    expect(store.state.audit.some((event) => event.action === 'credential.connect' && event.result === 'success' && event.resource === credential?.id)).toBe(true);
  });

  it('refuses a bad token or missing base URL without creating a credential', async () => {
    const { store } = makeStore();
    expect(await store.connectWithToken({ service: 'gitea', name: '', scope: [], token: 'wrong-token', baseUrl: mock.url })).toMatchObject({
      ok: false,
      errorCode: 'CONN_TOKEN_EXPIRED',
    });
    expect(await store.connectWithToken({ service: 'gitea', name: '', scope: [], token: MOCK_GITEA_TOKEN })).toMatchObject({
      ok: false,
      detail: 'base-url-required',
    });
    expect(store.state.credentials.some((entry) => entry.service === 'gitea')).toBe(false);
  });
});

describe('Gitea issue work through chat', () => {
  it('routes Gitea commands without stealing GitHub issue work', () => {
    expect(detectIntent('看看 gitea 的 issue').intent.id).toBe('giteaIssues');
    expect(detectIntent('列出 gitea 仓库 acme/omni-web 的 issue').intent.id).toBe('giteaIssues');
    expect(detectIntent('关闭 gitea 仓库 acme/omni-web 的 issue 71').intent.id).toBe('giteaCloseIssue');
    expect(detectIntent('看看 acme/omni-web 的 issue').intent.id).toBe('listIssues');
    expect(detectIntent('关闭 acme/omni-web 的 issue 71').intent.id).toBe('closeIssue');
    expect(detectIntent('给 acme/omni-web 的 issue 71 加标签 bug').intent.id).toBe('labelIssue');
    expect(detectIntent('合并 acme/omni-web 的 PR 73').intent.id).toBe('mergePr');
    expect(detectIntent('备份工作区').intent.id).toBe('backupWorkspace');
  });

  it('lists Gitea issues after asking for the repository, with real calls', async () => {
    const { store } = makeStore();
    await connect(store);
    store.setLocale('zh');
    store.newSession();
    const taskId = store.sendPrompt('看看 gitea 的 issue', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['是哪个 Gitea 仓库？（owner/repo）']);
    expect(store.answerClarification(taskId, ['acme/omni-web'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.prompt).toBe('看看 gitea 仓库 acme/omni-web 的 issue');
    expect(task?.intentId).toBe('giteaIssues');
    mock.requests.length = 0;
    const finished = await drive(store, taskId);
    expect(finished?.status).toBe('succeeded');
    expect(finished?.steps.map((step) => `${step.service}:${step.action}`)).toEqual(['gitea:repo.read', 'gitea:issue.list']);
    const issuesRequest = mock.requests.find((request) => request.path === '/api/v1/repos/acme/omni-web/issues');
    expect(issuesRequest?.query).toMatchObject({ state: 'open', type: 'issues' });
    const output = finished?.steps[1]?.output as { data?: { repo?: string; count?: number; issues?: { number: number }[] } } | undefined;
    expect(output?.data).toMatchObject({ repo: 'acme/omni-web', count: 2 });
    expect(output?.data?.issues?.map((issue) => issue.number)).toEqual([71, 72]);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === taskId)).toBe(false);
  });

  it('closes a Gitea issue after asking for missing pieces, through confirm/approval gates', async () => {
    const { store } = makeStore();
    await connect(store);
    store.setLocale('zh');
    store.newSession();
    const first = store.sendPrompt('关闭 gitea 仓库 acme/omni-web 的 issue', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === first);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['是哪一条 issue？（编号，例如 71）']);
    expect(store.answerClarification(first, ['71'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === first);
    expect(task?.prompt).toBe('关闭 gitea 仓库 acme/omni-web 的 issue 71');
    expect(task?.intentId).toBe('giteaCloseIssue');
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71 });
    mock.requests.length = 0;
    const finished = await drive(store, first);
    expect(finished?.status).toBe('succeeded');
    const patched = mock.requests.find((request) => request.method === 'PATCH' && request.path === '/api/v1/repos/acme/omni-web/issues/71');
    expect(JSON.parse(patched?.body ?? '{}')).toEqual({ state: 'closed' });
    expect(finished?.steps[1]?.output).toMatchObject({ data: { repo: 'acme/omni-web', number: 71, state: 'closed' } });
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === first)).toBe(false);
  });

  it('asks for the repository when closing a Gitea issue without one', async () => {
    const { store } = makeStore();
    await connect(store);
    store.setLocale('zh');
    store.newSession();
    const taskId = store.sendPrompt('关闭 gitea 的 issue 71', 'agent-ada') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['是哪个 Gitea 仓库？（owner/repo）']);
    expect(store.answerClarification(taskId, ['acme/omni-web'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.intentId).toBe('giteaCloseIssue');
    expect(task?.prompt).toBe('关闭 gitea 仓库 acme/omni-web 的 issue 71');
    expect(task?.steps[1]?.input).toMatchObject({ repo: 'acme/omni-web', number: 71 });
  });
});
