/**
 * End-to-end tests for the GitHub connector.
 *
 * The happy paths go through the real `FetchTransport` against a real
 * `node:http` server (`tests/helpers/mock-github.ts`), so the production request
 * path — URL class, header casing, body encoding, Link pagination — is what is
 * under test. Error mappings and transport failures use a recording transport so
 * a timeout or a `NET_TOO_LARGE` is deterministic and instant.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FetchTransport,
  RequestLedger,
  TransportError,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from '../src/core/net/transport';
import { GITHUB_CONNECTOR_ACTIONS, GitHubConnector } from '../src/core/connectors/github';
import type { ConnectorContext, ConnectorErrorCode, ConnectorResult } from '../src/core/connectors/types';
import type { ConnectorService } from '../src/core/types';
import { USER_AGENT } from '../src/core/connectors/user-agent';
import {
  GIANT_DIFF_BYTES_FLOOR,
  MOCK_GITHUB_TOKEN,
  startMockGitHub,
  type MockGitHub,
} from './helpers/mock-github';

const connector = new GitHubConnector();
let mock: MockGitHub;

beforeAll(async () => {
  mock = await startMockGitHub();
});

afterAll(async () => {
  await mock.close();
});

beforeEach(() => {
  mock.reset();
});

/* ---------------------------------------------------------------- helpers */

function makeContext(overrides: Partial<ConnectorContext> = {}): ConnectorContext {
  return {
    tokenRef: 'vault:github',
    baseUrl: mock.baseUrl,
    transport: new FetchTransport({ configuredBases: [mock.baseUrl], ledger: new RequestLedger() }),
    readSecret: async () => MOCK_GITHUB_TOKEN,
    ...overrides,
  };
}

async function execute(
  action: string,
  params: Record<string, unknown>,
  overrides: Partial<ConnectorContext> = {},
  resource = 'acme/omni-web',
): Promise<ConnectorResult> {
  return connector.execute({ service: 'github' as ConnectorService, action, resource, params }, makeContext(overrides));
}

function httpResponse(body: unknown, status = 200, headers: Record<string, string> = {}): HttpResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body) ?? '';
  return { status, headers, body: text, bytes: Buffer.byteLength(text), durationMs: 1 };
}

class RecordingTransport implements HttpTransport {
  readonly requests: HttpRequest[] = [];
  constructor(private readonly handler: (request: HttpRequest) => HttpResponse | Promise<HttpResponse>) {}
  async request(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    return this.handler(request);
  }
}

function fakeContext(transport: HttpTransport, overrides: Partial<ConnectorContext> = {}): ConnectorContext {
  return {
    tokenRef: 'vault:github',
    transport,
    readSecret: async () => MOCK_GITHUB_TOKEN,
    ...overrides,
  };
}

function expectNoToken(result: ConnectorResult): void {
  const serialised = JSON.stringify(result);
  expect(serialised).not.toContain(MOCK_GITHUB_TOKEN);
  expect(serialised).not.toContain('ghp_');
  if (result.summary) expect(JSON.stringify(result.summary)).not.toContain(MOCK_GITHUB_TOKEN);
}

/** Header contract asserted from the server's side, not from the adapter. */
function expectSecurityHeaders(request: MockGitHub['requests'][number]): void {
  expect(request.headers['authorization']).toBe(`Bearer ${MOCK_GITHUB_TOKEN}`);
  expect(request.headers['accept']).toContain('application/vnd.github');
  expect(request.headers['x-github-api-version']).toBe('2022-11-28');
  expect(request.headers['user-agent']).toBe(USER_AGENT);
  expect(request.url).not.toContain(MOCK_GITHUB_TOKEN);
}

/* ------------------------------------------------------------ action surface */

describe('GitHubConnector — action surface', () => {
  it('supports exactly the actions it implements and refuses the rest before any HTTP', async () => {
    for (const action of GITHUB_CONNECTOR_ACTIONS) expect(connector.supports(action)).toBe(true);
    expect(connector.supports('pr.merge')).toBe(true);
    expect(connector.supports('issue.delete')).toBe(false);
    expect(connector.service).toBe('github');

    const result = await execute('issue.delete', { repo: 'acme/omni-web', number: 412 });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('CONN_BAD_RESPONSE');
    expect(result.summary?.reason).toBe('unsupported-action');
    expect(mock.requests).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------- reads */

describe('GitHubConnector — reads', () => {
  it('reads a repository and stores only a bounded projection', async () => {
    const result = await execute('repo.read', { repo: 'acme/omni-web' }, {}, 'acme/omni-web');
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.data).toMatchObject({
      fullName: 'acme/omni-web',
      defaultBranch: 'main',
      private: false,
      stars: 128,
      openIssues: 7,
    });
    // The fixture has a `body` field; it must not reach the step output.
    expect(JSON.stringify(result)).not.toContain('repo body that must not be stored');
    expect(result.summary?.rateLimitRemaining).toBe(4999);
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0]?.path).toBe('/repos/acme/omni-web');
    expectSecurityHeaders(mock.requests[0] as MockGitHub['requests'][number]);
  });

  it('lists pull requests with state and per_page, following same-origin Link pages', async () => {
    const result = await execute('pr.list', { repo: 'acme/omni-web', state: 'open', per_page: 2, limit: 100 });
    expect(result.ok).toBe(true);
    const items = result.data as Array<Record<string, unknown>>;
    expect(items).toHaveLength(6);
    expect(items.map((item) => item.number)).toEqual([401, 402, 403, 404, 405, 406]);
    expect(result.summary).toMatchObject({ pages: 3, truncated: true, items: 6 });
    // 7 fixtures at 2/page is 4 pages; the hard page cap stops at 3.
    expect(mock.requests).toHaveLength(3);
    for (const request of mock.requests) {
      expect(request.path).toBe('/repos/acme/omni-web/pulls');
      expect(request.query.state).toBe('open');
      expect(request.query.per_page).toBe('2');
      expectSecurityHeaders(request);
    }
    // Internal fields (title/body) are normalised away.
    expect(items[0]).not.toHaveProperty('body');
  });

  it('caps a list at 100 items even when the server keeps offering pages', async () => {
    const result = await execute('pr.list', { repo: 'acme/big', per_page: 50, limit: 100 });
    expect(result.ok).toBe(true);
    expect(result.data as unknown[]).toHaveLength(100);
    expect(result.summary).toMatchObject({ pages: 2, truncated: true });
    expect(mock.requests.filter((request) => request.path.endsWith('/pulls'))).toHaveLength(2);
  });

  it('passes the state filter through and accepts an empty page', async () => {
    const result = await execute('pr.list', { repo: 'acme/omni-web', state: 'closed' });
    expect(result.ok).toBe(true);
    expect(result.data).toEqual([]);
    expect(mock.requests[0]?.query.state).toBe('closed');
  });

  it('does not follow a next link that points at another origin', async () => {
    const ledger = new RequestLedger();
    const transport = new FetchTransport({ configuredBases: [mock.baseUrl], ledger });
    const result = await connector.execute(
      { service: 'github', action: 'pr.list', resource: 'acme/evil-link', params: { repo: 'acme/evil-link', limit: 100, per_page: 100 } },
      makeContext({ transport }),
    );
    expect(result.ok).toBe(true);
    expect(result.data as unknown[]).toHaveLength(2);
    expect(result.summary?.truncated).toBe(true);
    expect(mock.requests).toHaveLength(1);
    expect(ledger.hosts()).toEqual([new URL(mock.baseUrl).host]);
  });

  it('summarises a giant PR diff instead of storing it', async () => {
    const result = await execute('pr.diff', { repo: 'acme/omni-web', number: 412 }, {}, 'acme/omni-web#412');
    expect(result.ok).toBe(true);
    const data = result.data as {
      files: Array<Record<string, unknown>>;
      filesTruncated: boolean;
      totals: { additions: number; deletions: number; changes: number };
      diff: { available: boolean; bytes: number; lines: number; detectedFiles: number; excerpt: string; excerptTruncated: boolean };
    };
    expect(data.files).toHaveLength(14);
    expect(data.filesTruncated).toBe(false);
    // The per-file patch is the bulk of the diff: its size is kept, its text is not.
    expect(data.files.every((file) => !('patch' in file))).toBe(true);
    expect(data.files.every((file) => typeof file.patchBytes === 'number')).toBe(true);
    expect(data.diff.available).toBe(true);
    expect(data.diff.bytes).toBeGreaterThan(GIANT_DIFF_BYTES_FLOOR);
    expect(data.diff.detectedFiles).toBe(500);
    expect(data.diff.excerpt.length).toBeLessThanOrEqual(2000);
    expect(data.diff.excerptTruncated).toBe(true);
    // The step output stays small even though the response was ~180 KB.
    expect(JSON.stringify(result).length).toBeLessThan(20_000);
    expect(JSON.stringify(result)).not.toContain('generated499');
    expect(result.summary?.diffBytes).toBe(data.diff.bytes);
    expect(JSON.stringify(result.summary).length).toBeLessThan(2_000);
  });

  it('degrades a too-large diff to a files-only summary instead of failing the step', async () => {
    const transport = new RecordingTransport((request) => {
      if (request.url.includes('/files')) {
        return httpResponse([{ filename: 'src/a.ts', status: 'modified', additions: 3, deletions: 1, changes: 4, patch: '@@' }]);
      }
      throw new TransportError('NET_TOO_LARGE', 'Response exceeded the cap', '2097152');
    });
    const result = await connector.execute(
      { service: 'github', action: 'pr.diff', resource: 'acme/omni-web#9', params: { repo: 'acme/omni-web', number: 9 } },
      fakeContext(transport),
    );
    expect(result.ok).toBe(true);
    const data = result.data as { files: unknown[]; diff: { available: boolean; reason?: string } };
    expect(data.files).toHaveLength(1);
    expect(data.diff.available).toBe(false);
    expect(data.diff.reason).toBe('too-large');
    expect(result.summary?.diffOmitted).toBe('too-large');
  });

  it('lists issues but filters out pull requests, and exposes isPullRequest when asked', async () => {
    const issues = await execute('issue.list', { repo: 'acme/omni-web', limit: 100, per_page: 30 });
    expect(issues.ok).toBe(true);
    const items = issues.data as Array<Record<string, unknown>>;
    expect(items.map((item) => item.number)).toEqual([71, 72, 74, 76]);
    expect(items.every((item) => item.isPullRequest === false)).toBe(true);

    mock.reset();
    const withPrs = await execute('issue.list', { repo: 'acme/omni-web', limit: 100, includePullRequests: true });
    expect((withPrs.data as unknown[]).length).toBe(6);
    expect((withPrs.data as Array<Record<string, unknown>>).filter((item) => item.isPullRequest === true)).toHaveLength(2);
  });

  it('rejects an invalid repo shape before building a URL', async () => {
    const result = await connector.execute(
      { service: 'github', action: 'pr.list', resource: 'acme/../evil', params: { repo: 'acme/../evil' } },
      makeContext(),
    );
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('CONN_BAD_RESPONSE');
    expect(result.summary?.reason).toBe('invalid-params');
    expect(mock.requests).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ writes */

describe('GitHubConnector — writes', () => {
  it('submits a review with an idempotency key derived from task/step ids', async () => {
    const result = await execute(
      'pr.review',
      {
        repo: 'acme/omni-web',
        number: 412,
        event: 'REQUEST_CHANGES',
        body: 'Two blocking findings.',
        comments: [
          { path: 'src/a.ts', line: 12, body: 'This can throw.' },
          { path: 'src/b.ts', line: 4, body: 'Missing test.', side: 'RIGHT' },
        ],
        taskId: 'task-0001',
        stepId: 'step-0002',
      },
      {},
      'acme/omni-web#412',
    );
    expect(result.ok).toBe(true);
    expect(result.status).toBe(201);
    expect(result.data).toMatchObject({ id: 9001, state: 'REQUEST_CHANGES', comments: 2 });

    const request = mock.requests[0] as MockGitHub['requests'][number];
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/repos/acme/omni-web/pulls/412/reviews');
    expect(request.headers['idempotency-key']).toBe('task-0001:step-0002');
    const payload = JSON.parse(request.body) as { event: string; body: string; comments: unknown[] };
    expect(payload.event).toBe('REQUEST_CHANGES');
    expect(payload.body).toBe('Two blocking findings.');
    expect(payload.comments).toHaveLength(2);
    expectSecurityHeaders(request);
  });

  it('caps inline review comments and reports how many were dropped', async () => {
    const comments = Array.from({ length: 35 }, (_, index) => ({ path: `src/file-${index}.ts`, line: index + 1, body: 'note' }));
    const result = await execute('pr.review', { repo: 'acme/omni-web', number: 412, event: 'COMMENT', body: 'review', comments });
    expect(result.ok).toBe(true);
    expect(result.summary).toMatchObject({ comments: 30, commentsDropped: 5 });
    const payload = JSON.parse((mock.requests[0] as MockGitHub['requests'][number]).body) as { comments: unknown[] };
    expect(payload.comments).toHaveLength(30);
  });

  it('maps a 422 validation error from the review endpoint without leaking the token', async () => {
    const result = await execute('pr.review', {
      repo: 'acme/omni-web',
      number: 412,
      event: 'NOT_A_REAL_EVENT',
      body: 'x',
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(422);
    expect(result.errorCode).toBe('CONN_BAD_RESPONSE');
    const validation = result.summary?.validationErrors as Array<Record<string, string>> | undefined;
    expect(validation?.[0]?.field).toBe('event');
    expect(result.summary?.message).toBe('Validation Failed');
    expectNoToken(result);
  });

  it('does not POST a review with no event at all', async () => {
    const result = await execute('pr.review', { repo: 'acme/omni-web', number: 412, body: 'x' });
    expect(result.ok).toBe(false);
    expect(result.summary?.reason).toBe('invalid-params');
    expect(result.summary?.field).toBe('event');
    expect(mock.requests).toHaveLength(0);
  });

  it('comments on a pull request through the issues endpoint', async () => {
    const result = await execute('pr.comment', { repo: 'acme/omni-web', number: 412, body: 'Looks good now.' });
    expect(result.ok).toBe(true);
    expect(result.status).toBe(201);
    expect(result.data).toMatchObject({ id: 501 });
    const request = mock.requests[0] as MockGitHub['requests'][number];
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/repos/acme/omni-web/issues/412/comments');
    expect(JSON.parse(request.body)).toEqual({ body: 'Looks good now.' });
  });

  it('comments on an issue with an explicit idempotency key', async () => {
    const result = await execute('issue.comment', { repo: 'acme/omni-web', number: 77, body: 'Thanks!', idempotencyKey: 'idem-42' });
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ id: 501 });
    const request = mock.requests[0] as MockGitHub['requests'][number];
    expect(request.headers['idempotency-key']).toBe('idem-42');
    expect(request.path).toBe('/repos/acme/omni-web/issues/77/comments');
    expect(JSON.parse(request.body)).toEqual({ body: 'Thanks!' });
  });

  it('labels an issue with a de-duplicated label list', async () => {
    const result = await execute('issue.label', { repo: 'acme/omni-web', number: 77, labels: 'bug, needs-repro ,bug' });
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ count: 2, requested: ['bug', 'needs-repro'] });
    const request = mock.requests[0] as MockGitHub['requests'][number];
    expect(request.method).toBe('POST');
    expect(request.path).toBe('/repos/acme/omni-web/issues/77/labels');
    expect(JSON.parse(request.body)).toEqual({ labels: ['bug', 'needs-repro'] });
  });

  it('closes an issue with a PATCH and an optional state reason', async () => {
    const result = await execute('issue.close', { repo: 'acme/omni-web', number: 77, state_reason: 'not_planned' });
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ number: 77, state: 'closed', stateReason: 'not_planned' });
    const request = mock.requests[0] as MockGitHub['requests'][number];
    expect(request.method).toBe('PATCH');
    expect(request.path).toBe('/repos/acme/omni-web/issues/77');
    expect(JSON.parse(request.body)).toEqual({ state: 'closed', state_reason: 'not_planned' });
  });

  it('rejects an issue comment with no body without making a request', async () => {
    const result = await execute('issue.comment', { repo: 'acme/omni-web', number: 77 });
    expect(result.ok).toBe(false);
    expect(result.summary?.reason).toBe('invalid-params');
    expect(result.summary?.field).toBe('body');
    expect(mock.requests).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ errors */

describe('GitHubConnector — error mapping', () => {
  it('turns a one-shot 401 into CONN_TOKEN_EXPIRED, then succeeds on the next call', async () => {
    const first = await execute('pr.list', { repo: 'acme/flaky' });
    expect(first.ok).toBe(false);
    expect(first.status).toBe(401);
    expect(first.errorCode).toBe('CONN_TOKEN_EXPIRED');

    const second = await execute('pr.list', { repo: 'acme/flaky' });
    expect(second.ok).toBe(true);
    expect((second.data as unknown[]).length).toBe(7);
  });

  it('maps 429 with Retry-After to CONN_LIMIT_REACHED and surfaces the delay', async () => {
    const result = await execute('pr.list', { repo: 'acme/limited' });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
    expect(result.errorCode).toBe('CONN_LIMIT_REACHED');
    expect(result.retryAfterMs).toBe(2000);
  });

  it('distinguishes a 403 rate limit from a 403 permission denial', async () => {
    const rateLimited = await execute('pr.list', { repo: 'acme/exhausted' });
    expect(rateLimited.ok).toBe(false);
    expect(rateLimited.status).toBe(403);
    expect(rateLimited.errorCode).toBe('CONN_LIMIT_REACHED');
    expect(rateLimited.summary?.rateLimitRemaining).toBe(0);
    expect(rateLimited.retryAfterMs).toBeGreaterThan(50_000);
    expect(rateLimited.retryAfterMs).toBeLessThanOrEqual(61_000);

    // Secondary limit: 403 + Retry-After, x-ratelimit-remaining is NOT 0.
    const secondary = await execute('pr.list', { repo: 'acme/secondary' });
    expect(secondary.ok).toBe(false);
    expect(secondary.status).toBe(403);
    expect(secondary.errorCode).toBe('CONN_LIMIT_REACHED');
    expect(secondary.retryAfterMs).toBe(3000);

    const forbidden = await execute('pr.list', { repo: 'acme/forbidden' });
    expect(forbidden.ok).toBe(false);
    expect(forbidden.status).toBe(403);
    expect(forbidden.errorCode).toBe('CONN_FORBIDDEN');
    expect(forbidden.retryAfterMs).toBeUndefined();
  });

  it('maps 404 and 409 and 5xx through classifyStatus', async () => {
    const missing = await execute('pr.list', { repo: 'acme/missing' });
    expect(missing.errorCode).toBe('CONN_NOT_FOUND');

    const conflict = await execute('issue.close', { repo: 'acme/conflict', number: 77 });
    expect(conflict.status).toBe(409);
    expect(conflict.errorCode).toBe('CONN_BAD_RESPONSE');

    const broken = await execute('pr.list', { repo: 'acme/broken' });
    expect(broken.status).toBe(500);
    expect(broken.errorCode).toBe('NET_ERROR');
  });

  it('maps transport failures without putting the request into a message', async () => {
    const cases: Array<[ConstructorParameters<typeof TransportError>[0], ConnectorErrorCode]> = [
      ['NET_TIMEOUT', 'NET_TIMEOUT'],
      ['NET_OFFLINE', 'NET_OFFLINE'],
      ['SSRF_BLOCKED', 'SSRF_BLOCKED'],
      ['NET_ERROR', 'NET_ERROR'],
      ['NET_TOO_LARGE', 'CONN_BAD_RESPONSE'],
    ];
    for (const [transportCode, expected] of cases) {
      const transport = new RecordingTransport(() => {
        throw new TransportError(transportCode, `boom ${transportCode}`, 'detail');
      });
      const result = await connector.execute(
        { service: 'github', action: 'pr.list', resource: 'acme/omni-web', params: { repo: 'acme/omni-web' } },
        fakeContext(transport),
      );
      expect(result.ok).toBe(false);
      expect(result.errorCode).toBe(expected);
      expect(result.summary?.transportCode).toBe(transportCode);
      expectNoToken(result);
    }
  });

  it('refuses to call anything without a vault reference, a resolver or a secret', async () => {
    const noRef = await execute('pr.list', { repo: 'acme/omni-web' }, { tokenRef: undefined });
    expect(noRef.errorCode).toBe('CONN_NOT_CONNECTED');
    expect(noRef.summary?.reason).toBe('no-token-reference');

    const noResolver = await execute('pr.list', { repo: 'acme/omni-web' }, { readSecret: undefined });
    expect(noResolver.errorCode).toBe('CONN_NOT_CONNECTED');
    expect(noResolver.summary?.reason).toBe('no-secret-resolver');

    const noSecret = await execute('pr.list', { repo: 'acme/omni-web' }, { readSecret: async () => null });
    expect(noSecret.errorCode).toBe('CONN_NOT_CONNECTED');
    expect(noSecret.summary?.reason).toBe('secret-unavailable');

    expect(mock.requests).toHaveLength(0);
  });
});

/* --------------------------------------------------------------- security */

describe('GitHubConnector — trust boundary', () => {
  it('never yields the token in any result, summary or error, and the mock sees only valid headers', async () => {
    const results: ConnectorResult[] = [
      await execute('pr.list', { repo: 'acme/omni-web' }),
      await execute('pr.diff', { repo: 'acme/omni-web', number: 412 }),
      await execute('pr.review', { repo: 'acme/omni-web', number: 412, event: 'APPROVE' }),
      await execute('pr.review', { repo: 'acme/omni-web', number: 412, event: 'BOGUS' }),
      await execute('pr.list', { repo: 'acme/forbidden' }),
      await execute('pr.list', { repo: 'acme/missing' }),
      await execute('pr.list', { repo: 'acme/limited' }),
      await execute('pr.list', { repo: 'acme/exhausted' }),
    ];
    for (const result of results) expectNoToken(result);
    expect(mock.violations).toEqual([]);
    expect(mock.requests.length).toBeGreaterThan(0);
    for (const request of mock.requests) {
      expect(request.url).not.toContain(MOCK_GITHUB_TOKEN);
      expect(request.body).not.toContain(MOCK_GITHUB_TOKEN);
      expect(request.headers['authorization']).toBe(`Bearer ${MOCK_GITHUB_TOKEN}`);
    }
  });

  it('keeps the adapter free of policy, fetch and environment access', () => {
    const connectorsDir = fileURLToPath(new URL('../src/core/connectors/', import.meta.url));
    for (const file of ['github.ts', 'oauth-pkce.ts']) {
      const source = readFileSync(`${connectorsDir}${file}`, 'utf8');
      expect(source, `${file} must not read the environment`).not.toMatch(/process\.env\./);
      expect(source, `${file} must not call fetch directly`).not.toMatch(/\bfetch\s*\(/);
      expect(source, `${file} must not import the policy kernel`).not.toMatch(/from\s+['"]\.\.\/policy\//);
      expect(source, `${file} must not decide approvals`).not.toMatch(/\b(authorize|approve|requestApproval)\s*\(/);
    }
  });
});

/* --------------------------------------------------------------- base URL */

describe('GitHubConnector — base URL handling', () => {
  it('defaults to api.github.com as a dynamic (class-2) URL', async () => {
    const transport = new RecordingTransport(() => httpResponse([]));
    const result = await connector.execute(
      { service: 'github', action: 'pr.list', resource: 'acme/omni-web', params: { repo: 'acme/omni-web' } },
      fakeContext(transport),
    );
    expect(result.ok).toBe(true);
    const request = transport.requests[0] as HttpRequest;
    expect(request.url).toBe('https://api.github.com/repos/acme/omni-web/pulls?state=open&per_page=30&page=1');
    expect(request.urlClass).toBe('dynamic');
  });

  it('treats a self-hosted base as class-1, preserving an Enterprise /api/v3 path', async () => {
    const transport = new RecordingTransport(() => httpResponse([]));
    const result = await connector.execute(
      { service: 'github', action: 'pr.list', resource: 'acme/omni-web', params: { repo: 'acme/omni-web' } },
      fakeContext(transport, { baseUrl: 'http://127.0.0.1:4760/api/v3/' }),
    );
    expect(result.ok).toBe(true);
    const request = transport.requests[0] as HttpRequest;
    expect(request.url?.startsWith('http://127.0.0.1:4760/api/v3/repos/acme/omni-web/pulls?')).toBe(true);
    expect(request.urlClass).toBe('configured-base');
  });

  it('rejects an unparseable base URL before any request', async () => {
    const transport = new RecordingTransport(() => httpResponse([]));
    const result = await connector.execute(
      { service: 'github', action: 'pr.list', resource: 'acme/omni-web', params: { repo: 'acme/omni-web' } },
      fakeContext(transport, { baseUrl: 'not a url' }),
    );
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('CONN_BAD_RESPONSE');
    expect(result.summary?.reason).toBe('invalid-base-url');
    expect(transport.requests).toHaveLength(0);
  });
});
