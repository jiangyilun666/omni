/**
 * Notion read commands: “搜索 Notion：…” and “看看 Notion 数据库 Weekly 里的记录”.
 * Both are real REST calls (POST /v1/search, POST /v1/databases/:id/query) with the
 * integration token as a Bearer header, low-risk reads, missing parameters asked via
 * ClarifyCard instead of defaulted.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { NotionConnector } from '../src/core/connectors/notion';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { MOCK_NOTION_TOKEN, startMockNotion, type MockNotion } from './helpers/mock-notion';
import { detectIntent, parseNotionDatabase, parseNotionQuery, resolveStepParams } from '../src/core/engine/intents';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';
import '../src/features/agents/strings';
import '../src/features/approvals/strings';

let mock: MockNotion;
const flush = () => new Promise((resolve) => setTimeout(resolve, 25));
beforeAll(async () => {
  mock = await startMockNotion();
});
afterAll(async () => {
  await mock.close();
});
beforeEach(() => {
  mock.reset();
});

function makeStore() {
  const secrets = new MemorySecretStore();
  const connectors = new ConnectorRegistry({ adapters: [new NotionConnector()] });
  const transport = new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() });
  return {
    secrets,
    store: new OmniStore({ persist: false, connectors, transport, secretStore: secrets, readSecret: (ref) => secrets.get(ref), now: Date.now() }),
  };
}

async function connect(store: OmniStore) {
  const result = await store.connectWithToken({
    service: 'notion',
    name: 'Notion · Omni Test',
    scope: ['read', 'insert'],
    token: MOCK_NOTION_TOKEN,
    baseUrl: mock.url,
  });
  expect(result.ok).toBe(true);
}

async function run(store: OmniStore, prompt: string, agentId = 'agent-leo') {
  store.sendPrompt(prompt, agentId);
  store.tick(Date.now() + 1000);
  await flush();
  store.tick(Date.now() + 2000);
  await flush();
  for (let index = 0; index < 30; index += 1) {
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

describe('Notion query parsing and routing', () => {
  it('extracts the search text in Chinese and English', () => {
    expect(parseNotionQuery('搜索 Notion：发布计划')).toEqual({ query: '发布计划' });
    expect(parseNotionQuery('在 Notion 里搜一下 发布计划')).toEqual({ query: '发布计划' });
    expect(parseNotionQuery('notion 搜索 路线图')).toEqual({ query: '路线图' });
    expect(parseNotionQuery('search notion for roadmap')).toEqual({ query: 'roadmap' });
    expect(parseNotionQuery('搜索 Notion')).toEqual({});
    expect(parseNotionQuery('同步 Notion 文档')).toEqual({});
  });

  it('extracts the database name and never returns a bare connector word', () => {
    expect(parseNotionDatabase('看看 Notion 数据库 Weekly 里的记录')).toEqual({ database: 'Weekly' });
    expect(parseNotionDatabase('列出 Notion 数据库「Weekly」里的记录')).toEqual({ database: 'Weekly' });
    expect(parseNotionDatabase('query notion database Weekly rows')).toEqual({ database: 'Weekly' });
    expect(parseNotionDatabase('看看 Notion 数据库里的记录')).toEqual({});
    expect(parseNotionDatabase('数据库里的记录')).toEqual({});
    expect(parseNotionDatabase('看看 acme/omni-web 的 issue')).toEqual({});
  });

  it('routes the new Notion intents and keeps sync/weekly intent intact', () => {
    expect(detectIntent('搜索 Notion：发布计划').intent.id).toBe('searchNotion');
    expect(detectIntent('在 Notion 里搜一下 发布计划').intent.id).toBe('searchNotion');
    expect(detectIntent('search notion for roadmap').intent.id).toBe('searchNotion');
    expect(detectIntent('看看 Notion 数据库 Weekly 里的记录').intent.id).toBe('queryNotion');
    expect(detectIntent('query notion database Weekly rows').intent.id).toBe('queryNotion');
    expect(detectIntent('同步 Notion 文档').intent.id).toBe('syncNotion');
    expect(detectIntent('写一份周报').intent.id).toBe('weeklyReport');
  });

  it('resolveStepParams injects only declared fields', () => {
    expect(resolveStepParams('searchNotion', '搜索 Notion：发布计划', { query: '' })).toEqual({ query: '发布计划' });
    expect(resolveStepParams('searchNotion', '搜索 Notion：发布计划', { other: 'x' })).toEqual({ other: 'x' });
    expect(resolveStepParams('queryNotion', '看看 Notion 数据库 Weekly 里的记录', { database: '', rows: 10 })).toEqual({
      database: 'Weekly',
      rows: 10,
    });
  });
});

describe('Notion search/query through the real connector', () => {
  it('searches pages and databases with a real POST /v1/search', async () => {
    const { store } = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const task = await run(store, '搜索 Notion：Roadmap');
    expect(task?.intentId).toBe('searchNotion');
    expect(task?.status).toBe('succeeded');
    const post = mock.requests.find((request) => request.method === 'POST' && request.path === '/v1/search');
    expect(post).toBeTruthy();
    expect(post?.json).toMatchObject({ query: 'Roadmap' });
    expect(post?.headers.authorization).toBe(`Bearer ${MOCK_NOTION_TOKEN}`);
    expect(post?.headers['notion-version']).toBe('2022-06-28');
    const output = task?.steps[0]?.output as { data?: { query?: string; count?: number; results?: { title?: string }[] } } | undefined;
    expect(output?.data?.query).toBe('Roadmap');
    expect(output?.data?.count).toBeGreaterThan(0);
    expect(output?.data?.results?.some((entry) => entry.title === 'Roadmap 2026')).toBe(true);
    expect(mock.violations).toEqual([]);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
  });

  it('queries database rows and summarises their properties', async () => {
    const { store } = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const task = await run(store, '看看 Notion 数据库 Weekly 里的记录');
    expect(task?.intentId).toBe('queryNotion');
    expect(task?.status).toBe('succeeded');
    const search = mock.requests.find((request) => request.method === 'POST' && request.path === '/v1/search');
    const query = mock.requests.find((request) => request.method === 'POST' && request.path === '/v1/databases/db-weekly/query');
    expect(search).toBeTruthy();
    expect(query).toBeTruthy();
    expect(query?.json).toMatchObject({ page_size: 10 });
    const output = task?.steps[0]?.output as
      | { data?: { count?: number; database?: { title?: string }; rows?: { title?: string; properties?: Record<string, string> }[] } }
      | undefined;
    expect(output?.data?.database?.title).toBe('Weekly');
    expect(output?.data?.count).toBe(2);
    expect(output?.data?.rows?.[0]).toMatchObject({
      title: '发布检查清单',
      properties: { Name: '发布检查清单', Status: 'Done', Owner: 'Ada', Date: '2026-12-14' },
    });
    expect(output?.data?.rows?.[1]).toMatchObject({
      title: '本周回顾',
      properties: { Status: 'In progress', Tags: 'weekly, review' },
    });
    expect(mock.violations).toEqual([]);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
  });

  it('asks for the search text or database when missing, then plans with the answer', async () => {
    const { store } = makeStore();
    await connect(store);
    store.setLocale('zh');
    store.newSession();
    const first = store.sendPrompt('搜索 Notion', 'agent-leo') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === first);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要在 Notion 里搜索什么？']);
    expect(store.answerClarification(first, ['发布计划'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === first);
    expect(task?.prompt).toBe('搜索 Notion：发布计划');
    expect(task?.steps[0]?.input).toMatchObject({ query: '发布计划' });

    store.newSession();
    const second = store.sendPrompt('看看 Notion 数据库里的记录', 'agent-leo') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    task = store.state.tasks.find((entry) => entry.id === second);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要查看哪个 Notion 数据库？（名称或 id）']);
    expect(store.answerClarification(second, ['Weekly'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === second);
    expect(task?.prompt).toBe('看看 Notion 数据库 Weekly 里的记录');
    expect(task?.steps[0]?.input).toMatchObject({ database: 'Weekly', rows: 10 });
  });
});
