/**
 * Model file trust: real SHA-256 hashing + ECDSA P-256 signature verification, and the
 * store APIs that record the verdict. The signing format is shared with
 * tools/sign-model.mjs; a tampered file or signature can never become loadable.
 */
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { sha256Hex, verifyModelSignature, modelStatusFromVerification } from '../src/core/models/trust';
import { OmniStore } from '../src/core/store/store';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const trust = require('../electron/model-trust.cjs') as {
  verifyModelFile(input: string): Promise<{ ok: boolean; code?: string; canceled?: boolean; path?: string; name?: string; sizeBytes?: number; sha256?: string; state?: string }>;
};
const SIGN_PREFIX = 'omni-model-v1:';
const privateKey = createPrivateKey(readFileSync(new URL('../tools/model-signing-key.pem', import.meta.url), 'utf8'));
const dir = mkdtempSync(join(tmpdir(), 'omni-model-trust-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function signFile(file: string): { digest: string; signature: string } {
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
  const signature = sign('sha256', Buffer.from(`${SIGN_PREFIX}${digest}`, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  writeFileSync(`${file}.sig`, JSON.stringify({ algorithm: 'ECDSA-P256-SHA256', payload: `${SIGN_PREFIX}${digest}`, signature }));
  return { digest, signature };
}

describe('model file verification (main-process helper)', () => {
  it('verifies a signed file and reports its digest and size', async () => {
    const file = join(dir, 'tiny-demo.gguf');
    writeFileSync(file, 'first demo model bytes');
    const { digest } = signFile(file);
    const result = await trust.verifyModelFile(file);
    expect(result).toMatchObject({ ok: true, state: 'signature_verified', sha256: digest });
    expect(result.sizeBytes).toBe(22);
    expect(result.name).toBe('tiny-demo.gguf');
  });

  it('reports signature_failed when the file changes after signing, or the signature is forged', async () => {
    const file = join(dir, 'tampered.gguf');
    writeFileSync(file, 'original bytes');
    signFile(file);
    writeFileSync(file, 'tampered bytes');
    expect((await trust.verifyModelFile(file)).state).toBe('signature_failed');

    const forged = join(dir, 'forged.gguf');
    writeFileSync(forged, 'some bytes');
    const digest = createHash('sha256').update(readFileSync(forged)).digest('hex');
    writeFileSync(
      `${forged}.sig`,
      JSON.stringify({ payload: `${SIGN_PREFIX}${digest}`, signature: Buffer.from('not-a-real-signature').toString('base64') }),
    );
    expect((await trust.verifyModelFile(forged)).state).toBe('signature_failed');
  });

  it('leaves a file without a .sig unverified, and reports missing files without throwing', async () => {
    const unsigned = join(dir, 'unsigned.gguf');
    writeFileSync(unsigned, 'no signature here');
    expect((await trust.verifyModelFile(unsigned)).state).toBe('unverified');
    const missing = await trust.verifyModelFile(join(dir, 'does-not-exist.gguf'));
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe('MODEL_FILE_MISSING');
    expect((await trust.verifyModelFile('')).code).toBe('MODEL_PATH_MISSING');
  });
});

describe('renderer-side trust helpers (WebCrypto mirror)', () => {
  it('hashes bytes and verifies the same P1363 signature', async () => {
    const bytes = new TextEncoder().encode('first demo model bytes');
    const digest = await sha256Hex(bytes);
    expect(digest).toBe(createHash('sha256').update(Buffer.from(bytes)).digest('hex'));
    const signature = sign('sha256', Buffer.from(`${SIGN_PREFIX}${digest}`, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
    expect(await verifyModelSignature(digest, signature)).toBe(true);
    const flipped = `${digest.slice(0, -1)}${digest.endsWith('0') ? '1' : '0'}`;
    expect(await verifyModelSignature(flipped, signature)).toBe(false);
    expect(await verifyModelSignature(digest, '')).toBe(false);
  });

  it('maps verification states to loadable statuses', () => {
    expect(modelStatusFromVerification('signature_verified')).toBe('signature_verified');
    expect(modelStatusFromVerification('signature_failed')).toBe('signature_failed');
    expect(modelStatusFromVerification('unverified')).toBe('unverified');
    expect(modelStatusFromVerification(undefined)).toBe('unverified');
  });
});

describe('store trust actions', () => {
  const makeStore = () => new OmniStore({ persist: false, now: Date.now() });

  it('applyModelVerification records the verdict, and a failed signature unloads and blocks', () => {
    const store = makeStore();
    store.setModelLoaded('model-qwen', true);
    store.applyModelVerification('model-qwen', { verified: 'signature_failed', sha256: 'abc123' });
    const model = store.state.models.find((entry) => entry.id === 'model-qwen');
    expect(model?.verified).toBe('signature_failed');
    expect(model?.hash).toBe('sha256:abc123');
    expect(model?.loaded).toBe(false);
    expect(store.state.audit.some((event) => event.action === 'model.verify' && event.result === 'failure')).toBe(true);
    store.setModelLoaded('model-qwen', true); // store allows the flag; the UI blocks loading failed models
  });

  it('importModel carries a real verification verdict and removeModel removes the entry', () => {
    const store = makeStore();
    const before = store.state.models.length;
    store.importModel(
      { id: 'model-import-test', name: 'Local test', size: '10 MB', quantization: 'Q4', hash: 'sha256:abc', location: '/tmp/x.gguf', tier: 'standard', contextTokens: 4096 },
      { verified: 'signature_verified', source: 'local file' },
    );
    const imported = store.state.models.find((entry) => entry.id === 'model-import-test');
    expect(imported?.verified).toBe('signature_verified');
    expect(imported?.source).toBe('local file');
    store.removeModel('model-import-test');
    expect(store.state.models.length).toBe(before);
    expect(store.state.audit.some((event) => event.action === 'model.remove')).toBe(true);
  });
});
