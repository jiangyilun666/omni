/**
 * Renderer-side model trust primitives.
 *
 * The desktop main process does the real file hashing/signature check (it can read the
 * file); these WebCrypto helpers exist so the same algorithm is available in the
 * renderer/tests and so a signature can be checked against bytes that are already in
 * memory (e.g. a manifest). Algorithm: ECDSA P-256 / SHA-256 over the UTF-8 string
 * `omni-model-v1:<sha256 hex>`, IEEE-P1363 signatures, base64-encoded.
 */
import publicKeyJwk from './model-public-key.json';

export const MODEL_SIGNATURE_PREFIX = 'omni-model-v1:';

export type ModelFileState = 'signature_verified' | 'signature_failed' | 'unverified';

export interface ModelVerificationResult {
  ok: boolean;
  canceled?: boolean;
  code?: string;
  path?: string;
  name?: string;
  sizeBytes?: number;
  sha256?: string;
  state?: ModelFileState;
  signatureFile?: boolean;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return '';
  const digest = await subtle.digest('SHA-256', bytes as unknown as BufferSource);
  return bytesToHex(new Uint8Array(digest));
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function verifyModelSignature(digestHex: string, signatureBase64: string): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return false;
  try {
    const key = await subtle.importKey(
      'jwk',
      publicKeyJwk as JsonWebKey,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const signature = base64ToBytes(signatureBase64);
    const payload = new TextEncoder().encode(`${MODEL_SIGNATURE_PREFIX}${digestHex}`);
    return await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature as unknown as BufferSource, payload as unknown as BufferSource);
  } catch {
    return false;
  }
}

/** Map a verification state from the main process onto the stored Model status. */
export function modelStatusFromVerification(state: ModelFileState | undefined): 'signature_verified' | 'signature_failed' | 'unverified' {
  if (state === 'signature_verified') return 'signature_verified';
  if (state === 'signature_failed') return 'signature_failed';
  return 'unverified';
}
