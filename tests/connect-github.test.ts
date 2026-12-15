/**
 * Real GitHub connection: verify a personal access token, seal it in the vault, and
 * prove the next task talks to the API with that token instead of the simulator.
 *
 * Uses the real GitHubConnector + FetchTransport + node:http mock GitHub server, so the
 * whole production path is exercised; only the credential's baseUrl points at the mock.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { GitHubConnector, verifyGitHubToken } from '../src/core/connectors/github';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger, TransportError, type HttpRequest, type HttpResponse, type HttpTransport } from '../src/core/net/transport';
import { MOCK_GITHUB_TOKEN, startMockGitHub, type MockGitHub } from './helpers/mock-github';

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

function makeStore(secrets = new MemorySecretStore(), transport: HttpTransport = new FetchTransport({ configuredBases: [mock.baseUrl], ledger: new RequestLedger() })) {
  const connectors = new ConnectorRegistry({ adapters: [new GitHubConnector()] });
  const store = new OmniStore({
    persist: false,
    connectors,
    transport,
    secretStore: secrets,
    readSecret: (ref) => secrets.get(ref),
  });
  return { store, secrets };
}

describe('verifyGitHubToken', () => {
  it('accepts a valid token and reports the login and scopes', async () => {
    const transport = new FetchTransport({ configuredBases: [mock.baseUrl], ledger: new RequestLedger() });
    const result = await verifyGitHubToken(transport, MOCK_GITHUB_TOKEN, mock.baseUrl);
    expect(result).toMatchObject({ ok: true, login: 'mock-user' });
    if (result.ok) expect(result.scopes).toEqual(['repo', 'read:org']);
  });

  it('rejects empty or malformed tokens without any request', async () => {
    const transport = new FetchTransport({ configuredBases: [mock.baseUrl], ledger: new RequestLedger() });
    for (const token of ['', '   ', 'bad token with spaces', 'x'.repeat(600)]) {
      const result = await verifyGitHubToken(transport, token, mock.baseUrl);
      expect(result.ok).toBe(false);
    }
    expect(mock.requests.length).toBe(0);
  });

  it('maps a 401 to CONN_TOKEN_EXPIRED and a timeout to NET_TIMEOUT', async () => {
    const unauthorised: HttpTransport = {
      request: async () => ({ status: 401, headers: {}, body: '{}', bytes: 2, durationMs: 1 }) as HttpResponse,
    };
    const invalid = await verifyGitHubToken(unauthorised, 'ghp_bad', undefined);
    expect(invalid).toMatchObject({ ok: false, errorCode: 'CONN_TOKEN_EXPIRED' });

    const timingOut: HttpTransport = {
      request: async (_request: HttpRequest) => {
        throw new TransportError('NET_TIMEOUT', 'timed out');
      },
    };
    const network = await verifyGitHubToken(timingOut, 'ghp_fine', undefined);
    expect(network).toMatchObject({ ok: false, errorCode: 'NET_TIMEOUT' });
  });
});

describe('connectWithToken', () => {
  it('seals the token, records only its reference, and marks the credential real', async () => {
    const { store, secrets } = makeStore();
    const result = await store.connectWithToken({
      service: 'github',
      name: 'GitHub · mock-user',
      scope: ['read:repo'],
      token: MOCK_GITHUB_TOKEN,
      baseUrl: mock.baseUrl,
    });
    expect(result).toMatchObject({ ok: true, account: 'mock-user' });
    const credential = store.state.credentials.find((entry) => entry.tokenRef.startsWith('vault:connector:github:'));
    expect(credential).toBeTruthy();
    expect(credential?.demo).toBeUndefined();
    expect(credential?.credentialType).toBe('Personal access token (GitHub)');
    expect(credential?.scope).toEqual(expect.arrayContaining(['read:repo', 'repo', 'read:org']));
    // The token lives in the vault, never in the store snapshot or the audit trail.
    expect(await secrets.get(credential!.tokenRef)).toBe(MOCK_GITHUB_TOKEN);
    expect(JSON.stringify(store.state)).not.toContain(MOCK_GITHUB_TOKEN);
    expect(store.state.settings.egress.github).toBe(true);
    const audit = store.state.audit.filter((event) => event.action === 'credential.connect').pop();
    expect(audit?.result).toBe('success');
    expect(audit?.paramsMasked.account).toBe('mock-user');
  });

  it('rejects an invalid token without creating a credential', async () => {
    const transport: HttpTransport = {
      request: async () => ({ status: 401, headers: {}, body: '{}', bytes: 2, durationMs: 1 }) as HttpResponse,
    };
    const { store, secrets } = makeStore(new MemorySecretStore(), transport);
    const before = store.state.credentials.length;
    const result = await store.connectWithToken({
      service: 'github',
      name: 'GitHub · bad',
      scope: ['read:repo'],
      token: 'ghp_wrong',
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'CONN_TOKEN_EXPIRED' });
    expect(store.state.credentials.length).toBe(before);
    expect(await secrets.get('vault:connector:github:anything')).toBeNull();
    expect(store.state.audit.some((event) => event.action === 'credential.connect' && event.result === 'failure')).toBe(true);
  });

  it('a connected GitHub is used for real connector calls, ahead of the demo credential', async () => {
    const { store } = makeStore();
    const connected = await store.connectWithToken({
      service: 'github',
      name: 'GitHub · mock-user',
      scope: ['read:repo', 'write:pr'],
      token: MOCK_GITHUB_TOKEN,
      baseUrl: mock.baseUrl,
    });
    expect(connected.ok).toBe(true);

    store.sendPrompt('Review the pull requests in acme/omni-web', 'agent-ada');
    store.tick(Date.now() + 1000);
    await flush();
    store.tick(Date.now() + 2000);
    for (let step = 0; step < 20; step += 1) {
      await flush();
      const task = store.state.tasks[store.state.tasks.length - 1];
      if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
      if (task?.status === 'awaitingApproval') {
        const approval = store.state.approvals.find((entry) => entry.taskId === task.id && entry.status === 'pending');
        if (approval) store.approve(approval.id);
      }
      store.tick(Date.now() + 5000 + step * 2000);
    }
    const task = store.state.tasks[store.state.tasks.length - 1];
    const pulls = mock.requests.find((request) => request.path.includes('/pulls') && !request.path.includes('/pulls/'));
    expect(pulls, 'the mock GitHub should have received the real PR list call').toBeTruthy();
    expect(pulls?.headers.authorization).toBe(`Bearer ${MOCK_GITHUB_TOKEN}`);
    expect(mock.violations).toEqual([]);
    // The task used real data, and the demo-fallback audit note was not written for it.
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
    const doneStep = task?.steps.find((step) => step.status === 'done');
    expect(JSON.stringify(doneStep?.output ?? {})).not.toContain('"simulated":true');
  });

  it('revoking the credential seals it away so the next call cannot use the token', async () => {
    const { store, secrets } = makeStore();
    await store.connectWithToken({ service: 'github', name: 'GitHub · mock-user', scope: ['read:repo'], token: MOCK_GITHUB_TOKEN, baseUrl: mock.baseUrl });
    const credential = store.state.credentials.find((entry) => entry.tokenRef.startsWith('vault:connector:github:'));
    expect(credential).toBeTruthy();
    store.revokeCredential(credential!.id);
    await flush();
    expect(await secrets.get(credential!.tokenRef)).toBeNull();
    expect(store.state.credentials.find((entry) => entry.id === credential!.id)?.status).toBe('revoked');
  });
});

describe('real connection never silently falls back to the simulator', () => {
  it('a real GitHub credential whose token disappeared fails the step honestly', async () => {
    const { store, secrets } = makeStore();
    const connected = await store.connectWithToken({
      service: 'github',
      name: 'GitHub · mock-user',
      scope: ['read:repo'],
      token: MOCK_GITHUB_TOKEN,
      baseUrl: mock.baseUrl,
    });
    expect(connected.ok).toBe(true);
    const credential = store.state.credentials.find((entry) => entry.tokenRef.startsWith('vault:connector:github:'));
    expect(credential).toBeTruthy();
    // The vault loses the token (e.g. keychain unavailable on a fresh profile).
    await secrets.forget(credential!.tokenRef);
    mock.requests.length = 0;

    store.sendPrompt('Review the pull requests in acme/omni-web', 'agent-ada');
    store.tick(Date.now() + 1000);
    await flush();
    store.tick(Date.now() + 2000);
    for (let step = 0; step < 10; step += 1) {
      await flush();
      const task = store.state.tasks[store.state.tasks.length - 1];
      if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
      store.tick(Date.now() + 5000 + step * 2000);
    }
    const task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.status).toBe('failed');
    const failedStep = task?.steps.find((entry) => entry.errorCode);
    expect(failedStep?.errorCode).toBe('CONN_NOT_CONNECTED');
    expect(JSON.stringify(task?.steps ?? [])).not.toContain('"simulated":true');
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
    expect(mock.requests.length).toBe(0);
  });
});
