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
/** Base64 size bounds mirror the local attachment registry (5 MB images / 8 MB files). */
const MAX_IMAGE_BASE64_CHARS = Math.ceil((5 * 1024 * 1024 / 3) * 4) + 4;
const MAX_FILE_BASE64_CHARS = Math.ceil((8 * 1024 * 1024 / 3) * 4) + 4;
const LOCAL_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_FILE_NAME_CHARS = 120;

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
    const imageBase64Raw = asString(request.params.imageBase64);
    const imageMime = (asString(request.params.imageMime) ?? '').toLowerCase();
    const fileBase64Raw = asString(request.params.fileBase64);
    const fileNameRaw = asString(request.params.fileName);
    if (imageRaw !== null) {
      // Only a plain http(s) image URL is accepted here; local files come in as base64
      // from the composer registry, never as arbitrary paths or URLs built from prompts.
      if (!/^https?:\/\//i.test(imageRaw) || imageRaw.length > 2048 || /[\s\u0000-\u001f]/.test(imageRaw)) {
        return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'invalid-image-url' });
      }
    }
    if (imageBase64Raw !== null) {
      if (imageRaw !== null || fileBase64Raw !== null) {
        return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'ambiguous-media' });
      }
      if (
        imageBase64Raw.length === 0 ||
        imageBase64Raw.length > MAX_IMAGE_BASE64_CHARS ||
        !BASE64.test(imageBase64Raw) ||
        !LOCAL_IMAGE_MIMES.has(imageMime)
      ) {
        return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'invalid-image-data' });
      }
    }
    if (fileBase64Raw !== null) {
      if (imageRaw !== null || imageBase64Raw !== null) {
        return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'ambiguous-media' });
      }
      if (fileBase64Raw.length === 0 || fileBase64Raw.length > MAX_FILE_BASE64_CHARS || !BASE64.test(fileBase64Raw)) {
        return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'invalid-file-data' });
      }
      if (
        fileNameRaw === null ||
        fileNameRaw.length === 0 ||
        fileNameRaw.length > MAX_FILE_NAME_CHARS ||
        /[\\/\u0000-\u001f]/.test(fileNameRaw)
      ) {
        return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'invalid-file-name' });
      }
    }
    const isLocalImage = imageBase64Raw !== null;
    const isLocalFile = fileBase64Raw !== null;
    if (!messageRaw && imageRaw === null && !isLocalImage && !isLocalFile) {
      return failure(request.action, request.resource, 'CONN_BAD_RESPONSE', { reason: 'message-required' });
    }
    const message = messageRaw ? messageRaw.slice(0, MAX_MESSAGE_CHARS) : null;

    /* ------------------------------------------------------------ local file */
    if (isLocalFile) {
      const fileName = fileNameRaw as string;
      const fileField = `base64://${fileBase64Raw}`;
      if (isGroup) {
        const found = await resolveGroup();
        if (!found.ok) return found.result;
        const groupId = found.groupId;
        const uploadBody = /^\d+$/.test(groupId)
          ? { group_id: Number(groupId), file: fileField, name: fileName }
          : { group_id: groupId, file: fileField, name: fileName };
        const uploaded = await callGateway(transport, base, '/upload_group_file', uploadBody, token);
        if (!uploaded.ok) {
          return failure(request.action, request.resource, uploaded.errorCode ?? 'CONN_BAD_RESPONSE', {
            ...(uploaded.detail ? { detail: uploaded.detail } : {}),
          });
        }
        let captionId: unknown;
        if (message) {
          const captionBody: Record<string, unknown> = /^\d+$/.test(groupId)
            ? { group_id: Number(groupId), message }
            : { group_id: groupId, message };
          const caption = await callGateway(transport, base, '/send_group_msg', captionBody, token);
          if (!caption.ok) {
            return failure(request.action, request.resource, caption.errorCode ?? 'CONN_BAD_RESPONSE', {
              file: true,
              caption: false,
              ...(caption.detail ? { detail: caption.detail } : {}),
            });
          }
          captionId = asRecord(caption.data)?.message_id;
        }
        return {
          ok: true,
          status: 200,
          data: {
            target: targetClean,
            group_id: groupId,
            group: true,
            file: true,
            file_name: fileName,
            ...(message ? { message } : {}),
            ...(captionId !== undefined ? { message_id: captionId } : {}),
          },
          summary: { action: request.action, target: targetClean, group: true, sent: true, file: true, ...(message ? { caption: true } : {}) },
        };
      }
      const found = await resolveFriend();
      if (!found.ok) return found.result;
      const userId = found.userId;
      const uploadBody = /^\d+$/.test(userId)
        ? { user_id: Number(userId), file: fileField, name: fileName }
        : { user_id: userId, file: fileField, name: fileName };
      const uploaded = await callGateway(transport, base, '/upload_private_file', uploadBody, token);
      if (!uploaded.ok) {
        return failure(request.action, request.resource, uploaded.errorCode ?? 'CONN_BAD_RESPONSE', {
          ...(uploaded.detail ? { detail: uploaded.detail } : {}),
        });
      }
      let captionId: unknown;
      if (message) {
        const captionBody: Record<string, unknown> = /^\d+$/.test(userId)
          ? { user_id: Number(userId), message }
          : { user_id: userId, message };
        const caption = await callGateway(transport, base, '/send_private_msg', captionBody, token);
        if (!caption.ok) {
          return failure(request.action, request.resource, caption.errorCode ?? 'CONN_BAD_RESPONSE', {
            file: true,
            caption: false,
            ...(caption.detail ? { detail: caption.detail } : {}),
          });
        }
        captionId = asRecord(caption.data)?.message_id;
      }
      return {
        ok: true,
        status: 200,
        data: {
          target: targetClean,
          user_id: userId,
          file: true,
          file_name: fileName,
          ...(message ? { message } : {}),
          ...(captionId !== undefined ? { message_id: captionId } : {}),
        },
        summary: { action: request.action, target: targetClean, sent: true, file: true, ...(message ? { caption: true } : {}) },
      };
    }

    /* ------------------------------------------- text and/or (local) image */
    const payload: unknown = isLocalImage
      ? [
          ...(message ? [{ type: 'text', data: { text: message } }] : []),
          { type: 'image', data: { file: `base64://${imageBase64Raw}` } },
        ]
      : imageRaw
        ? [
            ...(message ? [{ type: 'text', data: { text: message } }] : []),
            { type: 'image', data: { file: imageRaw } },
          ]
        : message;
    const imageSummary = (() => {
      if (!imageRaw) return {};
      try {
        const parsed = new URL(imageRaw);
        return { image_host: parsed.host };
      } catch {
        return {};
      }
    })();
    const mediaFields = imageRaw
      ? { image: true, ...imageSummary }
      : isLocalImage
        ? { image: true, image_source: 'local', image_mime: imageMime }
        : message
          ? { message }
          : {};
    const imageFlag = imageRaw !== null || isLocalImage;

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
        summary: { action: request.action, target: targetClean, group: true, sent: true, ...(imageFlag ? { image: true } : {}) },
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
      summary: { action: request.action, target, sent: true, ...(imageFlag ? { image: true } : {}) },
    };
  }
}
