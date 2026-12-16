/**
 * In-memory registry for local files the user explicitly attached to a message that
 * will be sent through a connector (QQ / OneBot local image or file).
 *
 * Security & persistence contract:
 *  - bytes live only in this process' memory, keyed by an opaque id, and are removed
 *    once a step has attempted to send them;
 *  - the plan, approval snapshot, audit and localStorage store only metadata
 *    ({ id, name, mime, size, kind, sha256 }) — never the base64 payload;
 *  - after an app restart an old reference is simply unavailable; the user can
 *    **re-attach the same file** (`restore`), which is accepted only when name, MIME,
 *    size, kind and SHA-256 all match the pending metadata — never a silently
 *    different file. Without that, the step fails honestly with
 *    CONN_ATTACHMENT_UNAVAILABLE;
 *  - limits are enforced here as well as in the UI: images ≤ 5 MB (png/jpeg/webp),
 *    other files ≤ 8 MB, from the same attachment MIME allowlist the composer uses.
 */
import { DEFAULT_ATTACHMENT_LIMITS } from '../policy/attachments';
import { sha256Bytes, toHex } from '../lib/hash';
import type { LocalAttachmentMeta } from '../types';

export const MAX_LOCAL_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_LOCAL_FILE_BYTES = 8 * 1024 * 1024;
export const LOCAL_IMAGE_MIMES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_LOCAL_FILE_NAME_LENGTH = 120;

export interface LocalAttachmentPayload extends LocalAttachmentMeta {
  base64: string;
  sha256: string;
}

export type LocalAttachmentErrorCode = 'ATT_TOO_LARGE' | 'ATT_TYPE_BLOCKED' | 'ATT_NAME_INVALID' | 'ATT_FILE_INVALID' | 'ATT_HASH_MISMATCH';

export type RegisterLocalAttachmentResult =
  | { ok: true; meta: LocalAttachmentMeta }
  | { ok: false; errorCode: LocalAttachmentErrorCode };

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decodedBase64Bytes(raw: string): number {
  const padding = raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0;
  return (raw.length * 3) / 4 - padding;
}

/** Decode validated base64 to bytes without Node's Buffer (browser + Node 24 `atob`). */
function base64ToBytes(raw: string): Uint8Array {
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

interface PreparedAttachment {
  meta: LocalAttachmentMeta;
  base64: string;
  sha256: string;
}

export class LocalAttachmentRegistry {
  private readonly items = new Map<string, LocalAttachmentPayload>();
  private seq = 0;

  private prepare(input: { name: string; mime: string; size: number; base64: string }): { ok: true; value: PreparedAttachment } | { ok: false; errorCode: LocalAttachmentErrorCode } {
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
    if (!Number.isFinite(decoded) || decoded <= 0 || decoded !== Math.round(decoded)) {
      return { ok: false, errorCode: 'ATT_FILE_INVALID' };
    }
    const size = Math.round(decoded);
    const limit = kind === 'image' ? MAX_LOCAL_IMAGE_BYTES : MAX_LOCAL_FILE_BYTES;
    if (size > limit) return { ok: false, errorCode: 'ATT_TOO_LARGE' };
    if (typeof input.size === 'number' && Number.isFinite(input.size) && Math.abs(input.size - size) > 2) {
      return { ok: false, errorCode: 'ATT_FILE_INVALID' };
    }
    const bytes = base64ToBytes(raw);
    const sha256 = toHex(sha256Bytes(bytes));
    return {
      ok: true,
      value: {
        meta: { id: '', name, mime, size, kind, sha256 },
        base64: raw,
        sha256,
      },
    };
  }

  register(input: { name: string; mime: string; size: number; base64: string }): RegisterLocalAttachmentResult {
    const prepared = this.prepare(input);
    if (!prepared.ok) return prepared;
    this.seq += 1;
    const id = `lf-${Date.now().toString(36)}-${this.seq}`;
    const meta: LocalAttachmentMeta = { ...prepared.value.meta, id };
    this.items.set(id, { ...meta, base64: prepared.value.base64, sha256: prepared.value.sha256 });
    return { ok: true, meta };
  }

  /**
   * Restore bytes for a pending attachment after a restart. The selected file must
   * match the persisted metadata (name, MIME, kind, size and SHA-256 when recorded).
   */
  restore(meta: LocalAttachmentMeta, input: { name: string; mime: string; size: number; base64: string }): RegisterLocalAttachmentResult {
    if (!meta || typeof meta.id !== 'string' || meta.id.length === 0) return { ok: false, errorCode: 'ATT_FILE_INVALID' };
    const prepared = this.prepare(input);
    if (!prepared.ok) return prepared;
    const next = prepared.value.meta;
    const sameFile =
      next.name === meta.name &&
      next.mime === meta.mime &&
      next.kind === meta.kind &&
      next.size === meta.size &&
      (typeof meta.sha256 !== 'string' || meta.sha256.length === 0 || meta.sha256 === prepared.value.sha256);
    if (!sameFile) return { ok: false, errorCode: 'ATT_HASH_MISMATCH' };
    const restored: LocalAttachmentPayload = {
      ...meta,
      // Always store the freshly computed digest (older persisted metadata may lack it).
      sha256: prepared.value.sha256,
      base64: prepared.value.base64,
    };
    this.items.set(meta.id, restored);
    return { ok: true, meta: { ...meta, sha256: prepared.value.sha256 } };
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
