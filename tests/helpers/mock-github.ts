/**
 * A dependency-free `node:http` stand-in for the GitHub REST API.
 *
 * It is intentionally a *server*, not a fetch stub: the connector is exercised
 * through the real `FetchTransport`, so request building, header casing, body
 * encoding, streaming and the loopback/configured-base URL class all go through
 * the production path. The mock also asserts the security properties from the
 * inside — every request is checked for the bearer header, the API media type,
 * the version header, a User-Agent, and for the token appearing in the URL or
 * body. Any breach is recorded in `violations`, which the tests assert is empty.
 *
 * Scenario repos are route-based rather than header-based because the adapter
 * never sees test hooks: `acme/flaky` answers 401 once, `acme/limited` answers 429
 * with Retry-After, `acme/exhausted` answers the "403 but really rate limited"
 * shape, and so on.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const MOCK_GITHUB_TOKEN = 'ghp_test_token_do_not_leak_1234567890';

export interface RecordedRequest {
  method: string;
  url: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
}

export interface MockGitHub {
  baseUrl: string;
  port: number;
  token: string;
  requests: RecordedRequest[];
  violations: string[];
  reset(): void;
  close(): Promise<void>;
}

/** Path of the giant fixture diff: >100 KB, the size a real PR can reach. */
export const GIANT_DIFF_BYTES_FLOOR = 100_000;

interface FixturePr {
  number: number;
  title: string;
  state: string;
  draft: boolean;
  user: { login: string };
  head: { ref: string };
  base: { ref: string };
  updated_at: string;
  html_url: string;
  body: string;
}

function makePrs(count: number): FixturePr[] {
  const prs: FixturePr[] = [];
  for (let index = 0; index < count; index += 1) {
    const number = 401 + index;
    prs.push({
      number,
      title: `Fix: connector fixture #${number}`,
      state: 'open',
      draft: index % 3 === 0,
      user: { login: index % 2 === 0 ? 'ada' : 'maya' },
      head: { ref: `feature/fixture-${number}` },
      base: { ref: 'main' },
      updated_at: '2026-01-02T03:04:05Z',
      html_url: `https://github.example.com/acme/omni-web/pull/${number}`,
      body: 'A body that is deliberately large enough to notice if it is stored in a summary.',
    });
  }
  return prs;
}

function makeIssues(): Record<string, unknown>[] {
  return [
    { number: 71, title: 'Crash on start', state: 'open', user: { login: 'ada' }, labels: [{ name: 'bug' }], comments: 2, updated_at: '2026-01-02T03:04:05Z', html_url: 'https://github.example.com/acme/omni-web/issues/71' },
    { number: 72, title: 'Docs gap', state: 'open', user: { login: 'maya' }, labels: [{ name: 'docs' }, { name: 'p2' }], comments: 0, updated_at: '2026-01-02T03:04:05Z', html_url: 'https://github.example.com/acme/omni-web/issues/72' },
    // Two pull requests: /issues returns these too and issue.list must filter them.
    { number: 73, title: 'PR that looks like an issue', state: 'open', user: { login: 'ada' }, labels: [], comments: 4, updated_at: '2026-01-02T03:04:05Z', html_url: 'https://github.example.com/acme/omni-web/pull/73', pull_request: { url: 'https://api.github.example.com/repos/acme/omni-web/pulls/73' } },
    { number: 74, title: 'Flaky fixture', state: 'open', user: { login: 'maya' }, labels: [{ name: 'needs-repro' }], comments: 1, updated_at: '2026-01-02T03:04:05Z', html_url: 'https://github.example.com/acme/omni-web/issues/74' },
    { number: 75, title: 'Another PR', state: 'open', user: { login: 'ada' }, labels: [], comments: 0, updated_at: '2026-01-02T03:04:05Z', html_url: 'https://github.example.com/acme/omni-web/pull/75', pull_request: { url: 'https://api.github.example.com/repos/acme/omni-web/pulls/75' } },
    { number: 76, title: 'Feature request', state: 'open', user: { login: 'maya' }, labels: [], comments: 0, updated_at: '2026-01-02T03:04:05Z', html_url: 'https://github.example.com/acme/omni-web/issues/76' },
  ];
}

function makeFiles(count: number): Record<string, unknown>[] {
  const files: Record<string, unknown>[] = [];
  for (let index = 0; index < count; index += 1) {
    files.push({
      filename: `src/generated/file-${index}.ts`,
      status: index % 3 === 0 ? 'modified' : 'added',
      additions: (index + 1) * 3,
      deletions: index,
      changes: (index + 1) * 3 + index,
      patch: `@@ -1,3 +1,3 @@\n-const value = ${index};\n+const value = ${index + 1};\n`,
    });
  }
  return files;
}

function makeGiantDiff(): string {
  const parts: string[] = [];
  for (let index = 0; index < 500; index += 1) {
    parts.push(
      [
        `diff --git a/src/generated/file-${index}.ts b/src/generated/file-${index}.ts`,
        `--- a/src/generated/file-${index}.ts`,
        `+++ b/src/generated/file-${index}.ts`,
        '@@ -1,4 +1,4 @@',
        `-export const generated${index} = 'old value ${index}';`,
        `+export const generated${index} = 'new value ${index}';`,
        '',
      ].join('\n'),
    );
  }
  return parts.join('\n');
}

const GIANT_DIFF = makeGiantDiff();

function headerOf(request: RecordedRequest, name: string): string {
  return request.headers[name] ?? '';
}

export async function startMockGitHub(options: { port?: number; token?: string } = {}): Promise<MockGitHub> {
  const token = options.token ?? MOCK_GITHUB_TOKEN;
  const requests: RecordedRequest[] = [];
  const violations: string[] = [];
  let origin = '';
  let flakyUnauthorizedServed = false;

  const record = (request: RecordedRequest): void => {
    requests.push(request);

    const authorization = headerOf(request, 'authorization');
    if (authorization !== `Bearer ${token}`) {
      violations.push(`${request.method} ${request.path}: authorization header is missing or carries a different token`);
    }
    if (!headerOf(request, 'accept').includes('application/vnd.github')) {
      violations.push(`${request.method} ${request.path}: missing GitHub media type in Accept`);
    }
    if (headerOf(request, 'x-github-api-version') !== '2022-11-28') {
      violations.push(`${request.method} ${request.path}: missing or wrong X-GitHub-Api-Version`);
    }
    if (!headerOf(request, 'user-agent')) {
      violations.push(`${request.method} ${request.path}: missing User-Agent`);
    }
    if (request.url.includes(token) || request.body.includes(token)) {
      violations.push(`${request.method} ${request.path}: token appeared in the URL or request body`);
    }
    if (/[?&](access_token|token)=/.test(request.url)) {
      violations.push(`${request.method} ${request.path}: token-like query parameter in the URL`);
    }
    if (request.body && !headerOf(request, 'content-type').includes('application/json')) {
      violations.push(`${request.method} ${request.path}: write body was not sent as application/json`);
    }
  };

  const scenarioResponse = (
    request: RecordedRequest,
    repo: string,
  ): { status: number; payload: unknown; headers?: Record<string, string> } | null => {
    if (request.method !== 'GET' || !request.path.endsWith('/pulls')) return null;
    switch (repo) {
      case 'acme/flaky':
        if (!flakyUnauthorizedServed) {
          flakyUnauthorizedServed = true;
          return { status: 401, payload: { message: 'Bad credentials' }, headers: { 'www-authenticate': 'Bearer' } };
        }
        return { status: 200, payload: makePrs(7) };
      case 'acme/limited':
        return { status: 429, payload: { message: 'API rate limit exceeded' }, headers: { 'retry-after': '2' } };
      case 'acme/exhausted':
        return {
          status: 403,
          payload: { message: 'API rate limit exceeded for installation' },
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60),
          },
        };
      case 'acme/forbidden':
        return { status: 403, payload: { message: 'Resource not accessible by integration' } };
      case 'acme/secondary':
        // Secondary rate limit shape: 403 + Retry-After, remaining NOT zero.
        return {
          status: 403,
          payload: { message: 'You have exceeded a secondary rate limit' },
          headers: { 'retry-after': '3' },
        };
      case 'acme/missing':
        return { status: 404, payload: { message: 'Not Found' } };
      case 'acme/broken':
        return { status: 500, payload: { message: 'Server Error' } };
      default:
        return null;
    }
  };

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const rawUrl = req.url ?? '/';
    const parsed = new URL(rawUrl, 'http://127.0.0.1');
    const query: Record<string, string> = {};
    parsed.searchParams.forEach((value, key) => {
      query[key] = value;
    });

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    const body = Buffer.concat(chunks).toString('utf8');

    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers[key.toLowerCase()] = value;
      else if (Array.isArray(value)) headers[key.toLowerCase()] = value.join(', ');
    }

    const recorded: RecordedRequest = { method, url: rawUrl, path: parsed.pathname, query, headers, body };
    record(recorded);

    const segments = parsed.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
    if (segments.length === 1 && segments[0] === 'user' && method === 'GET') {
      json(res, 200, { login: 'mock-user', name: 'Mock User' }, { 'x-oauth-scopes': 'repo, read:org' });
      return;
    }
    if (segments[0] !== 'repos' || !segments[1] || !segments[2]) {
      json(res, 404, { message: 'Not Found' });
      return;
    }
    const repo = `${segments[1]}/${segments[2]}`;
    const rest = segments.slice(3);

    const scenario = scenarioResponse(recorded, repo);
    if (scenario) {
      json(res, scenario.status, scenario.payload, scenario.headers);
      return;
    }

    // A forged/foreign Link: the adapter must not follow this.
    if (repo === 'acme/evil-link' && method === 'GET' && rest.length === 1 && rest[0] === 'pulls') {
      json(res, 200, makePrs(2), {
        link: '<https://evil.example/steal?page=2>; rel="next"',
      });
      return;
    }

    // 409 on a write, for the conflict mapping.
    if (repo === 'acme/conflict' && method === 'PATCH' && rest[0] === 'issues' && rest[1] === '77') {
      json(res, 409, { message: 'Conflict' });
      return;
    }

    if (method === 'GET' && rest.length === 0) {
      json(res, 200, {
        full_name: repo,
        default_branch: 'main',
        private: false,
        archived: false,
        stargazers_count: 128,
        open_issues_count: 7,
        html_url: `https://github.example.com/${repo}`,
        pushed_at: '2026-01-02T03:04:05Z',
        body: 'repo body that must not be stored',
      });
      return;
    }

    if (method === 'GET' && rest.length === 1 && rest[0] === 'pulls') {
      const all = repo === 'acme/big' ? makePrs(130) : makePrs(7);
      if (query.state === 'closed') {
        json(res, 200, []);
        return;
      }
      paginate(res, all, query, parsed.pathname);
      return;
    }

    if (method === 'GET' && rest.length === 3 && rest[0] === 'pulls' && rest[2] === 'files') {
      json(res, 200, makeFiles(14));
      return;
    }

    if (method === 'GET' && rest.length === 2 && rest[0] === 'pulls') {
      if (headerOf(recorded, 'accept').includes('application/vnd.github.diff')) {
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'content-length': Buffer.byteLength(GIANT_DIFF),
        });
        res.end(GIANT_DIFF);
        return;
      }
      json(res, 200, { number: Number(rest[1]), title: 'Fixture PR', state: 'open', body: 'PR body' });
      return;
    }

    if (method === 'POST' && rest.length === 3 && rest[0] === 'pulls' && rest[2] === 'reviews') {
      const payload = asJsonObject(body);
      const event = typeof payload?.event === 'string' ? payload.event : '';
      if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(event)) {
        json(res, 422, {
          message: 'Validation Failed',
          errors: [{ resource: 'PullRequestReview', field: 'event', code: 'invalid' }],
        });
        return;
      }
      if (event === 'REQUEST_CHANGES' && (typeof payload?.body !== 'string' || !payload.body.trim())) {
        json(res, 422, {
          message: 'Validation Failed',
          errors: [{ resource: 'PullRequestReview', field: 'body', code: 'missing' }],
        });
        return;
      }
      const comments = Array.isArray(payload?.comments) ? payload.comments : [];
      json(res, 201, {
        id: 9001,
        state: event,
        submitted_at: '2026-01-02T03:04:05Z',
        html_url: `https://github.example.com/${repo}/pull/${rest[1]}#pullrequestreview-9001`,
        comments: comments.length,
      });
      return;
    }

    if (method === 'GET' && rest.length === 1 && rest[0] === 'issues') {
      paginate(res, makeIssues(), query, parsed.pathname);
      return;
    }

    if (method === 'POST' && rest.length === 1 && rest[0] === 'issues') {
      const payload = asJsonObject(body);
      if (typeof payload?.title !== 'string' || !payload.title.trim()) {
        json(res, 422, { message: 'Validation Failed', errors: [{ resource: 'Issue', field: 'title', code: 'missing' }] });
        return;
      }
      json(res, 201, {
        id: 88001,
        number: 80,
        title: payload.title,
        state: 'open',
        html_url: `https://github.example.com/${repo}/issues/80`,
        created_at: '2026-01-02T03:04:05Z',
        user: { login: 'mock-user' },
        labels: [],
      });
      return;
    }

    if (method === 'POST' && rest.length === 3 && rest[0] === 'issues' && rest[2] === 'comments') {
      const payload = asJsonObject(body);
      if (typeof payload?.body !== 'string' || !payload.body.trim()) {
        json(res, 422, { message: 'Validation Failed', errors: [{ resource: 'IssueComment', field: 'body', code: 'missing' }] });
        return;
      }
      json(res, 201, {
        id: 501,
        html_url: `https://github.example.com/${repo}/issues/${rest[1]}#issuecomment-501`,
        created_at: '2026-01-02T03:04:05Z',
      });
      return;
    }

    if (method === 'POST' && rest.length === 3 && rest[0] === 'issues' && rest[2] === 'labels') {
      const payload = asJsonObject(body);
      const labels = Array.isArray(payload?.labels) ? payload.labels.filter((label): label is string => typeof label === 'string') : [];
      if (labels.length === 0) {
        json(res, 422, { message: 'Validation Failed', errors: [{ resource: 'Label', field: 'labels', code: 'missing' }] });
        return;
      }
      json(res, 200, labels.map((name) => ({ name, color: 'ededed' })));
      return;
    }

    if (method === 'PUT' && rest.length === 3 && rest[0] === 'pulls' && rest[2] === 'merge') {
      const payload = asJsonObject(body);
      const number = Number(rest[1]);
      if (repo === 'acme/conflict') {
        json(res, 405, { message: 'Pull Request is not mergeable' });
        return;
      }
      if (number === 74) {
        json(res, 405, { message: 'Pull Request is not mergeable' });
        return;
      }
      if (number !== 73 && number !== 75) {
        json(res, 404, { message: 'Not Found' });
        return;
      }
      const mergeMethod = typeof payload?.merge_method === 'string' ? payload.merge_method : 'merge';
      if (!['merge', 'squash', 'rebase'].includes(mergeMethod)) {
        json(res, 422, { message: 'Validation Failed', errors: [{ resource: 'PullRequest', field: 'merge_method', code: 'invalid' }] });
        return;
      }
      json(res, 200, { sha: `merge-${number}-${mergeMethod}`, merged: true, message: 'Pull Request successfully merged' });
      return;
    }

    if (method === 'PATCH' && rest.length === 2 && rest[0] === 'issues') {
      const payload = asJsonObject(body);
      if (payload?.state !== 'closed') {
        json(res, 422, { message: 'Validation Failed', errors: [{ resource: 'Issue', field: 'state', code: 'invalid' }] });
        return;
      }
      json(res, 200, {
        number: Number(rest[1]),
        state: 'closed',
        state_reason: typeof payload.state_reason === 'string' ? payload.state_reason : 'completed',
        closed_at: '2026-01-02T03:04:05Z',
      });
      return;
    }

    json(res, 404, { message: 'Not Found' });
  };

  const server: Server = createServer((req, res) => {
    void handler(req, res).catch(() => {
      if (!res.headersSent) json(res, 500, { message: 'Mock failure' });
      else res.end();
    });
  });

  // 4760 is the documented default, but the port range is shared with other
  // test helpers in this repo. Walk 476x before falling back to an ephemeral
  // port so a parallel suite can never make this one flaky.
  const candidates = options.port !== undefined ? [options.port] : [4760, 4761, 4762, 4763, 4764, 4765, 4766, 4767, 4768, 4769, 0];
  let listenError: unknown = null;
  for (const candidate of candidates) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(candidate, '127.0.0.1');
      });
      listenError = null;
      break;
    } catch (error) {
      listenError = error;
    }
  }
  if (listenError) {
    throw listenError instanceof Error ? listenError : new Error('The mock GitHub server could not bind a port');
  }
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('The mock GitHub server did not report a TCP address');
  }
  const actualPort = (address as AddressInfo).port;
  origin = `http://127.0.0.1:${actualPort}`;

  const paginate = (res: ServerResponse, items: unknown[], query: Record<string, string>, pathname: string): void => {
    const perPage = clampInt(query.per_page, 30, 1, 100);
    const page = clampInt(query.page, 1, 1, 10_000);
    const start = (page - 1) * perPage;
    const slice = items.slice(start, start + perPage);
    const headers: Record<string, string> = {};
    if (start + perPage < items.length) {
      const lastPage = Math.max(1, Math.ceil(items.length / perPage));
      headers.link = `<${pageUrl(pathname, query, page + 1)}>; rel="next", <${pageUrl(pathname, query, lastPage)}>; rel="last"`;
    }
    json(res, 200, slice, headers);
  };

  const pageUrl = (pathname: string, query: Record<string, string>, page: number): string => {
    const url = new URL(pathname, origin);
    for (const [key, value] of Object.entries(query)) {
      if (key === 'page') continue;
      url.searchParams.set(key, value);
    }
    url.searchParams.set('page', String(page));
    return url.href;
  };

  return {
    baseUrl: origin,
    port: actualPort,
    token,
    requests,
    violations,
    reset(): void {
      requests.length = 0;
      violations.length = 0;
      flakyUnauthorizedServed = false;
    },
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        // fetch/undici keeps sockets alive; without this afterAll can hang.
        server.closeAllConnections?.();
      });
    },
  };
}

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function asJsonObject(body: string): Record<string, unknown> | null {
  if (!body) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function json(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'x-ratelimit-remaining': '4999',
    'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
    ...extraHeaders,
  });
  res.end(body);
}
