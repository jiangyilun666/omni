/**
 * Real model download (Electron main helper): streams to a .part file, computes the
 * SHA-256 while streaming, verifies an optional user-supplied hash, never overwrites an
 * existing file, and refuses non-https (except loopback http in tests) or credentialed URLs.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { OmniStore } from '../src/core/store/store';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';

const download = require('../electron/model-download.cjs') as {
  downloadModel: (options: Record<string, unknown>) => Promise<Record<string, unknown>>;
  validateModelUrl: (raw: unknown, options?: Record<string, unknown>) => { ok: boolean; code?: string };
};

const BYTES = Buffer.from('omni model download test payload '.repeat(200));

function makeServer(): Promise<{ url: string; close: () => Promise<void>; hits: string[] }> {
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    hits.push(req.url ?? '');
    if (req.url === '/model.gguf') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': BYTES.length });
      res.end(BYTES);
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/model.gguf' });
      res.end();
      return;
    }
    if (req.url === '/missing') {
      res.writeHead(404);
      res.end('nope');
      return;
    }
    res.writeHead(500);
    res.end('err');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>((done) => server.close(() => done())), hits });
    });
  });
}

describe('validateModelUrl', () => {
  it('accepts https only and classifies bad URLs', () => {
    expect(download.validateModelUrl('https://example.com/m.gguf')).toMatchObject({ ok: true });
    expect(download.validateModelUrl('http://example.com/m.gguf')).toMatchObject({ ok: false, code: 'MODEL_URL_INSECURE' });
    expect(download.validateModelUrl('http://127.0.0.1:9/m.gguf')).toMatchObject({ ok: false, code: 'MODEL_URL_INSECURE' });
    expect(download.validateModelUrl('http://127.0.0.1:9/m.gguf', { allowLoopback: true })).toMatchObject({ ok: true });
    expect(download.validateModelUrl('ftp://example.com/m.gguf')).toMatchObject({ ok: false, code: 'MODEL_URL_INVALID' });
    expect(download.validateModelUrl('https://user:pw@example.com/m.gguf')).toMatchObject({ ok: false, code: 'MODEL_URL_INVALID' });
    expect(download.validateModelUrl('not a url')).toMatchObject({ ok: false, code: 'MODEL_URL_INVALID' });
    expect(download.validateModelUrl(null)).toMatchObject({ ok: false, code: 'MODEL_URL_INVALID' });
  });
});

describe('downloadModel', () => {
  it('downloads to the target, reports the SHA-256 and leaves no .part file', async () => {
    const server = await makeServer();
    const dir = mkdtempSync(join(tmpdir(), 'omni-model-'));
    try {
      const result = await download.downloadModel({ url: `${server.url}/model.gguf`, destDir: dir, fileName: 'demo.gguf', allowLoopback: true });
      expect(result).toMatchObject({ ok: true, fileName: 'demo.gguf', sizeBytes: BYTES.length, hashVerified: false });
      expect(result.sha256).toBe(createHash('sha256').update(BYTES).digest('hex'));
      expect(readFileSync(join(dir, 'demo.gguf')).equals(BYTES)).toBe(true);
      expect(readdirSync(dir)).toEqual(['demo.gguf']);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('verifies the expected SHA-256 and marks it hashVerified', async () => {
    const server = await makeServer();
    const dir = mkdtempSync(join(tmpdir(), 'omni-model-'));
    const sha = createHash('sha256').update(BYTES).digest('hex');
    try {
      const result = await download.downloadModel({ url: `${server.url}/model.gguf`, destDir: dir, expectedSha256: `sha256:${sha}`, allowLoopback: true });
      expect(result).toMatchObject({ ok: true, hashVerified: true, fileName: 'model.gguf' });
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('discards the file on a hash mismatch', async () => {
    const server = await makeServer();
    const dir = mkdtempSync(join(tmpdir(), 'omni-model-'));
    try {
      const result = await download.downloadModel({ url: `${server.url}/model.gguf`, destDir: dir, expectedSha256: '0'.repeat(64), allowLoopback: true });
      expect(result).toMatchObject({ ok: false, code: 'MODEL_HASH_MISMATCH' });
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never overwrites an existing file and follows redirects', async () => {
    const server = await makeServer();
    const dir = mkdtempSync(join(tmpdir(), 'omni-model-'));
    try {
      writeFileSync(join(dir, 'keep.gguf'), 'original');
      const exists = await download.downloadModel({ url: `${server.url}/model.gguf`, destDir: dir, fileName: 'keep.gguf', allowLoopback: true });
      expect(exists).toMatchObject({ ok: false, code: 'MODEL_EXISTS' });
      expect(readFileSync(join(dir, 'keep.gguf'), 'utf8')).toBe('original');
      const redirected = await download.downloadModel({ url: `${server.url}/redirect`, destDir: dir, fileName: 'redirected.gguf', allowLoopback: true });
      expect(redirected).toMatchObject({ ok: true, fileName: 'redirected.gguf' });
      expect(readFileSync(join(dir, 'redirected.gguf')).equals(BYTES)).toBe(true);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('maps HTTP errors, a bad hash, a missing destination and a traversal file name safely', async () => {
    const server = await makeServer();
    const dir = mkdtempSync(join(tmpdir(), 'omni-model-'));
    try {
      expect(await download.downloadModel({ url: `${server.url}/missing`, destDir: dir, allowLoopback: true })).toMatchObject({ ok: false, code: 'MODEL_HTTP_404' });
      expect(await download.downloadModel({ url: `${server.url}/model.gguf`, destDir: dir, expectedSha256: 'abc', allowLoopback: true })).toMatchObject({ ok: false, code: 'MODEL_HASH_INVALID' });
      expect(await download.downloadModel({ url: `${server.url}/model.gguf`, destDir: '', allowLoopback: true })).toMatchObject({ ok: false, code: 'MODEL_DEST_INVALID' });
      const traversed = await download.downloadModel({ url: `${server.url}/model.gguf`, destDir: dir, fileName: '../../evil.gguf', allowLoopback: true });
      expect(traversed).toMatchObject({ ok: true, fileName: 'evil.gguf' });
      expect(existsSync(join(dir, 'evil.gguf'))).toBe(true);
      expect(server.hits.includes('/missing')).toBe(true);
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('applyModelDownload in the store', () => {
  it('updates the model entry, resets loaded, records the audit and marks hash_verified only when matched', () => {
    const store = new OmniStore({ persist: false, now: Date.now() });
    const model = store.state.models.find((entry) => entry.tier === 'large');
    expect(model).toBeTruthy();
    store.applyModelDownload(model!.id, { path: 'C:/Users/me/Omni/models/llama.gguf', sha256: 'a'.repeat(64), sizeText: '4.2 GB', hashVerified: true });
    const updated = store.state.models.find((entry) => entry.id === model!.id);
    expect(updated).toMatchObject({ location: 'C:/Users/me/Omni/models/llama.gguf', hash: `sha256:${'a'.repeat(64)}`, verified: 'hash_verified', loaded: false, size: '4.2 GB' });
    const event = store.state.audit.find((entry) => entry.action === 'model.download');
    expect(event).toMatchObject({ resource: model!.id, result: 'success' });
    expect(event?.paramsMasked).toMatchObject({ hashVerified: true });
    store.applyModelDownload(model!.id, { path: 'C:/Users/me/Omni/models/llama.gguf', sha256: 'b'.repeat(64) });
    expect(store.state.models.find((entry) => entry.id === model!.id)?.verified).toBe('unverified');
  });
});
