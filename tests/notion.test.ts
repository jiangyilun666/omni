/**
 * Notion connector: real REST adapter against a mock Notion API + connect flow +
 * chat → plan → confirm/approval → real page read/update through the store.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { NotionConnector, verifyNotionToken } from '../src/core/connectors/notion';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger, TransportError, type HttpTransport } from '../src/core/net/transport';
import { startMockNotion, MOCK_NOTION_TOKEN, type MockNotion } from './helpers/mock-notion';
import '../src/features/chat/strings';
import '../src/app/shell-strings';

let mock: MockNotion;
const flush = () => new Promise((resolve) => setTimeout(resolve, 25));
const transport = () => new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() });

beforeAll(async () => {
  mock = await startMockNotion();
});
afterAll(async () => {
  await mock.close();
});
beforeEach(() => {
  mock.reset();
});

function makeStore(secrets = new MemorySecretStore(), t = transport()) {
  const connectors = new ConnectorRegistry({ adapters: [new NotionConnector()] });
  const store = new OmniStore({ persist: false, connectors, transport: t, secretStore: secrets, readSecret: (ref) => secrets.get(ref) });
  return { store, secrets };
}

function run(action: string, params: Record<string, unknown>, token: string | null = MOCK_NOTION_TOKEN) {
  return new NotionConnector().execute(
    { service: 'notion', action, resource: String(params.page ?? params.database ?? 'notion'), params },
    {
      tokenRef: 'vault:connector:notion:test',
      baseUrl: mock.url,
      transport: transport(),
      readSecret: async () => token,
    },
  );
}

describe('verifyNotionToken', () => {
  it('accepts a valid token and reports the integration name', async () => {
    const result = await verifyNotionToken(transport(), MOCK_NOTION_TOKEN, mock.url);
    expect(result).toMatchObject({ ok: true, name: 'Omni Bot' });
  });

  it('maps a 401 to CONN_TOKEN_EXPIRED, malformed to an error and timeout to NET_TIMEOUT', async () => {
    expect(await verifyNotionToken(transport(), 'wrong-token', mock.url)).toMatchObject({ ok: false, errorCode: 'CONN_TOKEN_EXPIRED' });
    expect(await verifyNotionToken(transport(), 'bad token with spaces', mock.url)).toMatchObject({ ok: false });
    const timingOut: HttpTransport = {
      request: async () => {
        throw new TransportError('NET_TIMEOUT', 'timed out');
      },
    };
    expect(await verifyNotionToken(timingOut, 'secret_fine', undefined)).toMatchObject({ ok: false, errorCode: 'NET_TIMEOUT' });
  });
});

describe('NotionConnector actions', () => {
  it('notion.read finds a page by name, then summarises its blocks', async () => {
    const result = await run('notion.read', { page: 'Roadmap 2026', blocks: 42 });
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ id: 'page-roadmap', title: 'Roadmap 2026', block_count: 3 });
    expect((result.data as { block_types: Record<string, number> }).block_types).toEqual({ heading_2: 1, paragraph: 2 });
    expect(mock.requests.some((request) => request.path === '/v1/search')).toBe(true);
    expect(mock.requests.some((request) => request.path === '/v1/blocks/page-roadmap/children')).toBe(true);
    expect(mock.violations).toEqual([]);
  });

  it('notion.read accepts a raw page id and lists pages when no name is given', async () => {
    const byId = await run('notion.read', { page: '00000000-0000-0000-0000-000000000001' });
    expect(byId.ok).toBe(false); // the mock doesn't know that id → honest 404
    const byIdFiltered = await run('notion.read', { page: '00000000000000000000000000000001' });
    expect(byIdFiltered.ok).toBe(false);

    const listed = await run('notion.read', { pages: 10 });
    expect(listed.ok).toBe(true);
    const data = listed.data as { results: { title: string; object: string }[] };
    expect(data.results.length).toBeGreaterThan(0);
    expect(data.results.some((entry) => entry.title === 'Roadmap 2026')).toBe(true);
  });

  it('notion.read reports an unknown page as CONN_NOT_FOUND', async () => {
    const missing = await run('notion.read', { page: 'No Such Page' });
    expect(missing.ok).toBe(false);
    expect(missing.errorCode).toBe('CONN_NOT_FOUND');
  });

  it('notion.create finds the database by name, reads its schema and creates the page', async () => {
    const result = await run('notion.create', { database: 'Weekly', title: 'Week 50 report' });
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ page_id: 'page-new-1', database_id: 'db-weekly', title: 'Week 50 report' });
    const created = mock.requests.find((request) => request.method === 'POST' && request.path === '/v1/pages');
    expect(created?.json).toMatchObject({
      parent: { database_id: 'db-weekly' },
      properties: { Name: { title: [{ text: { content: 'Week 50 report' } }] } },
    });
    expect(mock.requests.some((request) => request.path === '/v1/databases/db-weekly')).toBe(true);
  });

  it('notion.update appends a paragraph block to a page found by name', async () => {
    const result = await run('notion.update', { page: 'Roadmap 2026', content: 'Synced by Omni' });
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ page_id: 'page-roadmap', appended_blocks: 1 });
    const patch = mock.requests.find((request) => request.method === 'PATCH' && request.path === '/v1/blocks/page-roadmap/children');
    expect(patch?.json).toMatchObject({
      children: [{ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ text: { content: 'Synced by Omni' } }] } }],
    });
  });

  it('requires a token and a valid base, and supports an unknown action honestly', async () => {
    const noToken = await run('notion.read', { page: 'Roadmap 2026' }, null);
    expect(noToken.ok).toBe(false);
    expect(noToken.errorCode).toBe('CONN_NOT_CONNECTED');
    const unsupported = await new NotionConnector().execute(
      { service: 'notion', action: 'notion.delete', resource: 'x', params: {} },
      { tokenRef: 'v', baseUrl: mock.url, transport: transport(), readSecret: async () => MOCK_NOTION_TOKEN },
    );
    expect(unsupported.ok).toBe(false);
    expect(unsupported.errorCode).toBe('CONN_BAD_RESPONSE');
    expect(mock.requests.every((request) => !request.body.includes(MOCK_NOTION_TOKEN))).toBe(true);
  });
});

describe('Notion connect flow and real sync through the store', () => {
  it('seals the token, stores the integration name and enables the notion egress switch', async () => {
    const { store, secrets } = makeStore();
    const result = await store.connectWithToken({ service: 'notion', name: 'Notion · Omni Bot', scope: ['read_content', 'insert_content'], token: MOCK_NOTION_TOKEN, baseUrl: mock.url });
    expect(result).toMatchObject({ ok: true, account: 'Omni Bot' });
    const credential = store.state.credentials.find((entry) => entry.tokenRef.startsWith('vault:connector:notion:'));
    expect(credential).toBeTruthy();
    expect(credential?.credentialType).toBe('Notion integration token');
    expect(credential?.demo).toBeUndefined();
    expect(await secrets.get(credential!.tokenRef)).toBe(MOCK_NOTION_TOKEN);
    expect(JSON.stringify(store.state)).not.toContain(MOCK_NOTION_TOKEN);
    expect(store.state.settings.egress.notion).toBe(true);
  });

  it('rejects an invalid token without creating a credential', async () => {
    const { store } = makeStore();
    const before = store.state.credentials.length;
    const result = await store.connectWithToken({ service: 'notion', name: 'Notion', scope: ['read_content'], token: 'wrong', baseUrl: mock.url });
    expect(result).toMatchObject({ ok: false, errorCode: 'CONN_TOKEN_EXPIRED' });
    expect(store.state.credentials.length).toBe(before);
  });

  it('“在 Notion 同步 Roadmap 2026 文档” reads and appends through the real API after approval', async () => {
    const { store } = makeStore();
    const connected = await store.connectWithToken({ service: 'notion', name: 'Notion · Omni Bot', scope: ['read_content', 'insert_content'], token: MOCK_NOTION_TOKEN, baseUrl: mock.url });
    expect(connected.ok).toBe(true);
    mock.requests.length = 0;
    store.sendPrompt('在 Notion 同步 Roadmap 2026 文档', 'agent-leo');
    store.tick(Date.now() + 1000);
    await flush();
    store.tick(Date.now() + 2000);
    await flush();
    for (let step = 0; step < 24; step += 1) {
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
    expect(task?.intentId).toBe('syncNotion');
    expect(mock.requests.some((request) => request.path === '/v1/search')).toBe(true);
    expect(mock.requests.some((request) => request.path === '/v1/blocks/page-roadmap/children')).toBe(true);
    const patch = mock.requests.find((request) => request.method === 'PATCH' && request.path === '/v1/blocks/page-roadmap/children');
    expect(patch?.json).toMatchObject({
      children: [{ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ text: { content: 'Updated by Omni' } }] } }],
    });
    expect(task?.status).toBe('succeeded');
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
    expect(mock.violations).toEqual([]);
  });
});
