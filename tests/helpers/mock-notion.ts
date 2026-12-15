/**
 * Minimal Notion API double for connector tests: a real node:http server exercised
 * through FetchTransport. Records every request and flags any token leak into a URL
 * or request body.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const MOCK_NOTION_TOKEN = 'secret_notion_test_token_do_not_leak_24680';

export interface NotionRecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  json: Record<string, unknown> | null;
}

export interface MockNotion {
  url: string;
  requests: NotionRecordedRequest[];
  violations: string[];
  reset(): void;
  close(): Promise<void>;
}

export async function startMockNotion(): Promise<MockNotion> {
  const state: MockNotion = {
    url: '',
    requests: [],
    violations: [],
    reset() {
      state.requests.length = 0;
      state.violations.length = 0;
    },
    close: async () => undefined,
  };

  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      let body = '';
      req.on('data', (chunk) => {
        body += String(chunk);
      });
      req.on('end', () => resolve(body));
    });

  const send = (res: ServerResponse, status: number, payload: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };

  const server: Server = createServer(async (req, res) => {
    const rawUrl = req.url ?? '/';
    const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
    const path = parsedUrl.pathname;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers[key.toLowerCase()] = value;
    }
    const body = await readBody(req);
    let json: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(body) as unknown;
      json = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    state.requests.push({ method: req.method ?? 'GET', path, headers, body, json });
    if (rawUrl.includes(MOCK_NOTION_TOKEN) || body.includes(MOCK_NOTION_TOKEN)) state.violations.push(`token leaked in ${rawUrl}`);

    if (headers.authorization !== `Bearer ${MOCK_NOTION_TOKEN}`) {
      send(res, 401, { object: 'error', code: 'unauthorized', message: 'API token is invalid.' });
      return;
    }

    if (req.method === 'GET' && path === '/v1/users/me') {
      send(res, 200, { object: 'user', id: 'user-1', name: 'Omni Bot', type: 'bot' });
      return;
    }

    if (req.method === 'POST' && path === '/v1/search') {
      const query = typeof json?.query === 'string' ? json.query.toLowerCase() : '';
      const filter = json?.filter as { value?: string } | undefined;
      const databases = [
        { object: 'database', id: 'db-weekly', title: [{ plain_text: 'Weekly' }], url: 'https://notion.so/db-weekly' },
      ].filter((database) => !query || database.title[0]?.plain_text.toLowerCase().includes(query) || 'weekly'.includes(query));
      const pages = [
        {
          object: 'page',
          id: 'page-roadmap',
          url: 'https://notion.so/page-roadmap',
          properties: { Name: { type: 'title', title: [{ plain_text: 'Roadmap 2026' }] } },
        },
      ].filter((page) => !query || 'roadmap 2026'.toLowerCase().includes(query) || query.includes('roadmap'));
      const results = filter?.value === 'database' ? databases : filter?.value === 'page' ? pages : [...pages, ...databases];
      send(res, 200, { object: 'list', results, has_more: false, next_cursor: null });
      return;
    }

    if (req.method === 'GET' && path === '/v1/pages/page-roadmap') {
      send(res, 200, {
        object: 'page',
        id: 'page-roadmap',
        url: 'https://notion.so/page-roadmap',
        properties: { Name: { type: 'title', title: [{ plain_text: 'Roadmap 2026' }] } },
      });
      return;
    }

    if (req.method === 'GET' && path === '/v1/blocks/page-roadmap/children') {
      send(res, 200, {
        object: 'list',
        results: [
          { object: 'block', id: 'b1', type: 'heading_2' },
          { object: 'block', id: 'b2', type: 'paragraph' },
          { object: 'block', id: 'b3', type: 'paragraph' },
        ],
        has_more: false,
      });
      return;
    }

    if (req.method === 'POST' && path === '/v1/databases/db-weekly/query') {
      send(res, 200, {
        object: 'list',
        results: [
          {
            object: 'page',
            id: 'row-1',
            url: 'https://notion.so/row-1',
            properties: {
              Name: { type: 'title', title: [{ plain_text: '发布检查清单' }] },
              Status: { type: 'status', status: { name: 'Done' } },
              Owner: { type: 'select', select: { name: 'Ada' } },
              Date: { type: 'date', date: { start: '2026-12-14' } },
            },
          },
          {
            object: 'page',
            id: 'row-2',
            url: 'https://notion.so/row-2',
            properties: {
              Name: { type: 'title', title: [{ plain_text: '本周回顾' }] },
              Status: { type: 'status', status: { name: 'In progress' } },
              Tags: { type: 'multi_select', multi_select: [{ name: 'weekly' }, { name: 'review' }] },
            },
          },
        ],
        has_more: false,
        next_cursor: null,
      });
      return;
    }

    if (req.method === 'GET' && path === '/v1/databases/db-weekly') {
      send(res, 200, {
        object: 'database',
        id: 'db-weekly',
        title: [{ plain_text: 'Weekly' }],
        properties: { Name: { type: 'title' }, Date: { type: 'date' } },
      });
      return;
    }

    if (req.method === 'POST' && path === '/v1/pages') {
      send(res, 200, { object: 'page', id: 'page-new-1', url: 'https://notion.so/page-new-1' });
      return;
    }

    if (req.method === 'PATCH' && path === '/v1/blocks/page-roadmap/children') {
      send(res, 200, { object: 'list', results: [{ object: 'block', id: 'block-new-1' }] });
      return;
    }

    send(res, 404, { object: 'error', code: 'object_not_found', message: 'Not found' });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  state.url = `http://127.0.0.1:${address.port}`;
  state.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return state;
}
