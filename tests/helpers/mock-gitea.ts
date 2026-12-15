/**
 * Minimal self-hosted Gitea API double: a real node:http server exercised through
 * FetchTransport. Records requests and flags any token leak into URL or body.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const MOCK_GITEA_TOKEN = 'gitea_pat_test_token_do_not_leak_13579';

export interface GiteaRecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
}

export interface MockGitea {
  url: string;
  requests: GiteaRecordedRequest[];
  violations: string[];
  reset(): void;
  close(): Promise<void>;
}

export async function startMockGitea(): Promise<MockGitea> {
  const state: MockGitea = {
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
    const query: Record<string, string> = {};
    for (const [key, value] of parsedUrl.searchParams.entries()) query[key] = value;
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
    state.requests.push({ method: req.method ?? 'GET', path, query, headers, body });
    if (rawUrl.includes(MOCK_GITEA_TOKEN) || body.includes(MOCK_GITEA_TOKEN)) state.violations.push(`token leaked in ${rawUrl}`);

    if (headers.authorization !== `token ${MOCK_GITEA_TOKEN}`) {
      send(res, 401, { message: 'token is required' });
      return;
    }
    if (req.method === 'GET' && path === '/api/v1/user') {
      send(res, 200, { id: 7, login: 'gitea-user', full_name: 'Gitea User', email: 'gitea@example.test' });
      return;
    }
    if (req.method === 'GET' && path === '/api/v1/repos/acme/omni-web') {
      send(res, 200, {
        full_name: 'acme/omni-web',
        default_branch: 'main',
        private: false,
        archived: false,
        open_issues_count: 2,
        html_url: 'https://gitea.example.test/acme/omni-web',
      });
      return;
    }
    if (req.method === 'GET' && path === '/api/v1/repos/acme/omni-web/issues') {
      send(res, 200, [
        {
          number: 71,
          title: 'Self-hosted crash on start',
          state: query.state === 'closed' ? 'closed' : 'open',
          labels: [{ name: 'bug' }],
          comments: 2,
          updated_at: '2026-12-14T03:04:05Z',
          html_url: 'https://gitea.example.test/acme/omni-web/issues/71',
        },
        {
          number: 72,
          title: 'Docs gap',
          state: 'open',
          labels: [{ name: 'docs' }, { name: 'p2' }],
          comments: 0,
          updated_at: '2026-12-13T03:04:05Z',
          html_url: 'https://gitea.example.test/acme/omni-web/issues/72',
        },
        {
          number: 73,
          title: 'PR that looks like an issue',
          state: 'open',
          labels: [],
          comments: 1,
          updated_at: '2026-12-12T03:04:05Z',
          html_url: 'https://gitea.example.test/acme/omni-web/pulls/73',
          pull_request: { url: 'https://gitea.example.test/api/v1/repos/acme/omni-web/pulls/73' },
        },
      ]);
      return;
    }
    if (req.method === 'POST' && path === '/api/v1/repos/acme/omni-web/issues') {
      const title = typeof json?.title === 'string' ? json.title : '';
      if (!title) {
        send(res, 422, { message: 'title is required' });
        return;
      }
      send(res, 201, {
        number: 90,
        title,
        state: 'open',
        html_url: 'https://gitea.example.test/acme/omni-web/issues/90',
      });
      return;
    }
    if (req.method === 'POST' && path === '/api/v1/repos/acme/omni-web/issues/71/comments') {
      send(res, 201, { id: 501, created_at: '2026-12-14T04:00:00Z', html_url: 'https://gitea.example.test/acme/omni-web/issues/71#issuecomment-501' });
      return;
    }
    if (req.method === 'PATCH' && path === '/api/v1/repos/acme/omni-web/issues/71') {
      if (json?.state !== 'closed') {
        send(res, 422, { message: 'invalid state' });
        return;
      }
      send(res, 200, { number: 71, title: 'Self-hosted crash on start', state: 'closed', closed_at: '2026-12-14T05:00:00Z' });
      return;
    }
    send(res, 404, { message: 'Not Found' });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve(address.port);
    });
  });
  state.url = `http://127.0.0.1:${port}`;
  state.close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  return state;
}
