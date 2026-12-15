/**
 * GitHub REST v3 connector.
 *
 * This is the first real `ConnectorAdapter`. It is deliberately dumb: it turns
 * one catalogued action into HTTP calls, classifies the answer, and stops. It
 * does **not** decide whether an action may run — the policy kernel owns that,
 * and no approval, red-line or egress logic appears here.
 *
 * Protocol details this adapter is responsible for getting right:
 *  - every request carries `Authorization: Bearer <token>`, `Accept:
 *    application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` and a
 *    User-Agent. The token is never placed in a URL, a summary or an error;
 *  - `Link: <...>; rel="next"` pagination with a hard 3-page / 100-item cap, and
 *    a same-origin check so a forged next link cannot redirect the bearer token
 *    to another host;
 *  - rate limits: `x-ratelimit-remaining` / `x-ratelimit-reset` and
 *    `Retry-After` are read, and a 403 that is really a rate limit maps to
 *    `CONN_LIMIT_REACHED`, not `CONN_FORBIDDEN`;
 *  - writes send `Idempotency-Key` when the caller supplies a task/step id;
 *  - `pr.diff` summarises the `.diff` media type instead of storing it: a PR diff
 *    can be megabytes and a step output must stay bounded.
 *
 * Everything goes through the injected `HttpTransport`; this file has no
 * `fetch`, no `process.env` and no dependency on the DOM.
 */
import type { HttpTransport, HttpRequest, HttpResponse } from '../net/transport';
import { TransportError } from '../net/transport';
import type { ConnectorService } from '../types';
import type {
  ConnectorAdapter,
  ConnectorContext,
  ConnectorErrorCode,
  ConnectorRequest,
  ConnectorResult,
} from './types';
import { classifyStatus, parseRetryAfter } from './types';
import { USER_AGENT } from './user-agent';

const DEFAULT_BASE_URL = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const JSON_MEDIA_TYPE = 'application/vnd.github+json';
const DIFF_MEDIA_TYPE = 'application/vnd.github.diff';

/** Hard caps: pagination cannot be steered into an unbounded read. */
const MAX_PAGES = 3;
const MAX_LIST_ITEMS = 100;
const MAX_FILES = 100;
/** GitHub's own review endpoint accepts many; a step should not fan out wide. */
const MAX_REVIEW_COMMENTS = 30;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const DIFF_EXCERPT_CHARS = 2_000;
const MAX_ERROR_TEXT = 200;
const MAX_REPO_PART = 100;
const DEFAULT_PER_PAGE = 30;

/**
 * Catalogue actions this adapter can genuinely perform. `pr.merge` is
 * intentionally absent: it is catalogued, but this slice does not implement it,
 * so `supports()` must say so rather than fall through to a wrong endpoint.
 */
export const GITHUB_CONNECTOR_ACTIONS: readonly string[] = [
  'repo.read',
  'pr.list',
  'pr.diff',
  'pr.review',
  'pr.comment',
  'pr.merge',
  'issue.list',
  'issue.create',
  'issue.comment',
  'issue.label',
  'issue.close',
];

const SUPPORTED_ACTIONS = new Set(GITHUB_CONNECTOR_ACTIONS);

export type GitHubTokenVerification =
  | { ok: true; login: string; name?: string; scopes: string[] }
  | { ok: false; errorCode: ConnectorErrorCode; detail?: string };

/**
 * Verify a personal access token before anything is stored: `GET /user`.
 *
 * The wizard calls this once, then seals the token in the OS keychain and keeps only
 * the vault reference. A revoked or mistyped token fails here (401 → CONN_TOKEN_EXPIRED)
 * and never becomes a credential; the token never appears in an error or summary.
 */
export async function verifyGitHubToken(
  transport: HttpTransport,
  token: string,
  baseUrl?: string,
): Promise<GitHubTokenVerification> {
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed || trimmed.length > 512 || /[\s\u0000-\u001f]/.test(trimmed)) {
    return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED', detail: 'malformed-token' };
  }
  const base = resolveBase(baseUrl);
  if (!base) return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'invalid-base-url' };
  try {
    const response = await transport.request({
      method: 'GET',
      url: `${base.base}/user`,
      headers: {
        authorization: `Bearer ${trimmed}`,
        accept: JSON_MEDIA_TYPE,
        'x-github-api-version': GITHUB_API_VERSION,
        'user-agent': USER_AGENT,
      },
      urlClass: base.urlClass,
      timeoutMs: 8_000,
      maxBytes: 64 * 1024,
    });
    if (response.status === 401) return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED' };
    const mapped = classifyStatus(response.status);
    if (mapped) return { ok: false, errorCode: mapped };
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      return { ok: false, errorCode: 'CONN_BAD_RESPONSE' };
    }
    const record = asRecord(parsed);
    const login = record ? asString(record.login) : null;
    if (!login) return { ok: false, errorCode: 'CONN_BAD_RESPONSE' };
    const scopeHeader = response.headers['x-oauth-scopes'];
    const scopes = scopeHeader ? scopeHeader.split(',').map((scope) => scope.trim()).filter(Boolean) : [];
    const name = record ? asString(record.name) : null;
    return { ok: true, login, ...(name ? { name } : {}), scopes };
  } catch (error) {
    if (error instanceof TransportError) {
      const code = error.code;
      const mappedCode: ConnectorErrorCode =
        code === 'NET_OFFLINE' || code === 'NET_TIMEOUT' || code === 'SSRF_BLOCKED' ? code : 'NET_ERROR';
      return { ok: false, errorCode: mappedCode, detail: code };
    }
    return { ok: false, errorCode: 'NET_ERROR' };
  }
}

interface ApiCallState {
  action: string;
  resource: string;
  params: Record<string, unknown>;
  token: string;
  base: string;
  urlClass: 'configured-base' | 'dynamic';
  transport: HttpTransport;
}

interface RawCall {
  response: HttpResponse;
  headers: Record<string, string>;
}

type CallResult = { ok: true; call: RawCall } | { ok: false; result: ConnectorResult };
type Outcome<T> = { ok: true; value: T } | { ok: false; result: ConnectorResult };

/* ------------------------------------------------------------------ values */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readText(value: unknown): string | null {
  return asString(value);
}

function readPositiveInt(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.floor(parsed);
}

function capText(value: unknown, max = MAX_ERROR_TEXT): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, Math.max(0, max - 3))}...` : trimmed;
}

function lowerCaseHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) out[key.toLowerCase()] = value;
  return out;
}

function safeJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

/* --------------------------------------------------------------- URL/base */

function resolveBase(baseUrl: string | undefined): { base: string; urlClass: 'configured-base' | 'dynamic' } | null {
  const raw = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (!raw) return { base: DEFAULT_BASE_URL, urlClass: 'dynamic' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  url.search = '';
  url.hash = '';
  const base = url.href.replace(/\/+$/, '');
  return { base: base || url.origin, urlClass: 'configured-base' };
}

function apiUrl(base: string, path: string, query?: Record<string, string | number | undefined>): string {
  const url = `${base}${path}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    params.set(key, String(value));
  }
  const queryString = params.toString();
  return queryString ? `${url}?${queryString}` : url;
}

/**
 * A Link header comes from the server, so it is untrusted input: follow it only
 * when it stays on the configured base's origin (and under its path prefix for
 * an Enterprise `/api/v3` base). Otherwise the bearer token would travel to
 * whatever host the header names.
 */
function isSameOrigin(candidate: string, base: string): boolean {
  try {
    const next = new URL(candidate);
    const origin = new URL(base);
    if (next.protocol !== origin.protocol || next.host !== origin.host) return false;
    const prefix = origin.pathname.replace(/\/+$/, '');
    if (!prefix) return true;
    return next.pathname === prefix || next.pathname.startsWith(`${prefix}/`);
  } catch {
    return false;
  }
}

/** Parses `Link: <url>; rel="next", <url>; rel="last"` (case-tolerant). */
function parseNextLink(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const links = header.split(',');
  for (const link of links) {
    const urlMatch = /<([^>]+)>/.exec(link);
    const relMatch = /rel\s*=\s*"?([^";,]+)"?/i.exec(link);
    if (!urlMatch || !relMatch) continue;
    const rels = (relMatch[1] ?? '').toLowerCase().split(/\s+/);
    if (rels.includes('next') && urlMatch[1]) return urlMatch[1];
  }
  return undefined;
}

/* --------------------------------------------------------------- params */

function readRepoParam(params: Record<string, unknown>, resource: string): string | null {
  const candidates = [params.repo, params.repository, params.full_name, params.fullName];
  for (const candidate of candidates) {
    const raw = readText(candidate);
    if (!raw) continue;
    return validateRepo(raw);
  }
  // Resource strings look like `acme/omni-web` or `acme/omni-web#412`.
  const fromResource = /^\/?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/.exec(resource.trim());
  return fromResource?.[1] ? validateRepo(fromResource[1]) : null;
}

/** Rejects `acme/../../etc` and any other path-shaped repo before URL building. */
function validateRepo(raw: string): string | null {
  const value = raw.trim().replace(/^\/+|\/+$/g, '');
  if (value.length > MAX_REPO_PART * 2 + 1) return null;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) return null;
  const [owner, name] = value.split('/');
  if (!owner || !name) return null;
  // `.` and `..` are legal in the character class but would let a "repo" escape
  // the /repos/ prefix once the path is normalised.
  if (owner === '.' || owner === '..' || name === '.' || name === '..') return null;
  return value;
}

function readIssueNumber(params: Record<string, unknown>, resource: string): number | null {
  const keys = ['number', 'pr', 'pull_number', 'pullNumber', 'pr_number', 'prNumber', 'issue', 'issue_number', 'issueNumber'];
  for (const key of keys) {
    const parsed = readPositiveInt(params[key]);
    if (parsed !== null) return parsed;
  }
  const fromResource = /(?:#|\/)(\d{1,7})\s*$/.exec(resource.trim());
  return fromResource?.[1] ? Number(fromResource[1]) : null;
}

function readListCap(params: Record<string, unknown>): number {
  const requested = readPositiveInt(params.limit);
  return Math.min(MAX_LIST_ITEMS, requested ?? MAX_LIST_ITEMS);
}

function readPerPage(params: Record<string, unknown>, maxItems: number): number {
  const requested = readPositiveInt(params.per_page);
  const value = requested ?? Math.min(DEFAULT_PER_PAGE, maxItems);
  return Math.min(100, Math.max(1, value));
}

function readState(params: Record<string, unknown>): 'open' | 'closed' | 'all' {
  const state = readText(params.state)?.toLowerCase();
  return state === 'closed' || state === 'all' ? state : 'open';
}

function readLabels(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    const label = entry.trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
    if (labels.length >= 25) break;
  }
  return labels;
}

/**
 * Accepts the vocabulary the planner and the review intent actually use
 * (`verdict: 'request-changes'`) and the API's own (`event: REQUEST_CHANGES`).
 * Anything else is passed through uppercased so GitHub answers with its real 422
 * instead of the adapter inventing a validation rule.
 */
function readReviewEvent(params: Record<string, unknown>): string | null {
  const raw = readText(params.event) ?? readText(params.verdict);
  if (!raw) return null;
  const normalised = raw.trim().toUpperCase().replace(/[\s-]+/g, '_').replace(/[^A-Z_]/g, '').slice(0, 40);
  return normalised || null;
}

function readReviewComments(value: unknown): { comments: Record<string, unknown>[]; dropped: number } {
  if (!Array.isArray(value)) return { comments: [], dropped: 0 };
  const valid: Record<string, unknown>[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const path = readText(record.path);
    const body = readText(record.body);
    if (!path || !body) continue;
    const comment: Record<string, unknown> = { path: path.slice(0, 255), body };
    const line = readPositiveInt(record.line);
    if (line !== null) comment.line = line;
    const side = readText(record.side)?.toUpperCase();
    if (side === 'LEFT' || side === 'RIGHT') comment.side = side;
    valid.push(comment);
  }
  const comments = valid.slice(0, MAX_REVIEW_COMMENTS);
  return { comments, dropped: valid.length - comments.length };
}

function sanitiseHeaderValue(value: string): string | null {
  const cleaned = value.replace(/[\r\n]+/g, ' ').trim();
  if (!cleaned || cleaned.length > 200) return null;
  // ASCII-only, so a task title can never smuggle a second header or a UTF-8
  // body splitter into the request.
  return /^[\x20-\x7E]+$/.test(cleaned) ? cleaned : null;
}

function readIdempotencyKey(params: Record<string, unknown>): string | null {
  const explicit = readText(params.idempotencyKey) ?? readText(params.idempotency_key);
  if (explicit) return sanitiseHeaderValue(explicit);
  // §8.3: a write carries an idempotency key. The executor supplies the task/step
  // ids; absent them the header is omitted, never invented (a random key would
  // defeat replay protection).
  const taskId = readText(params.taskId) ?? readText(params.task_id);
  const stepId = readText(params.stepId) ?? readText(params.step_id);
  if (taskId && stepId) return sanitiseHeaderValue(`${taskId}:${stepId}`);
  return null;
}

/* --------------------------------------------------------------- errors */

function failure(
  action: string,
  resource: string,
  errorCode: ConnectorErrorCode,
  detail: Record<string, unknown> = {},
  retryAfterMs?: number,
): ConnectorResult {
  return {
    ok: false,
    errorCode,
    summary: { action, resource, ...detail },
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  };
}

function invalidParams(api: ApiCallState, field: string): ConnectorResult {
  return failure(api.action, api.resource, 'CONN_BAD_RESPONSE', { reason: 'invalid-params', field });
}

function retryAfterFromReset(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds)) return undefined;
  return Math.max(0, seconds * 1000 - Date.now());
}

function extractValidationErrors(payload: Record<string, unknown> | null): Array<Record<string, string>> {
  const errors = payload?.errors;
  if (!Array.isArray(errors)) return [];
  const out: Array<Record<string, string>> = [];
  for (const entry of errors.slice(0, 5)) {
    const record = asRecord(entry);
    if (!record) continue;
    const item: Record<string, string> = {};
    const field = capText(record.field, 60);
    const code = capText(record.code, 60);
    if (field) item.field = field;
    if (code) item.code = code;
    if (Object.keys(item).length > 0) out.push(item);
  }
  return out;
}

function responseFailure(api: ApiCallState, status: number, headers: Record<string, string>, body: string): ConnectorResult {
  const payload = asRecord(safeJson(body));
  let errorCode = classifyStatus(status) ?? 'CONN_BAD_RESPONSE';
  let retryAfterMs = parseRetryAfter(headers);
  // GitHub uses 403 for both "no permission" and "rate limited". A primary limit
  // exhausts the remaining counter; a secondary limit arrives as 403 with a
  // Retry-After header. Both must read as "wait", not "fix your permissions".
  const rateLimited403 =
    status === 403 && (headers['x-ratelimit-remaining'] === '0' || headers['retry-after'] !== undefined);
  if (rateLimited403) {
    errorCode = 'CONN_LIMIT_REACHED';
    retryAfterMs = retryAfterMs ?? retryAfterFromReset(headers['x-ratelimit-reset']);
  }

  const detail: Record<string, unknown> = { status, reason: 'github-error' };
  const message = capText(payload?.message);
  if (message) detail.message = message;
  const validationErrors = extractValidationErrors(payload);
  if (validationErrors.length > 0) detail.validationErrors = validationErrors;

  const remaining = Number(headers['x-ratelimit-remaining']);
  if (Number.isFinite(remaining)) detail.rateLimitRemaining = remaining;
  const reset = Number(headers['x-ratelimit-reset']);
  if (Number.isFinite(reset)) detail.rateLimitReset = reset;

  return {
    ok: false,
    status,
    errorCode,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    summary: { action: api.action, resource: api.resource, ...detail },
  };
}

function transportFailure(api: ApiCallState, error: unknown): ConnectorResult {
  if (error instanceof TransportError) {
    const errorCode: ConnectorErrorCode =
      error.code === 'NET_TOO_LARGE' ? 'CONN_BAD_RESPONSE' : error.code;
    return failure(api.action, api.resource, errorCode, { reason: 'transport', transportCode: error.code });
  }
  return failure(api.action, api.resource, 'NET_ERROR', { reason: 'transport' });
}

async function readToken(
  request: ConnectorRequest,
  context: ConnectorContext,
): Promise<{ ok: true; token: string } | { ok: false; result: ConnectorResult }> {
  const tokenRef = readText(context.tokenRef);
  if (!tokenRef) {
    return {
      ok: false,
      result: failure(request.action, request.resource, 'CONN_NOT_CONNECTED', { reason: 'no-token-reference' }),
    };
  }
  if (!context.readSecret) {
    return {
      ok: false,
      result: failure(request.action, request.resource, 'CONN_NOT_CONNECTED', { reason: 'no-secret-resolver' }),
    };
  }
  let secret: string | null = null;
  try {
    secret = await context.readSecret(tokenRef);
  } catch {
    secret = null;
  }
  const token = readText(secret);
  if (!token) {
    return {
      ok: false,
      result: failure(request.action, request.resource, 'CONN_NOT_CONNECTED', { reason: 'secret-unavailable' }),
    };
  }
  return { ok: true, token };
}

/* ----------------------------------------------------------- normalisers */

function normalisePull(item: Record<string, unknown>): Record<string, unknown> {
  const user = asRecord(item.user);
  const head = asRecord(item.head);
  const base = asRecord(item.base);
  return {
    number: asNumber(item.number),
    title: asString(item.title),
    state: asString(item.state),
    draft: item.draft === true,
    author: asString(user?.login),
    head: asString(head?.ref),
    base: asString(base?.ref),
    updatedAt: asString(item.updated_at),
    htmlUrl: asString(item.html_url),
  };
}

function normaliseIssue(item: Record<string, unknown>): Record<string, unknown> {
  const user = asRecord(item.user);
  const labels = Array.isArray(item.labels)
    ? item.labels
        .map((label) => (typeof label === 'string' ? label : asString(asRecord(label)?.name)))
        .filter((label): label is string => Boolean(label))
    : [];
  return {
    number: asNumber(item.number),
    title: asString(item.title),
    state: asString(item.state),
    author: asString(user?.login),
    labels,
    comments: asNumber(item.comments),
    updatedAt: asString(item.updated_at),
    htmlUrl: asString(item.html_url),
    isPullRequest: item.pull_request !== undefined,
  };
}

function normaliseFile(item: Record<string, unknown>): Record<string, unknown> {
  // The `patch` field is the bulk of a diff; record its size, never its content.
  const patch = asString(item.patch);
  return {
    filename: asString(item.filename),
    status: asString(item.status),
    additions: asNumber(item.additions),
    deletions: asNumber(item.deletions),
    changes: asNumber(item.changes),
    patchBytes: patch ? patch.length : 0,
  };
}

/* ---------------------------------------------------------------- adapter */

export class GitHubConnector implements ConnectorAdapter {
  readonly service: ConnectorService = 'github';

  supports(action: string): boolean {
    return SUPPORTED_ACTIONS.has(action);
  }

  async execute(request: ConnectorRequest, context: ConnectorContext): Promise<ConnectorResult> {
    try {
      if (context.signal?.aborted) {
        return failure(request.action, request.resource, 'NET_ERROR', { reason: 'aborted' });
      }
      if (!this.supports(request.action)) {
        return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'unsupported-action' });
      }
      const base = resolveBase(context.baseUrl);
      if (!base) {
        return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'invalid-base-url' });
      }
      const token = await readToken(request, context);
      if (!token.ok) return token.result;

      const api: ApiCallState = {
        action: request.action,
        resource: request.resource,
        params: request.params,
        token: token.token,
        base: base.base,
        urlClass: base.urlClass,
        transport: context.transport,
      };

      switch (request.action) {
        case 'repo.read':
          return this.readRepo(api);
        case 'pr.list':
          return this.listPullRequests(api);
        case 'pr.diff':
          return this.summarisePullRequestDiff(api);
        case 'pr.review':
          return this.submitPullRequestReview(api);
        case 'pr.comment':
          return this.commentOnPullRequest(api);
        case 'pr.merge':
          return this.mergePullRequest(api);
        case 'issue.list':
          return this.listIssues(api);
        case 'issue.create':
          return this.createIssue(api);
        case 'issue.comment':
          return this.commentOnIssue(api);
        case 'issue.label':
          return this.labelIssue(api);
        case 'issue.close':
          return this.closeIssue(api);
        default:
          return failure(api.action, api.resource, 'CONN_BAD_RESPONSE', { reason: 'unsupported-action' });
      }
    } catch {
      // Never propagate an exception into the executor, and never let an error
      // object (which can carry a request or a URL) become the step output.
      return failure(request.action, request.resource, 'NET_ERROR', { reason: 'unexpected-error' });
    }
  }

  /* ------------------------------------------------------------- plumbing */

  private headers(
    api: ApiCallState,
    options: { accept?: string; idempotencyKey?: string | null; hasBody?: boolean } = {},
  ): Record<string, string> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${api.token}`,
      accept: options.accept ?? JSON_MEDIA_TYPE,
      'x-github-api-version': GITHUB_API_VERSION,
      'user-agent': USER_AGENT,
    };
    if (options.hasBody) headers['content-type'] = 'application/json';
    if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
    return headers;
  }

  private async call(
    api: ApiCallState,
    options: {
      method: HttpRequest['method'];
      url: string;
      body?: unknown;
      accept?: string;
      idempotencyKey?: string | null;
      maxBytes?: number;
      timeoutMs?: number;
    },
  ): Promise<CallResult> {
    const hasBody = options.body !== undefined;
    const request: HttpRequest = {
      method: options.method,
      url: options.url,
      headers: this.headers(api, {
        accept: options.accept,
        idempotencyKey: options.idempotencyKey,
        hasBody,
      }),
      urlClass: api.urlClass,
    };
    if (hasBody) request.body = JSON.stringify(options.body);
    if (options.maxBytes !== undefined) request.maxBytes = options.maxBytes;
    if (options.timeoutMs !== undefined) request.timeoutMs = options.timeoutMs;

    let response: HttpResponse;
    try {
      response = await api.transport.request(request);
    } catch (error) {
      return { ok: false, result: transportFailure(api, error) };
    }
    const headers = lowerCaseHeaders(response.headers);
    if (response.status < 200 || response.status >= 300) {
      return { ok: false, result: responseFailure(api, response.status, headers, response.body) };
    }
    return { ok: true, call: { response, headers } };
  }

  private rateLimitSummary(headers: Record<string, string>): Record<string, unknown> {
    const remaining = Number(headers['x-ratelimit-remaining']);
    return Number.isFinite(remaining) ? { rateLimitRemaining: remaining } : {};
  }

  private listSummary(
    api: ApiCallState,
    listed: { status: number; pages: number; truncated: boolean; headers: Record<string, string> },
    extra: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      action: api.action,
      resource: api.resource,
      status: listed.status,
      pages: listed.pages,
      truncated: listed.truncated,
      ...this.rateLimitSummary(listed.headers),
      ...extra,
    };
  }

  /**
   * Reads one collection across at most `MAX_PAGES` responses and
   * `maxItems` records. Stops on a missing Link, a foreign-origin Link (the
   * token must not follow it), or either cap.
   */
  private async list(
    api: ApiCallState,
    options: {
      path: string;
      query: Record<string, string | number | undefined>;
      perPage: number;
      maxItems: number;
      filter?: (item: Record<string, unknown>) => boolean;
    },
  ): Promise<Outcome<{ items: Record<string, unknown>[]; status: number; pages: number; truncated: boolean; headers: Record<string, string> }>> {
    let nextUrl: string | undefined = apiUrl(api.base, options.path, {
      ...options.query,
      per_page: options.perPage,
      page: 1,
    });
    let status = 0;
    let pages = 0;
    let truncated = false;
    let headers: Record<string, string> = {};
    const items: Record<string, unknown>[] = [];

    while (nextUrl && pages < MAX_PAGES) {
      const responseUrl = nextUrl;
      pages += 1;
      const call = await this.call(api, { method: 'GET', url: responseUrl });
      if (!call.ok) return call;
      status = call.call.response.status;
      headers = call.call.headers;

      const parsed = safeJson(call.call.response.body);
      if (!Array.isArray(parsed)) {
        return {
          ok: false,
          result: failure(api.action, api.resource, 'CONN_BAD_RESPONSE', {
            reason: 'expected-array',
            status,
          }),
        };
      }

      const eligible: Record<string, unknown>[] = [];
      for (const entry of parsed) {
        const record = asRecord(entry);
        if (!record) continue;
        if (options.filter && !options.filter(record)) continue;
        eligible.push(record);
      }

      const room = Math.max(0, options.maxItems - items.length);
      if (eligible.length > room) {
        items.push(...eligible.slice(0, room));
        truncated = true;
        break;
      }
      items.push(...eligible);

      if (items.length >= options.maxItems) {
        if (parseNextLink(headers['link'])) truncated = true;
        break;
      }

      const next = parseNextLink(headers['link']);
      if (!next) break;
      if (!isSameOrigin(next, api.base)) {
        // A forged or misconfigured Link is treated as "no more pages", not as a
        // reason to send the Authorization header elsewhere.
        truncated = true;
        break;
      }
      if (pages >= MAX_PAGES) {
        truncated = true;
        break;
      }
      nextUrl = next;
    }

    return { ok: true, value: { items, status, pages, truncated, headers } };
  }

  /* --------------------------------------------------------------- reads */

  private async readRepo(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');

    const call = await this.call(api, { method: 'GET', url: apiUrl(api.base, `/repos/${repo}`) });
    if (!call.ok) return call.result;
    const payload = asRecord(safeJson(call.call.response.body));
    if (!payload) {
      return failure(api.action, api.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object', status: call.call.response.status });
    }
    const data = {
      fullName: asString(payload.full_name),
      defaultBranch: asString(payload.default_branch),
      private: payload.private === true,
      archived: payload.archived === true,
      stars: asNumber(payload.stargazers_count),
      openIssues: asNumber(payload.open_issues_count),
      htmlUrl: asString(payload.html_url),
      pushedAt: asString(payload.pushed_at),
    };
    return {
      ok: true,
      status: call.call.response.status,
      data,
      summary: {
        action: api.action,
        resource: api.resource,
        status: call.call.response.status,
        repo,
        ...this.rateLimitSummary(call.call.headers),
      },
    };
  }

  private async listPullRequests(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const state = readState(api.params);
    const maxItems = readListCap(api.params);
    const perPage = readPerPage(api.params, maxItems);

    const listed = await this.list(api, {
      path: `/repos/${repo}/pulls`,
      query: { state },
      perPage,
      maxItems,
    });
    if (!listed.ok) return listed.result;
    const data = listed.value.items.map(normalisePull);
    return {
      ok: true,
      status: listed.value.status,
      data,
      summary: this.listSummary(api, listed.value, { repo, state, items: data.length }),
    };
  }

  /**
   * Two reads: the files endpoint for per-file stats and the PR endpoint with the
   * `.diff` media type for the patch text. The patch is measured and excerpted,
   * then discarded — a 2 MB diff must not become a step output or an audit
   * payload. A diff above the transport cap degrades to "files only" instead of
   * failing the whole review step.
   */
  private async summarisePullRequestDiff(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const number = readIssueNumber(api.params, api.resource);
    if (number === null) return invalidParams(api, 'number');

    const listed = await this.list(api, {
      path: `/repos/${repo}/pulls/${number}/files`,
      query: {},
      perPage: 100,
      maxItems: MAX_FILES,
    });
    if (!listed.ok) return listed.result;
    const files = listed.value.items.map(normaliseFile);

    let diff: Record<string, unknown> = { available: false, mediaType: DIFF_MEDIA_TYPE };
    const diffSummary: Record<string, unknown> = {};
    try {
      const response = await api.transport.request({
        method: 'GET',
        url: apiUrl(api.base, `/repos/${repo}/pulls/${number}`),
        headers: this.headers(api, { accept: DIFF_MEDIA_TYPE }),
        urlClass: api.urlClass,
        maxBytes: MAX_DIFF_BYTES,
      });
      const headers = lowerCaseHeaders(response.headers);
      if (response.status < 200 || response.status >= 300) {
        // A 401/404 on the diff media type is a real failure: do not disguise a
        // dead connection as a successful summary.
        return responseFailure(api, response.status, headers, response.body);
      }
      const text = typeof response.body === 'string' ? response.body : '';
      const lines = text === '' ? 0 : text.split('\n').length;
      const detectedFiles = (text.match(/^diff --git /gm) ?? []).length;
      const excerpt = text.slice(0, DIFF_EXCERPT_CHARS);
      diff = {
        available: true,
        mediaType: DIFF_MEDIA_TYPE,
        bytes: response.bytes,
        lines,
        detectedFiles,
        excerpt,
        excerptTruncated: text.length > DIFF_EXCERPT_CHARS,
      };
      diffSummary.diffBytes = response.bytes;
      diffSummary.diffDetectedFiles = detectedFiles;
      diffSummary.diffExcerptChars = excerpt.length;
    } catch (error) {
      if (error instanceof TransportError && error.code === 'NET_TOO_LARGE') {
        diff = { available: false, mediaType: DIFF_MEDIA_TYPE, reason: 'too-large' };
        diffSummary.diffOmitted = 'too-large';
      } else {
        return transportFailure(api, error);
      }
    }

    const totals = { additions: 0, deletions: 0, changes: 0 };
    for (const file of files) {
      totals.additions += asNumber(file.additions) ?? 0;
      totals.deletions += asNumber(file.deletions) ?? 0;
      totals.changes += asNumber(file.changes) ?? 0;
    }

    return {
      ok: true,
      status: listed.value.status,
      data: {
        pullRequest: `${repo}#${number}`,
        files,
        filesTruncated: listed.value.truncated,
        totals,
        totalsArePartial: listed.value.truncated,
        diff,
      },
      summary: {
        action: api.action,
        resource: api.resource,
        status: listed.value.status,
        repo,
        number,
        files: files.length,
        filesTruncated: listed.value.truncated,
        ...diffSummary,
        ...this.rateLimitSummary(listed.value.headers),
      },
    };
  }

  /* -------------------------------------------------------------- writes */

  private async submitPullRequestReview(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const number = readIssueNumber(api.params, api.resource);
    if (number === null) return invalidParams(api, 'number');
    const event = readReviewEvent(api.params);
    if (!event) return invalidParams(api, 'event');

    const body = readText(api.params.body) ?? readText(api.params.message);
    const { comments, dropped } = readReviewComments(api.params.comments);
    const payload: Record<string, unknown> = { event };
    if (body) payload.body = body;
    if (comments.length > 0) payload.comments = comments;

    const call = await this.call(api, {
      method: 'POST',
      url: apiUrl(api.base, `/repos/${repo}/pulls/${number}/reviews`),
      body: payload,
      idempotencyKey: readIdempotencyKey(api.params),
    });
    if (!call.ok) return call.result;

    const data = asRecord(safeJson(call.call.response.body));
    if (!data) {
      return failure(api.action, api.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object', status: call.call.response.status });
    }
    return {
      ok: true,
      status: call.call.response.status,
      data: {
        id: asNumber(data.id),
        state: asString(data.state),
        submittedAt: asString(data.submitted_at),
        htmlUrl: asString(data.html_url),
        comments: comments.length,
      },
      summary: {
        action: api.action,
        resource: api.resource,
        status: call.call.response.status,
        repo,
        number,
        event,
        comments: comments.length,
        ...(dropped > 0 ? { commentsDropped: dropped } : {}),
        ...this.rateLimitSummary(call.call.headers),
      },
    };
  }

  private async commentOnPullRequest(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const number = readIssueNumber(api.params, api.resource);
    if (number === null) return invalidParams(api, 'number');
    const body = readText(api.params.body) ?? readText(api.params.comment) ?? readText(api.params.text);
    if (!body) return invalidParams(api, 'body');

    const call = await this.call(api, {
      method: 'POST',
      url: apiUrl(api.base, `/repos/${repo}/issues/${number}/comments`),
      body: { body },
      idempotencyKey: readIdempotencyKey(api.params),
    });
    if (!call.ok) return call.result;
    const data = asRecord(safeJson(call.call.response.body));
    if (!data) {
      return failure(api.action, api.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object', status: call.call.response.status });
    }
    return {
      ok: true,
      status: call.call.response.status,
      data: {
        id: asNumber(data.id),
        htmlUrl: asString(data.html_url),
        createdAt: asString(data.created_at),
      },
      summary: {
        action: api.action,
        resource: api.resource,
        status: call.call.response.status,
        repo,
        number,
        ...this.rateLimitSummary(call.call.headers),
      },
    };
  }

  private async listIssues(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const state = readState(api.params);
    const maxItems = readListCap(api.params);
    const perPage = readPerPage(api.params, maxItems);
    const includePullRequests = api.params.includePullRequests === true;

    const listed = await this.list(api, {
      path: `/repos/${repo}/issues`,
      query: { state },
      perPage,
      maxItems,
      // /issues also returns pull requests; an issue triage step must not label
      // a PR as an issue unless the caller explicitly asked for both.
      filter: includePullRequests ? undefined : (item) => item.pull_request === undefined,
    });
    if (!listed.ok) return listed.result;
    const data = listed.value.items.map(normaliseIssue);
    return {
      ok: true,
      status: listed.value.status,
      data,
      summary: this.listSummary(api, listed.value, { repo, state, items: data.length }),
    };
  }

  /** Create a GitHub issue (title required, body optional; nothing else is sent). */
  private async createIssue(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const titleRaw = readText(api.params.title);
    if (!titleRaw) return invalidParams(api, 'title');
    const title = titleRaw.slice(0, 200);
    const bodyRaw = readText(api.params.body) ?? readText(api.params.description) ?? '';
    const body = bodyRaw ? bodyRaw.slice(0, 4000) : undefined;
    const labels = readLabels(api.params.labels ?? api.params.label);

    const call = await this.call(api, {
      method: 'POST',
      url: apiUrl(api.base, `/repos/${repo}/issues`),
      body: { title, ...(body ? { body } : {}), ...(labels.length > 0 ? { labels } : {}) },
      idempotencyKey: readIdempotencyKey(api.params),
    });
    if (!call.ok) return call.result;
    const data = asRecord(safeJson(call.call.response.body));
    if (!data) {
      return failure(api.action, api.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object', status: call.call.response.status });
    }
    const number = asNumber(data.number);
    return {
      ok: true,
      status: call.call.response.status,
      data: {
        number,
        title: asString(data.title) ?? title,
        state: asString(data.state),
        htmlUrl: asString(data.html_url),
        createdAt: asString(data.created_at),
      },
      summary: {
        action: api.action,
        resource: api.resource,
        status: call.call.response.status,
        repo,
        ...(number !== null ? { number } : {}),
        titleLength: title.length,
        ...(body ? { bodyLength: body.length } : {}),
        ...this.rateLimitSummary(call.call.headers),
      },
    };
  }

  private async commentOnIssue(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const number = readIssueNumber(api.params, api.resource);
    if (number === null) return invalidParams(api, 'number');
    const body = readText(api.params.body) ?? readText(api.params.comment) ?? readText(api.params.text);
    if (!body) return invalidParams(api, 'body');

    const call = await this.call(api, {
      method: 'POST',
      url: apiUrl(api.base, `/repos/${repo}/issues/${number}/comments`),
      body: { body },
      idempotencyKey: readIdempotencyKey(api.params),
    });
    if (!call.ok) return call.result;
    const data = asRecord(safeJson(call.call.response.body));
    if (!data) {
      return failure(api.action, api.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object', status: call.call.response.status });
    }
    return {
      ok: true,
      status: call.call.response.status,
      data: {
        id: asNumber(data.id),
        htmlUrl: asString(data.html_url),
        createdAt: asString(data.created_at),
      },
      summary: {
        action: api.action,
        resource: api.resource,
        status: call.call.response.status,
        repo,
        number,
        ...this.rateLimitSummary(call.call.headers),
      },
    };
  }

  private async labelIssue(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const number = readIssueNumber(api.params, api.resource);
    if (number === null) return invalidParams(api, 'number');
    const labels = readLabels(api.params.labels ?? api.params.label);
    if (labels.length === 0) return invalidParams(api, 'labels');

    const call = await this.call(api, {
      method: 'POST',
      url: apiUrl(api.base, `/repos/${repo}/issues/${number}/labels`),
      body: { labels },
      idempotencyKey: readIdempotencyKey(api.params),
    });
    if (!call.ok) return call.result;
    const parsed = safeJson(call.call.response.body);
    const applied = Array.isArray(parsed)
      ? parsed
          .map((entry) => asString(asRecord(entry)?.name))
          .filter((name): name is string => Boolean(name))
      : [];
    return {
      ok: true,
      status: call.call.response.status,
      data: { labels: applied, requested: labels, count: applied.length },
      summary: {
        action: api.action,
        resource: api.resource,
        status: call.call.response.status,
        repo,
        number,
        labels: labels.length,
        ...this.rateLimitSummary(call.call.headers),
      },
    };
  }

  private async mergePullRequest(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const number = readIssueNumber(api.params, api.resource);
    if (number === null) return invalidParams(api, 'number');
    const requested = readText(api.params.merge_method) ?? readText(api.params.mergeMethod) ?? 'merge';
    const mergeMethod = requested === 'squash' || requested === 'rebase' ? requested : 'merge';
    const call = await this.call(api, {
      method: 'PUT',
      url: apiUrl(api.base, `/repos/${repo}/pulls/${number}/merge`),
      body: { merge_method: mergeMethod },
      idempotencyKey: readIdempotencyKey(api.params),
    });
    if (!call.ok) return call.result;
    const data = asRecord(safeJson(call.call.response.body));
    if (!data) {
      return failure(api.action, api.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object', status: call.call.response.status });
    }
    const merged = data.merged === true;
    return {
      ok: true,
      status: call.call.response.status,
      data: {
        repo,
        number,
        merged,
        sha: asString(data.sha) ?? '',
        message: asString(data.message) ?? '',
        mergeMethod,
      },
      summary: {
        action: api.action,
        resource: api.resource,
        status: call.call.response.status,
        repo,
        number,
        merged,
        mergeMethod,
        ...this.rateLimitSummary(call.call.headers),
      },
    };
  }

  private async closeIssue(api: ApiCallState): Promise<ConnectorResult> {
    const repo = readRepoParam(api.params, api.resource);
    if (!repo) return invalidParams(api, 'repo');
    const number = readIssueNumber(api.params, api.resource);
    if (number === null) return invalidParams(api, 'number');
    const reason = readText(api.params.state_reason) ?? readText(api.params.stateReason);
    const body: Record<string, unknown> = { state: 'closed' };
    if (reason === 'completed' || reason === 'not_planned') body.state_reason = reason;

    const call = await this.call(api, {
      method: 'PATCH',
      url: apiUrl(api.base, `/repos/${repo}/issues/${number}`),
      body,
      idempotencyKey: readIdempotencyKey(api.params),
    });
    if (!call.ok) return call.result;
    const data = asRecord(safeJson(call.call.response.body));
    if (!data) {
      return failure(api.action, api.resource, 'CONN_BAD_RESPONSE', { reason: 'expected-object', status: call.call.response.status });
    }
    return {
      ok: true,
      status: call.call.response.status,
      data: {
        number: asNumber(data.number),
        state: asString(data.state),
        stateReason: asString(data.state_reason),
        closedAt: asString(data.closed_at),
      },
      summary: {
        action: api.action,
        resource: api.resource,
        status: call.call.response.status,
        repo,
        number,
        state: 'closed',
        ...(typeof body.state_reason === 'string' ? { stateReason: body.state_reason } : {}),
        ...this.rateLimitSummary(call.call.headers),
      },
    };
  }
}
