/**
 * Notion connector — real REST calls with an integration token.
 *
 * Actions: `notion.read` (search pages, or read a page's block summary), `notion.search`
 * (search pages and databases by keyword), `notion.query` (read rows of a database),
 * `notion.create` (create a page in a database found by name), `notion.update`
 * (append a paragraph block to a page found by name). Everything goes through the
 * injected HttpTransport; the token is sent as a Bearer header and never appears in a
 * URL, summary or error. No policy/approval logic lives here — the kernel owns that.
 */
import type { HttpTransport, HttpRequest } from '../net/transport';
import { TransportError } from '../net/transport';
import type { ConnectorAdapter, ConnectorContext, ConnectorErrorCode, ConnectorRequest, ConnectorResult } from './types';
import { classifyStatus } from './types';
import { USER_AGENT } from './user-agent';

const DEFAULT_BASE_URL = 'https://api.notion.com';
const NOTION_VERSION = '2022-06-28';
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 512 * 1024;
const JSON_MEDIA_TYPE = 'application/json';

export const NOTION_CONNECTOR_ACTIONS: readonly string[] = [
  'notion.read',
  'notion.search',
  'notion.query',
  'notion.create',
  'notion.update',
];
const SUPPORTED = new Set(NOTION_CONNECTOR_ACTIONS);

type Obj = Record<string, unknown>;

function asRecord(value: unknown): Obj | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
}
function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function failure(action: string, resource: string, errorCode: ConnectorErrorCode, summary: Record<string, unknown> = {}): ConnectorResult {
  return { ok: false, errorCode, summary: { action, resource, ...summary } };
}
function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(value) || /^[0-9a-f]{32}$/i.test(value);
}
function richText(items: unknown): string {
  return asArray(items)
    .map((item) => {
      const record = asRecord(item);
      if (!record) return '';
      return asString(record.plain_text) ?? asString(asRecord(record.text)?.content) ?? '';
    })
    .join('');
}
function titleOf(object: Obj): string {
  if (Array.isArray(object.title)) {
    const joined = richText(object.title);
    if (joined) return joined;
  }
  const properties = asRecord(object.properties);
  if (properties) {
    for (const value of Object.values(properties)) {
      const property = asRecord(value);
      if (!property) continue;
      if (property.type === 'title' || Array.isArray(property.title)) {
        const joined = richText(property.title);
        if (joined) return joined;
      }
    }
  }
  return '';
}
function normalise(value: string): string {
  return value.trim().toLowerCase();
}

function resolveBase(baseUrl: string | undefined): { base: string; urlClass: 'configured-base' | 'dynamic' } | null {
  const raw = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (!raw) return { base: DEFAULT_BASE_URL, urlClass: 'dynamic' };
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
  const base = url.href.replace(/\/+$/, '');
  return { base: base || url.origin, urlClass: 'configured-base' };
}

async function call(
  transport: HttpTransport,
  base: { base: string; urlClass: 'configured-base' | 'dynamic' },
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  token: string,
  body?: Obj,
): Promise<{ ok: true; data: Obj } | { ok: false; errorCode: ConnectorErrorCode; detail?: string }> {
  const request: HttpRequest = {
    method,
    url: `${base.base}${path}`,
    headers: {
      authorization: `Bearer ${token}`,
      accept: JSON_MEDIA_TYPE,
      'notion-version': NOTION_VERSION,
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
    if (response.status === 401) return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED' };
    if (response.status === 403) return { ok: false, errorCode: 'CONN_FORBIDDEN' };
    if (response.status === 404) return { ok: false, errorCode: 'CONN_NOT_FOUND' };
    const mapped = classifyStatus(response.status);
    if (mapped) return { ok: false, errorCode: mapped };
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      return { ok: false, errorCode: 'CONN_BAD_RESPONSE' };
    }
    const record = asRecord(parsed);
    if (!record) return { ok: false, errorCode: 'CONN_BAD_RESPONSE' };
    if (record.object === 'error') {
      const code = asString(record.code);
      if (code === 'unauthorized') return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED' };
      if (code === 'restricted_resource') return { ok: false, errorCode: 'CONN_FORBIDDEN' };
      if (code === 'object_not_found') return { ok: false, errorCode: 'CONN_NOT_FOUND' };
      return { ok: false, errorCode: 'CONN_BAD_RESPONSE', ...(code ? { detail: code } : {}) };
    }
    return { ok: true, data: record };
  } catch (error) {
    if (error instanceof TransportError) {
      const code: ConnectorErrorCode =
        error.code === 'NET_OFFLINE' || error.code === 'NET_TIMEOUT' || error.code === 'SSRF_BLOCKED' ? error.code : 'NET_ERROR';
      return { ok: false, errorCode: code };
    }
    return { ok: false, errorCode: 'NET_ERROR' };
  }
}

export type NotionTokenVerification =
  | { ok: true; name: string; id?: string }
  | { ok: false; errorCode: ConnectorErrorCode; detail?: string };

/** Verify an integration token with `GET /v1/users/me` before anything is stored. */
export async function verifyNotionToken(transport: HttpTransport, token: string, baseUrl?: string): Promise<NotionTokenVerification> {
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed || trimmed.length > 512 || /[\s\u0000-\u001f]/.test(trimmed)) {
    return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED', detail: 'malformed-token' };
  }
  const base = resolveBase(baseUrl);
  if (!base) return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'invalid-base-url' };
  const result = await call(transport, base, 'GET', '/v1/users/me', trimmed);
  if (!result.ok) return { ok: false, errorCode: result.errorCode, ...(result.detail ? { detail: result.detail } : {}) };
  const name = asString(result.data.name) ?? 'Notion integration';
  const id = asString(result.data.id) ?? undefined;
  return { ok: true, name, ...(id ? { id } : {}) };
}

async function readToken(context: ConnectorContext): Promise<{ ok: true; token: string } | { ok: false; result: ConnectorResult }> {
  if (!context.tokenRef || !context.readSecret) {
    return { ok: false, result: failure('notion.read', '', 'CONN_NOT_CONNECTED', { reason: 'no-secret-resolver' }) };
  }
  try {
    const value = await context.readSecret(context.tokenRef);
    if (!value || !value.trim()) return { ok: false, result: failure('notion.read', '', 'CONN_NOT_CONNECTED', { reason: 'secret-unavailable' }) };
    return { ok: true, token: value.trim() };
  } catch {
    return { ok: false, result: failure('notion.read', '', 'CONN_NOT_CONNECTED', { reason: 'secret-unavailable' }) };
  }
}

function pageSummary(page: Obj): Obj {
  return {
    id: asString(page.id) ?? '',
    title: titleOf(page),
    url: asString(page.url) ?? '',
    object: asString(page.object) ?? 'page',
  };
}


function propertyText(value: unknown): string {
  const property = asRecord(value);
  if (!property) return '';
  const type = asString(property.type);
  switch (type) {
    case 'title':
      return richText(property.title);
    case 'rich_text':
      return richText(property.rich_text);
    case 'select':
      return asString(asRecord(property.select)?.name) ?? '';
    case 'status':
      return asString(asRecord(property.status)?.name) ?? '';
    case 'multi_select':
      return asArray(property.multi_select)
        .map((entry) => asString(asRecord(entry)?.name) ?? '')
        .filter(Boolean)
        .join(', ');
    case 'number':
      return typeof property.number === 'number' ? String(property.number) : '';
    case 'checkbox':
      return property.checkbox === true ? 'true' : property.checkbox === false ? 'false' : '';
    case 'date':
      return asString(asRecord(property.date)?.start) ?? '';
    case 'url':
      return asString(property.url) ?? '';
    case 'email':
      return asString(property.email) ?? '';
    default:
      return '';
  }
}

function summariseProperties(row: Obj): Record<string, string> {
  const properties = asRecord(row.properties);
  const out: Record<string, string> = {};
  if (!properties) return out;
  for (const [key, value] of Object.entries(properties)) {
    const text = propertyText(value);
    if (text) out[key] = text.slice(0, 200);
  }
  return out;
}

export class NotionConnector implements ConnectorAdapter {
  readonly service = 'notion' as const;

  supports(action: string): boolean {
    return SUPPORTED.has(action);
  }

  async execute(request: ConnectorRequest, context: ConnectorContext): Promise<ConnectorResult> {
    if (!this.supports(request.action)) {
      return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'unsupported-action' });
    }
    const tokenState = await readToken(context);
    if (!tokenState.ok) return tokenState.result;
    const token = tokenState.token;
    const transport = context.transport;
    const params = request.params;
    const base = resolveBase(context.baseUrl);
    if (!base) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'invalid-base-url' });
    const api = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: Obj) => call(transport, base, method, path, token, body);

    const search = async (query: string | undefined, limit: number, objectType?: 'page' | 'database') => {
      const body: Obj = { page_size: limit };
      if (query) body.query = query;
      if (objectType) body.filter = { property: 'object', value: objectType };
      return api('POST', '/v1/search', body);
    };

    const searchPage = async (name: string) => {
      const found = await search(name, 20, 'page');
      if (!found.ok) return found;
      const results = asArray(found.data.results);
      const target = normalise(name);
      const pages = results.map((entry) => asRecord(entry)).filter((entry): entry is Obj => entry !== null);
      const match =
        pages.find((page) => normalise(titleOf(page)) === target) ??
        pages.find((page) => normalise(titleOf(page)).includes(target) || target.includes(normalise(titleOf(page))));
      if (!match) return null;
      return { ok: true as const, page: match };
    };

    const searchDatabase = async (name: string) => {
      const found = await search(name, 20, 'database');
      if (!found.ok) return found;
      const target = normalise(name);
      const databases = asArray(found.data.results)
        .map((entry) => asRecord(entry))
        .filter((entry): entry is Obj => entry !== null);
      const match =
        databases.find((database) => normalise(titleOf(database)) === target) ??
        databases.find((database) => normalise(titleOf(database)).includes(target));
      if (!match) return null;
      return { ok: true as const, database: match };
    };

    const listBlocks = async (pageId: string, limit: number) => {
      const response = await api('GET', `/v1/blocks/${encodeURIComponent(pageId)}/children?page_size=${Math.min(Math.max(limit, 1), 100)}`);
      if (!response.ok) return response;
      const blocks = asArray(response.data.results).map((entry) => asRecord(entry)).filter((entry): entry is Obj => entry !== null);
      const types: Record<string, number> = {};
      for (const block of blocks) {
        const type = asString(block.type) ?? 'unknown';
        types[type] = (types[type] ?? 0) + 1;
      }
      return { ok: true as const, blocks, types };
    };

    if (request.action === 'notion.search') {
      const query = asString(params.query);
      if (!query) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'query-required' });
      const limit = typeof params.pages === 'number' ? params.pages : 10;
      const found = await search(query, Math.min(Math.max(limit, 1), 20));
      if (!found.ok) return failure(request.action, request.resource, found.errorCode);
      const results = asArray(found.data.results)
        .map((entry) => asRecord(entry))
        .filter((entry): entry is Obj => entry !== null)
        .map((entry) => ({ ...pageSummary(entry), object: asString(entry.object) ?? 'page' }));
      return {
        ok: true,
        status: 200,
        data: { query, results, count: results.length },
        summary: { action: request.action, query, count: results.length },
      };
    }

    if (request.action === 'notion.query') {
      const databaseName = asString(params.database);
      if (!databaseName) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'database-required' });
      let databaseId: string | null = isUuid(databaseName) ? databaseName : null;
      let databaseTitle = databaseName;
      if (!databaseId) {
        const found = await searchDatabase(databaseName);
        if (found === null) {
          return { ok: false, errorCode: 'CONN_NOT_FOUND', summary: { action: request.action, resource: request.resource, reason: 'database-not-found' } };
        }
        if (!found.ok) return failure(request.action, request.resource, found.errorCode);
        databaseId = asString(found.database.id);
        databaseTitle = titleOf(found.database) || databaseName;
      }
      if (!databaseId) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'database-id-missing' });
      const limit = typeof params.rows === 'number' ? params.rows : 10;
      const queried = await api('POST', `/v1/databases/${encodeURIComponent(databaseId)}/query`, {
        page_size: Math.min(Math.max(limit, 1), 50),
      });
      if (!queried.ok) return failure(request.action, request.resource, queried.errorCode);
      const rows = asArray(queried.data.results)
        .map((entry) => asRecord(entry))
        .filter((entry): entry is Obj => entry !== null)
        .map((row) => ({
          id: asString(row.id) ?? '',
          title: titleOf(row),
          url: asString(row.url) ?? '',
          properties: summariseProperties(row),
        }));
      return {
        ok: true,
        status: 200,
        data: { database: { id: databaseId, title: databaseTitle }, rows, count: rows.length },
        summary: { action: request.action, database: databaseTitle, count: rows.length },
      };
    }

    if (request.action === 'notion.read') {
      const name = asString(params.page) ?? asString(params.query) ?? asString(params.database);
      const blockLimit = typeof params.blocks === 'number' ? params.blocks : 100;
      if (name && isUuid(name)) {
        const page = await api('GET', `/v1/pages/${encodeURIComponent(name)}`);
        if (!page.ok) return failure(request.action, request.resource, page.errorCode);
        const blocks = await listBlocks(name, blockLimit);
        if (!blocks.ok) return failure(request.action, request.resource, blocks.errorCode);
        return {
          ok: true,
          status: 200,
          data: { ...pageSummary(page.data), block_count: blocks.blocks.length, block_types: blocks.types },
          summary: { action: request.action, page: pageSummary(page.data).title, blocks: blocks.blocks.length },
        };
      }
      if (name) {
        const found = await searchPage(name);
        if (found === null) {
          return { ok: false, errorCode: 'CONN_NOT_FOUND', summary: { action: request.action, resource: request.resource, reason: 'page-not-found' } };
        }
        if (!found.ok) return failure(request.action, request.resource, found.errorCode);
        const page = pageSummary(found.page);
        const blocks = await listBlocks(page.id as string, blockLimit);
        if (!blocks.ok) return failure(request.action, request.resource, blocks.errorCode);
        return {
          ok: true,
          status: 200,
          data: { ...page, block_count: blocks.blocks.length, block_types: blocks.types },
          summary: { action: request.action, page: page.title, blocks: blocks.blocks.length },
        };
      }
      const limit = typeof params.pages === 'number' ? params.pages : typeof params.sources === 'number' ? params.sources : 5;
      const found = await search(undefined, Math.min(Math.max(limit, 1), 20));
      if (!found.ok) return failure(request.action, request.resource, found.errorCode);
      const results = asArray(found.data.results)
        .map((entry) => asRecord(entry))
        .filter((entry): entry is Obj => entry !== null)
        .map((entry) => ({ ...pageSummary(entry), object: asString(entry.object) ?? 'page' }));
      return {
        ok: true,
        status: 200,
        data: { results, count: results.length },
        summary: { action: request.action, count: results.length },
      };
    }

    if (request.action === 'notion.create') {
      const databaseName = asString(params.database) ?? asString(params.parent);
      if (!databaseName) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'database-required' });
      let databaseId: string | null = null;
      if (isUuid(databaseName)) databaseId = databaseName;
      else {
        const found = await searchDatabase(databaseName);
        if (found === null) {
          return { ok: false, errorCode: 'CONN_NOT_FOUND', summary: { action: request.action, resource: request.resource, reason: 'database-not-found' } };
        }
        if (!found.ok) return failure(request.action, request.resource, found.errorCode);
        databaseId = asString(found.database.id);
      }
      if (!databaseId) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'database-id-missing' });
      const schema = await api('GET', `/v1/databases/${encodeURIComponent(databaseId)}`);
      if (!schema.ok) return failure(request.action, request.resource, schema.errorCode);
      const properties = asRecord(schema.data.properties) ?? {};
      const titleKey = Object.keys(properties).find((key) => asRecord(properties[key])?.type === 'title') ?? 'Name';
      const title = asString(params.title) ?? asString(params.name) ?? 'Omni page';
      const content = asString(params.content) ?? `Created by Omni: ${title}`;
      const created = await api('POST', '/v1/pages', {
        parent: { database_id: databaseId },
        properties: { [titleKey]: { title: [{ text: { content: title } }] } },
        children: [
          { object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content } }] } },
        ],
      });
      if (!created.ok) return failure(request.action, request.resource, created.errorCode);
      const pageId = asString(created.data.id) ?? '';
      return {
        ok: true,
        status: 200,
        data: { page_id: pageId, url: asString(created.data.url) ?? '', database_id: databaseId, title },
        summary: { action: request.action, page_id: pageId, title },
      };
    }

    if (request.action === 'notion.update') {
      const pageName = asString(params.page) ?? asString(params.query);
      if (!pageName) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'page-required' });
      let pageId: string | null = null;
      let pageTitle = pageName;
      if (isUuid(pageName)) pageId = pageName;
      else {
        const found = await searchPage(pageName);
        if (found === null) {
          return { ok: false, errorCode: 'CONN_NOT_FOUND', summary: { action: request.action, resource: request.resource, reason: 'page-not-found' } };
        }
        if (!found.ok) return failure(request.action, request.resource, found.errorCode);
        pageId = asString(found.page.id);
        pageTitle = titleOf(found.page) || pageName;
      }
      if (!pageId) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'page-id-missing' });
      const content = asString(params.content) ?? 'Updated by Omni';
      const appended = await api('PATCH', `/v1/blocks/${encodeURIComponent(pageId)}/children`, {
        children: [{ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content } }] } }],
      });
      if (!appended.ok) return failure(request.action, request.resource, appended.errorCode);
      const blockIds = asArray(appended.data.results)
        .map((entry) => asRecord(entry))
        .filter((entry): entry is Obj => entry !== null)
        .map((entry) => asString(entry.id) ?? '')
        .filter(Boolean);
      return {
        ok: true,
        status: 200,
        data: { page_id: pageId, page: pageTitle, appended_blocks: blockIds.length, block_ids: blockIds },
        summary: { action: request.action, page_id: pageId, appended: blockIds.length },
      };
    }

    return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'unsupported-action' });
  }
}
