/**
 * In-memory registry for local files the user explicitly attached to a message that
 * will be sent through a connector (QQ / OneBot local image or file).
 *
 * Security & persistence contract:
 *  - bytes live only in this process' memory, keyed by an opaque id, and are removed
 *    once a step has attempted to send them;
 *  - the plan, approval snapshot, audit and localStorage store only metadata
 *    ({ id, name, mime, size, kind }) — never the base64 payload;
 *  - after an app restart an old reference is simply unavailable and the step fails
 *    with CONN_ATTACHMENT_UNAVAILABLE instead of guessing a different file;
 *  - limits are enforced here as well as in the UI: images ≤ 5 MB (png/jpeg/webp),
 *    other files ≤ 8 MB, from the same attachment MIME allowlist the composer uses.
 */
import { DEFAULT_ATTACHMENT_LIMITS } from '../policy/attachments';
import type { LocalAttachmentMeta } from '../types';

export const MAX_LOCAL_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_LOCAL_FILE_BYTES = 8 * 1024 * 1024;
export const LOCAL_IMAGE_MIMES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_LOCAL_FILE_NAME_LENGTH = 120;

export interface LocalAttachmentPayload extends LocalAttachmentMeta {
  base64: string;
}

export type LocalAttachmentErrorCode = 'ATT_TOO_LARGE' | 'ATT_TYPE_BLOCKED' | 'ATT_NAME_INVALID' | 'ATT_FILE_INVALID';

export type RegisterLocalAttachmentResult =
  | { ok: true; meta: LocalAttachmentMeta }
  | { ok: false; errorCode: LocalAttachmentErrorCode };

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decodedBase64Bytes(raw: string): number {
  const padding = raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0;
  return (raw.length * 3) / 4 - padding;
}

export class LocalAttachmentRegistry {
  private readonly items = new Map<string, LocalAttachmentPayload>();
  private seq = 0;

  register(input: { name: string; mime: string; size: number; base64: string }): RegisterLocalAttachmentResult {
    const mime = typeof input.mime === 'string' ? input.mime.trim().toLowerCase() : '';
    if (!mime || !DEFAULT_ATTACHMENT_LIMITS.allowedMime.includes(mime)) return { ok: false, errorCode: 'ATT_TYPE_BLOCKED' };
    const kind: LocalAttachmentMeta['kind'] = mime.startsWith('image/') ? 'image' : 'file';
    if (kind === 'image' && !LOCAL_IMAGE_MIMES.includes(mime)) return { ok: false, errorCode: 'ATT_TYPE_BLOCKED' };

    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (
      name.length === 0 ||
      name.length > MAX_LOCAL_FILE_NAME_LENGTH ||
      /[\\/\u0000-\u001f]/.test(name)
    ) {
      return { ok: false, errorCode: 'ATT_NAME_INVALID' };
    }

    const raw = typeof input.base64 === 'string' ? input.base64.trim() : '';
    if (raw.length === 0 || raw.length > Math.ceil((MAX_LOCAL_FILE_BYTES / 3) * 4) + 4 || !BASE64.test(raw)) {
      return { ok: false, errorCode: 'ATT_FILE_INVALID' };
    }
    const decoded = decodedBase64Bytes(raw);
    if (!Number.isFinite(decoded) || decoded <= 0 || (raw.length !== 0 && decoded !== Math.round(decoded))) {
      return { ok: false, errorCode: 'ATT_FILE_INVALID' };
    }
    const size = Math.round(decoded);
    const limit = kind === 'image' ? MAX_LOCAL_IMAGE_BYTES : MAX_LOCAL_FILE_BYTES;
    if (size > limit) return { ok: false, errorCode: 'ATT_TOO_LARGE' };
    if (typeof input.size === 'number' && Number.isFinite(input.size) && Math.abs(input.size - size) > 2) {
      return { ok: false, errorCode: 'ATT_FILE_INVALID' };
    }

    this.seq += 1;
    const id = `lf-${Date.now().toString(36)}-${this.seq}`;
    const payload: LocalAttachmentPayload = { id, name, mime, size, kind, base64: raw };
    this.items.set(id, payload);
    return { ok: true, meta: { id, name, mime, size, kind } };
  }

  get(id: string): LocalAttachmentPayload | undefined {
    return this.items.get(id);
  }

  drop(id: string): void {
    this.items.delete(id);
  }

  size(): number {
    return this.items.size;
  }

  clear(): void {
    this.items.clear();
  }
}
