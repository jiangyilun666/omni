/**
 * OneBot 11 HTTP gateway connector (QQ).
 *
 * QQ personal accounts have no official HTTP API. The practical real-world path is a
 * local OneBot 11 gateway such as NapCat / LLOneBot, which exposes an HTTP API on the
 * machine (or on a LAN host). This adapter is deliberately small and dumb, like the
 * GitHub one: it turns one catalogued action into HTTP calls and classifies the answer.
 *
 * Supported actions: `friend.find` and `message.send` — resolve a friend/group by
 * nickname/remark/name (or accept a numeric id directly), then send text and/or an
 * image URL via `send_private_msg` / `send_group_msg`.
 *
 * Protocol details:
 *  - the gateway URL is a user-configured base (`urlClass: 'configured-base'`), so a
 *    loopback/LAN http gateway is allowed by the transport policy;
 *  - the access token (optional in OneBot) is sent as `Authorization: Bearer <token>`
 *    and never placed in a URL, a summary or an error;
 *  - responses are `{status:'ok', retcode:0, data:...}`; a non-`ok` body or non-zero
 *    retcode maps to a connector error instead of pretending a message was sent.
 */
import type { HttpTransport, HttpRequest } from '../net/transport';
import { TransportError } from '../net/transport';
import type {
  ConnectorAdapter,
  ConnectorContext,
  ConnectorErrorCode,
  ConnectorRequest,
  ConnectorResult,
} from './types';
import { classifyStatus } from './types';
import { USER_AGENT } from './user-agent';

const DEFAULT_BASE_URL = 'http://127.0.0.1:3000';
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 256 * 1024;
const MAX_ERROR_TEXT = 200;
const MAX_MESSAGE_CHARS = 2000;

export const ONEBOT_CONNECTOR_ACTIONS: readonly string[] = ['friend.find', 'message.send'];
const SUPPORTED = new Set(ONEBOT_CONNECTOR_ACTIONS);

interface ResolvedBase {
  base: string;
  urlClass: 'configured-base';
}

function resolveBase(baseUrl: string | undefined): ResolvedBase | null {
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
  const base = url.href.replace(/\/+$/, '');
  return { base, urlClass: 'configured-base' };
}

function failure(action: string, resource: string, errorCode: ConnectorErrorCode, summary: Record<string, unknown> = {}): ConnectorResult {
  return { ok: false, errorCode, summary: { action, resource, ...summary } };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

interface Envelope {
  ok: boolean;
  data?: unknown;
  errorCode?: ConnectorErrorCode;
  detail?: string;
}

async function callGateway(
  transport: HttpTransport,
  base: ResolvedBase,
  path: string,
  body: Record<string, unknown>,
  token: string | null,
): Promise<Envelope> {
  const request: HttpRequest = {
    method: 'POST',
    url: `${base.base}${path}`,
    headers: {
      'content-type': 'application/json',
      'user-agent': USER_AGENT,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    urlClass: base.urlClass,
    timeoutMs: TIMEOUT_MS,
    maxBytes: MAX_BYTES,
  };
  try {
    const response = await transport.request(request);
    if (response.status === 401) return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED' };
    if (response.status === 403) return { ok: false, errorCode: 'CONN_FORBIDDEN' };
    const mapped = classifyStatus(response.status);
    if (mapped) return { ok: false, errorCode: mapped };
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'invalid-json' };
    }
    const record = asRecord(parsed);
    if (!record) return { ok: false, errorCode: 'CONN_BAD_RESPONSE' };
    const status = record.status;
    const retcode = record.retcode;
    const ok = (status === undefined || status === 'ok') && (retcode === undefined || retcode === 0);
    if (!ok) {
      const message = typeof record.message === 'string' ? record.message.slice(0, MAX_ERROR_TEXT) : undefined;
      const code: ConnectorErrorCode = retcode === 1403 ? 'CONN_FORBIDDEN' : 'CONN_BAD_RESPONSE';
      return { ok: false, errorCode: code, ...(message ? { detail: message } : {}) };
    }
    return { ok: true, data: record.data };
  } catch (error) {
    if (error instanceof TransportError) {
      const code: ConnectorErrorCode =
        error.code === 'NET_OFFLINE' || error.code === 'NET_TIMEOUT' || error.code === 'SSRF_BLOCKED'
          ? error.code
          : 'NET_ERROR';
      return { ok: false, errorCode: code };
    }
    // fetch itself rejects (connection refused, DNS, abort) with a TypeError — that is a
    // network failure, not a malformed gateway response.
    return { ok: false, errorCode: 'NET_ERROR' };
  }
}

async function readToken(context: ConnectorContext): Promise<{ ok: true; token: string | null } | { ok: false; result: ConnectorResult }> {
  // OneBot access tokens are optional; a missing tokenRef simply means "no auth header".
  if (!context.tokenRef) return { ok: true, token: null };
  if (!context.readSecret) return { ok: false, result: failure('message.send', '', 'CONN_NOT_CONNECTED', { reason: 'no-secret-resolver' }) };
  try {
    const value = await context.readSecret(context.tokenRef);
    return { ok: true, token: typeof value === 'string' && value.trim() ? value.trim() : null };
  } catch {
    return { ok: true, token: null };
  }
}

export type OneBotVerification =
  | { ok: true; nickname: string; userId?: string }
  | { ok: false; errorCode: ConnectorErrorCode; detail?: string };

/**
 * Verify a gateway (and optional token) with `get_login_info`. Called by the connect
 * wizard before a credential is stored; a wrong token or unreachable gateway fails here.
 */
export async function verifyOneBot(transport: HttpTransport, baseUrl: string | undefined, token?: string): Promise<OneBotVerification> {
  const base = resolveBase(baseUrl || DEFAULT_BASE_URL);
  if (!base) return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'invalid-base-url' };
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (trimmed.length > 512 || /[\s\u0000-\u001f]/.test(trimmed)) {
    return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED', detail: 'malformed-token' };
  }
  const result = await callGateway(transport, base, '/get_login_info', {}, trimmed || null);
  if (!result.ok) return { ok: false, errorCode: result.errorCode ?? 'CONN_BAD_RESPONSE', ...(result.detail ? { detail: result.detail } : {}) };
  const data = asRecord(result.data);
  const nickname = data ? asString(data.nickname) : null;
  const userId = data ? asString(data.user_id) : null;
  if (!nickname && !userId) return { ok: false, errorCode: 'CONN_BAD_RESPONSE', detail: 'no-account-info' };
  return { ok: true, nickname: nickname ?? `QQ ${userId}` };
}

export class OneBotConnector implements ConnectorAdapter {
  readonly service = 'qq' as const;

  supports(action: string): boolean {
    return SUPPORTED.has(action);
  }

  async execute(request: ConnectorRequest, context: ConnectorContext): Promise<ConnectorResult> {
    if (!this.supports(request.action)) {
      return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'unsupported-action' });
    }
    const base = resolveBase(context.baseUrl);
    if (!base) return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'invalid-base-url' });
    const tokenState = await readToken(context);
    if (!tokenState.ok) {
      return failure(request.action, request.resource, 'CONN_NOT_CONNECTED', { reason: 'token-unavailable' });
    }
    const token = tokenState.token;
    const transport = context.transport;

    const targetRaw = asString(request.params.target);
    if (!targetRaw) {
      return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'target-required' });
    }
    const targetClean = targetRaw.slice(0, 80).replace(/^@/, '');
    const isGroup = request.params.group === true || request.params.group === 'true';

    const resolveFriend = async (): Promise<{ ok: true; userId: string; nickname?: string } | { ok: false; result: ConnectorResult }> => {
      if (/^\d{5,12}$/.test(targetClean)) return { ok: true, userId: targetClean };
      const friends = await callGateway(transport, base, '/get_friend_list', {}, token);
      if (!friends.ok) {
        return {
          ok: false,
          result: failure(request.action, request.resource, friends.errorCode ?? 'CONN_BAD_RESPONSE', {
            ...(friends.detail ? { detail: friends.detail } : {}),
          }),
        };
      }
      if (!Array.isArray(friends.data)) {
        return { ok: false, result: failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'friend-list-shape' }) };
      }
      const lowered = targetClean.toLowerCase();
      for (const entry of friends.data) {
        const friend = asRecord(entry);
        if (!friend) continue;
        const nickname = asString(friend.nickname) ?? '';
        const remark = asString(friend.remark) ?? '';
        if (nickname.toLowerCase() === lowered || remark.toLowerCase() === lowered) {
          const id = asString(friend.user_id);
          if (id) return { ok: true, userId: id, ...(nickname ? { nickname } : {}) };
        }
      }
      return {
        ok: false,
        result: {
          ok: false,
          errorCode: 'CONN_NOT_FOUND',
          summary: { action: request.action, resource: request.resource, reason: 'friend-not-found' },
        },
      };
    };

    const resolveGroup = async (): Promise<{ ok: true; groupId: string; groupName?: string } | { ok: false; result: ConnectorResult }> => {
      if (/^\d{5,12}$/.test(targetClean)) return { ok: true, groupId: targetClean };
      const groups = await callGateway(transport, base, '/get_group_list', {}, token);
      if (!groups.ok) {
        return {
          ok: false,
          result: failure(request.action, request.resource, groups.errorCode ?? 'CONN_BAD_RESPONSE', {
            ...(groups.detail ? { detail: groups.detail } : {}),
          }),
        };
      }
      if (!Array.isArray(groups.data)) {
        return { ok: false, result: failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'group-list-shape' }) };
      }
      // “在摸鱼群发消息” often drops the trailing 群 from the name when the group is
      // actually called “摸鱼群”; compare with trailing 群/whitespace stripped on both sides.
      const normalise = (value: string): string => value.trim().toLowerCase().replace(/\s*群$/, '');
      const lowered = normalise(targetClean);
      for (const entry of groups.data) {
        const group = asRecord(entry);
        if (!group) continue;
        const name = asString(group.group_name) ?? '';
        if (normalise(name) === lowered) {
          const id = asString(group.group_id);
          if (id) return { ok: true, groupId: id, ...(name ? { groupName: name } : {}) };
        }
      }
      return {
        ok: false,
        result: {
          ok: false,
          errorCode: 'CONN_NOT_FOUND',
          summary: { action: request.action, resource: request.resource, reason: 'group-not-found' },
        },
      };
    };

    if (request.action === 'friend.find') {
      if (isGroup) {
        const found = await resolveGroup();
        if (!found.ok) return found.result;
        return {
          ok: true,
          status: 200,
          data: { target: targetClean, group_id: found.groupId, group: true, ...(found.groupName ? { group_name: found.groupName } : {}) },
          summary: { action: request.action, target: targetClean, group: true, found: true },
        };
      }
      const found = await resolveFriend();
      if (!found.ok) return found.result;
      return {
        ok: true,
        status: 200,
        data: { target: targetClean, user_id: found.userId, ...(found.nickname ? { nickname: found.nickname } : {}) },
        summary: { action: request.action, target: targetClean, found: true },
      };
    }

    const messageRaw = asString(request.params.message);
    const imageRaw = asString(request.params.imageUrl);
    if (imageRaw !== null) {
      // Only a plain http(s) image URL is supported here; local paths and base64 are
      // deliberately out of scope (they would let a prompt read arbitrary local files
      // through the gateway).
      if (!/^https?:\/\//i.test(imageRaw) || imageRaw.length > 2048 || /[\s\u0000-\u001f]/.test(imageRaw)) {
        return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'invalid-image-url' });
      }
    }
    if (!messageRaw && imageRaw === null) {
      return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'message-required' });
    }
    const message = messageRaw ? messageRaw.slice(0, MAX_MESSAGE_CHARS) : null;
    // OneBot 11 message segments: text (optional) + image by URL. Sent as an array so the
    // gateway does not have to parse CQ escape codes; the URL is the user's own.
    const payload: unknown = imageRaw
      ? [
          ...(message ? [{ type: 'text', data: { text: message } }] : []),
          { type: 'image', data: { file: imageRaw } },
        ]
      : message;
    const imageSummary = (() => {
      if (!imageRaw) return {};
      try {
        const parsed = new URL(imageRaw);
        return { image: true, image_host: parsed.host };
      } catch {
        return { image: true };
      }
    })();
    const mediaFields = imageRaw ? { image: true, ...imageSummary } : message ? { message } : {};
    if (isGroup) {
      const found = await resolveGroup();
      if (!found.ok) return found.result;
      const groupId = found.groupId;
      const sendBody = /^\d+$/.test(groupId) ? { group_id: Number(groupId), message: payload } : { group_id: groupId, message: payload };
      const sent = await callGateway(transport, base, '/send_group_msg', sendBody, token);
      if (!sent.ok) {
        return failure(request.action, request.resource, sent.errorCode ?? 'CONN_BAD_RESPONSE', {
          ...(sent.detail ? { detail: sent.detail } : {}),
        });
      }
      const sentData = asRecord(sent.data);
      return {
        ok: true,
        status: 200,
        data: {
          target: targetClean,
          group_id: groupId,
          group: true,
          ...(message ? { message } : {}),
          ...mediaFields,
          ...(sentData && sentData.message_id !== undefined ? { message_id: sentData.message_id } : {}),
        },
        summary: { action: request.action, target: targetClean, group: true, sent: true, ...(imageRaw ? { image: true } : {}) },
      };
    }

    const found = await resolveFriend();
    if (!found.ok) return found.result;
    const userId = found.userId;
    const target = targetClean;
    const sendBody = /^\d+$/.test(userId) ? { user_id: Number(userId), message: payload } : { user_id: userId, message: payload };
    const sent = await callGateway(transport, base, '/send_private_msg', sendBody, token);
    if (!sent.ok) {
      return failure(request.action, request.resource, sent.errorCode ?? 'CONN_BAD_RESPONSE', {
        ...(sent.detail ? { detail: sent.detail } : {}),
      });
    }
    const sentData = asRecord(sent.data);
    return {
      ok: true,
      status: 200,
      data: {
        target,
        user_id: userId,
        ...(message ? { message } : {}),
        ...mediaFields,
        ...(sentData && sentData.message_id !== undefined ? { message_id: sentData.message_id } : {}),
      },
      summary: { action: request.action, target, sent: true, ...(imageRaw ? { image: true } : {}) },
    };
  }
}
