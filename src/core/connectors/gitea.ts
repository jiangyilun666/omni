/**
 * Gitea connector — real REST calls to a self-hosted Gitea instance.
 *
 * Actions (the shared GitHub-shaped action ids, so policy/risk/approval gates are the
 * same): `repo.read`, `issue.list`, `issue.create`, `issue.comment`, `issue.close`.
 * Everything goes through the injected HttpTransport with the user's base URL as a
 * configured base; the personal access token is sent as `Authorization: token …` and
 * never appears in a URL, summary or error. No policy logic lives here.
 */
import type { HttpTransport, HttpRequest } from '../net/transport';
import { TransportError } from '../net/transport';
import type { ConnectorAdapter, ConnectorContext, ConnectorErrorCode, ConnectorRequest, ConnectorResult } from './types';
import type { ConnectorService } from '../types';
import { classifyStatus } from './types';
import { USER_AGENT } from './user-agent';

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 512 * 1024;
const JSON_MEDIA_TYPE = 'application/json';

export const GITEA_CONNECTOR_ACTIONS: readonly string[] = ['repo.read', 'issue.list', 'issue.create', 'issue.comment', 'issue.close'];
const SUPPORTED = new Set(GITEA_CONNECTOR_ACTIONS);

type Obj = Record<string, unknown>;

function asRecord(value: unknown): Obj | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
}
function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function failure(action: string, resource: string, errorCode: ConnectorErrorCode, summary: Record<string, unknown> = {}): ConnectorResult {
  return { ok: false, errorCode, summary: { action, resource, ...summary } };
}
function invalid(action: string, resource: string, field: string): ConnectorResult {
  return failure(action, resource, 'CONN_BAD_RESPONSE', { reason: `${field}-required` });
}

/** owner/repo, bounded and safe to interpolate into an API path. */
function readRepo(params: Record<string, unknown>, resource: string): string | null {
  const raw = asString(params.repo) ?? asString(params.repository) ?? resource;
  if (!raw) return null;
  const match = /^([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\/([A-Za-z0-9][A-Za-z0-9_.-]{0,99})$/.exec(raw.trim());
  if (!match) return null;
  return `${match[1]}/${match[2]}`;
}
function readIssueNumber(params: Record<string, unknown>): number | null {
  for (const key of ['number', 'issue', 'issue_number', 'issueNumber']) {
    const value = params[key];
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 999_999) return parsed;
  }
  return null;
}
function readText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}
function readCount(params: Record<string, unknown>, fallback: number, max: number): number {
  const raw = params.count ?? params.limit ?? params.items;
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), 1), max);
}

function resolveBase(baseUrl: string | undefined): { base: string; urlClass: 'configured-base' } | null {
  const raw = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  url.search = '';
  url.hash = '';
  return { base: url.href.replace(/\/+$/, ''), urlClass: 'configured-base' };
}

async function call(
  transport: HttpTransport,
  base: { base: string; urlClass: 'configured-base' },
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  token: string,
  body?: Obj,
): Promise<{ ok: true; status: number; data: unknown } | { ok: false; errorCode: ConnectorErrorCode; detail?: string; status?: number }> {
  const request: HttpRequest = {
    method,
    url: `${base.base}${path}`,
    headers: {
      authorization: `token ${token}`,
      accept: JSON_MEDIA_TYPE,
      'user-agent': USER_AGENT,
      ...(body ? { 'content-type': JSON_MEDIA_TYPE } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    timeoutMs: TIMEOUT_MS,
    maxBytes: MAX_BYTES,
    urlClass: base.urlClass,
  };
  try {
    const response = await transport.request(request);
    if (response.status === 401) return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED', status: 401 };
    if (response.status === 403) return { ok: false, errorCode: 'CONN_FORBIDDEN', status: 403 };
    if (response.status === 404) return { ok: false, errorCode: 'CONN_NOT_FOUND', status: 404 };
    const mapped = classifyStatus(response.status);
    if (mapped) return { ok: false, errorCode: mapped, status: response.status };
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'invalid-json', status: response.status };
    }
    return { ok: true, status: response.status, data: parsed };
  } catch (error) {
    if (error instanceof TransportError) {
      const code: ConnectorErrorCode =
        error.code === 'NET_OFFLINE' || error.code === 'NET_TIMEOUT' || error.code === 'SSRF_BLOCKED' ? error.code : 'NET_ERROR';
      return { ok: false, errorCode: code };
    }
    return { ok: false, errorCode: 'NET_ERROR' };
  }
}

export type GiteaTokenVerification =
  | { ok: true; login: string; name?: string }
  | { ok: false; errorCode: ConnectorErrorCode; detail?: string };

/** Verify a Gitea token with `GET /api/v1/user` against the user's base URL. */
export async function verifyGiteaToken(transport: HttpTransport, token: string, baseUrl?: string): Promise<GiteaTokenVerification> {
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed || trimmed.length > 512 || /[\s\u0000-\u001f]/.test(trimmed)) {
    return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED', detail: 'malformed-token' };
  }
  const base = resolveBase(baseUrl);
  if (!base) return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'base-url-required' };
  const result = await call(transport, base, 'GET', '/api/v1/user', trimmed);
  if (!result.ok) {
    // A self-hosted base that answers 404 is almost certainly not a Gitea API root.
    return {
      ok: false,
      errorCode: result.errorCode === 'CONN_NOT_FOUND' ? 'CONN_BAD_RESPONSE' : result.errorCode,
      ...(result.errorCode === 'CONN_NOT_FOUND' ? { detail: 'not-gitea' } : result.detail ? { detail: result.detail } : {}),
    };
  }
  const record = asRecord(result.data);
  if (!record) return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'expected-object' };
  const login = asString(record.login) ?? asString(record.username);
  if (!login) return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'login-missing' };
  const name = asString(record.full_name) ?? asString(record.name) ?? undefined;
  return { ok: true, login, ...(name ? { name } : {}) };
}

async function readToken(context: ConnectorContext): Promise<{ ok: true; token: string } | { ok: false; result: ConnectorResult }> {
  if (!context.tokenRef || !context.readSecret) {
    return { ok: false, result: failure('gitea', '', 'CONN_NOT_CONNECTED', { reason: 'no-secret-resolver' }) };
  }
  try {
    const value = await context.readSecret(context.tokenRef);
    if (!value || !value.trim()) return { ok: false, result: failure('gitea', '', 'CONN_NOT_CONNECTED', { reason: 'secret-unavailable' }) };
    return { ok: true, token: value.trim() };
  } catch {
    return { ok: false, result: failure('gitea', '', 'CONN_NOT_CONNECTED', { reason: 'secret-unavailable' }) };
  }
}

function issueSummary(issue: Obj): Obj {
  const labels = asArray(issue.labels)
    .map((label) => asString(asRecord(label)?.name))
    .filter((name): name is string => Boolean(name));
  return {
    number: asNumber(issue.number),
    title: asString(issue.title) ?? '',
    state: asString(issue.state) ?? '',
    ...(labels.length > 0 ? { labels } : {}),
    comments: asNumber(issue.comments) ?? 0,
    updatedAt: asString(issue.updated_at) ?? '',
    htmlUrl: asString(issue.html_url) ?? '',
  };
}

export class GiteaConnector implements ConnectorAdapter {
  readonly service: ConnectorService = 'gitea';

  supports(action: string): boolean {
    return SUPPORTED.has(action);
  }

  async execute(request: ConnectorRequest, context: ConnectorContext): Promise<ConnectorResult> {
    if (!this.supports(request.action)) {
      return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'unsupported-action' });
    }
    const base = resolveBase(context.baseUrl);
    if (!base) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'base-url-required' });
    const tokenState = await readToken(context);
    if (!tokenState.ok) return tokenState.result;
    const token = tokenState.token;
    const transport = context.transport;
    const params = request.params;
    const api = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: Obj) => call(transport, base, method, path, token, body);

    try {
      switch (request.action) {
        case 'repo.read': {
          const repo = readRepo(params, request.resource);
          if (!repo) return invalid(request.action, request.resource, 'repo');
          const result = await api('GET', `/api/v1/repos/${repo}`);
          if (!result.ok) return failure(request.action, request.resource, result.errorCode, { status: result.status ?? 0 });
          const data = asRecord(result.data);
          if (!data) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object' });
          const fullName = asString(data.full_name) ?? repo;
          return {
            ok: true,
            status: result.status,
            data: {
              fullName,
              defaultBranch: asString(data.default_branch) ?? '',
              private: data.private === true,
              archived: data.archived === true,
              openIssues: asNumber(data.open_issues_count) ?? 0,
              htmlUrl: asString(data.html_url) ?? '',
            },
            summary: { action: request.action, resource: request.resource, repo: fullName },
          };
        }
        case 'issue.list': {
          const repo = readRepo(params, request.resource);
          if (!repo) return invalid(request.action, request.resource, 'repo');
          const state = ['open', 'closed', 'all'].includes(String(params.state)) ? String(params.state) : 'open';
          const limit = readCount(params, 20, 50);
          const result = await api('GET', `/api/v1/repos/${repo}/issues?state=${state}&type=issues&limit=${limit}`);
          if (!result.ok) return failure(request.action, request.resource, result.errorCode, { status: result.status ?? 0 });
          const raw = asArray(result.data);
          // Defensive: Gitea can return pull requests from /issues unless `type=issues` filters them.
          const issues = raw
            .map((entry) => asRecord(entry))
            .filter((entry): entry is Obj => entry !== null && asRecord(entry.pull_request) === null)
            .slice(0, limit)
            .map(issueSummary);
          return {
            ok: true,
            status: result.status,
            data: { repo, state, issues, count: issues.length },
            summary: { action: request.action, resource: request.resource, repo, count: issues.length },
          };
        }
        case 'issue.create': {
          const repo = readRepo(params, request.resource);
          if (!repo) return invalid(request.action, request.resource, 'repo');
          const title = readText(params.title, 200);
          if (!title) return invalid(request.action, request.resource, 'title');
          const body = readText(params.body, 4000);
          const result = await api('POST', `/api/v1/repos/${repo}/issues`, { title, ...(body ? { body } : {}) });
          if (!result.ok) return failure(request.action, request.resource, result.errorCode, { status: result.status ?? 0 });
          const data = asRecord(result.data);
          if (!data) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object' });
          return {
            ok: true,
            status: result.status,
            data: {
              repo,
              number: asNumber(data.number),
              title: asString(data.title) ?? title,
              state: asString(data.state) ?? 'open',
              htmlUrl: asString(data.html_url) ?? '',
            },
            summary: { action: request.action, resource: request.resource, repo, number: asNumber(data.number) ?? 0, titleLength: title.length },
          };
        }
        case 'issue.comment': {
          const repo = readRepo(params, request.resource);
          if (!repo) return invalid(request.action, request.resource, 'repo');
          const number = readIssueNumber(params);
          if (number === null) return invalid(request.action, request.resource, 'number');
          const body = readText(params.body ?? params.comment, 4000);
          if (!body) return invalid(request.action, request.resource, 'body');
          const result = await api('POST', `/api/v1/repos/${repo}/issues/${number}/comments`, { body });
          if (!result.ok) return failure(request.action, request.resource, result.errorCode, { status: result.status ?? 0 });
          const data = asRecord(result.data);
          if (!data) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object' });
          return {
            ok: true,
            status: result.status,
            data: { id: asNumber(data.id), createdAt: asString(data.created_at) ?? '', htmlUrl: asString(data.html_url) ?? '' },
            summary: { action: request.action, resource: request.resource, repo, number, bodyLength: body.length },
          };
        }
        case 'issue.close': {
          const repo = readRepo(params, request.resource);
          if (!repo) return invalid(request.action, request.resource, 'repo');
          const number = readIssueNumber(params);
          if (number === null) return invalid(request.action, request.resource, 'number');
          const result = await api('PATCH', `/api/v1/repos/${repo}/issues/${number}`, { state: 'closed' });
          if (!result.ok) return failure(request.action, request.resource, result.errorCode, { status: result.status ?? 0 });
          const data = asRecord(result.data);
          if (!data) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object' });
          return {
            ok: true,
            status: result.status,
            data: {
              repo,
              number: asNumber(data.number) ?? number,
              state: asString(data.state) ?? 'closed',
              closedAt: asString(data.closed_at) ?? '',
            },
            summary: { action: request.action, resource: request.resource, repo, number, state: 'closed' },
          };
        }
        default:
          return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'unsupported-action' });
      }
    } catch {
      return failure(request.action, request.resource, 'NET_ERROR', { reason: 'unexpected-error' });
    }
  }
}
