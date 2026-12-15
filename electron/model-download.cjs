/**
 * Real model file download (Electron main process).
 *
 * The renderer supplies an https URL the user chose (for example a GGUF link from the
 * model provider), an optional SHA-256 and a file name. We stream to
 * `<modelsDir>/<file>.part`, compute the SHA-256 while streaming, verify it when the
 * user gave one, then rename into place. No URL is fetched without an explicit user
 * action, tokens never appear in logs/errors, and an existing file is never overwritten.
 *
 * Kept dependency-free (node:http/https/fs/crypto only) so it can be unit-tested
 * against a local HTTP server.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');

const MAX_BYTES = 100 * 1024 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const IDLE_TIMEOUT_MS = 60_000;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Validate a user-supplied download URL. Only https (plus loopback http for tests). */
function validateModelUrl(raw, options = {}) {
  const allowLoopback = Boolean(options && options.allowLoopback);
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) {
    return { ok: false, code: 'MODEL_URL_INVALID' };
  }
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { ok: false, code: 'MODEL_URL_INVALID' };
  }
  if (parsed.username || parsed.password) return { ok: false, code: 'MODEL_URL_INVALID' };
  if (parsed.protocol === 'https:') {
    return { ok: true, url: parsed };
  }
  if (parsed.protocol !== 'http:') return { ok: false, code: 'MODEL_URL_INVALID' };
  if (allowLoopback && LOOPBACK_HOSTS.has(parsed.hostname)) {
    return { ok: true, url: parsed };
  }
  return { ok: false, code: 'MODEL_URL_INSECURE' };
}

function safeFileName(rawName, url, fallback = 'model.gguf') {
  const fromUrl = (() => {
    try {
      const base = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      return base;
    } catch {
      return '';
    }
  })();
  const candidate = String(typeof rawName === 'string' && rawName.trim() ? rawName.trim() : fromUrl || fallback);
  const base = path.basename(candidate).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim();
  if (!base || base === '.' || base === '..') return fallback;
  return base.slice(0, 160);
}

function normaliseSha(value) {
  if (typeof value !== 'string') return null;
  const hex = value.trim().replace(/^sha256:/i, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

/**
 * Download one file. Resolves `{ ok: true, path, fileName, sha256, sizeBytes, hashVerified }`
 * or `{ ok: false, code, ... }`. Never throws for expected failures.
 */
async function downloadModel(options = {}) {
  const { url, destDir, fileName, expectedSha256 } = options;
  const urlCheck = validateModelUrl(url, { allowLoopback: options.allowLoopback });
  if (!urlCheck.ok) return { ok: false, code: urlCheck.code };
  if (typeof destDir !== 'string' || !destDir.trim()) return { ok: false, code: 'MODEL_DEST_INVALID' };
  let expected = null;
  if (expectedSha256 !== undefined && expectedSha256 !== null && String(expectedSha256).trim() !== '') {
    expected = normaliseSha(expectedSha256);
    if (!expected) return { ok: false, code: 'MODEL_HASH_INVALID' };
  }
  const name = safeFileName(fileName, urlCheck.url.href);
  const dir = path.resolve(destDir);
  fs.mkdirSync(dir, { recursive: true });
  const finalPath = path.join(dir, name);
  if (fs.existsSync(finalPath)) return { ok: false, code: 'MODEL_EXISTS', fileName: name };
  const partPath = `${finalPath}.part`;
  try {
    if (fs.existsSync(partPath)) fs.rmSync(partPath, { force: true });
  } catch {
    /* best-effort cleanup */
  }

  return await new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        if (!result.ok && fs.existsSync(partPath)) fs.rmSync(partPath, { force: true });
      } catch {
        /* best-effort cleanup */
      }
      resolve(result);
    };

    const request = (currentUrl, redirectsLeft) => {
      const parsed = new URL(currentUrl);
      const client = parsed.protocol === 'https:' ? https : http;
      const req = client.get(
        parsed,
        {
          headers: {
            'user-agent': 'Omni/1.0 model-downloader',
            accept: 'application/octet-stream, */*',
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              finish({ ok: false, code: 'MODEL_TOO_MANY_REDIRECTS' });
              return;
            }
            let next;
            try {
              next = new URL(res.headers.location, currentUrl).href;
            } catch {
              finish({ ok: false, code: 'MODEL_URL_INVALID' });
              return;
            }
            const nextCheck = validateModelUrl(next, { allowLoopback: options.allowLoopback });
            if (!nextCheck.ok) {
              finish({ ok: false, code: nextCheck.code });
              return;
            }
            request(next, redirectsLeft - 1);
            return;
          }
          if (status !== 200) {
            res.resume();
            finish({ ok: false, code: `MODEL_HTTP_${status}` });
            return;
          }
          const declared = Number(res.headers['content-length'] || 0);
          if (Number.isFinite(declared) && declared > MAX_BYTES) {
            res.destroy();
            finish({ ok: false, code: 'MODEL_TOO_LARGE' });
            return;
          }
          const hash = crypto.createHash('sha256');
          const out = fs.createWriteStream(partPath);
          let sizeBytes = 0;
          let failed = false;
          const abort = (code) => {
            if (failed) return;
            failed = true;
            res.destroy();
            out.destroy();
            finish({ ok: false, code });
          };
          res.on('data', (chunk) => {
            sizeBytes += chunk.length;
            if (sizeBytes > MAX_BYTES) {
              abort('MODEL_TOO_LARGE');
              return;
            }
            hash.update(chunk);
          });
          res.on('error', () => abort('MODEL_DOWNLOAD_FAILED'));
          out.on('error', () => abort('MODEL_WRITE_FAILED'));
          res.pipe(out);
          out.on('finish', () => {
            if (failed) return;
            const sha256 = hash.digest('hex');
            if (expected && expected !== sha256) {
              finish({ ok: false, code: 'MODEL_HASH_MISMATCH', sha256, sizeBytes });
              return;
            }
            try {
              fs.renameSync(partPath, finalPath);
            } catch {
              finish({ ok: false, code: 'MODEL_WRITE_FAILED' });
              return;
            }
            finish({
              ok: true,
              path: finalPath,
              fileName: name,
              sha256,
              sizeBytes,
              hashVerified: Boolean(expected),
              host: parsed.hostname,
            });
          });
        },
      );
      req.setTimeout(IDLE_TIMEOUT_MS, () => {
        req.destroy();
        finish({ ok: false, code: 'MODEL_DOWNLOAD_TIMEOUT' });
      });
      req.on('error', () => finish({ ok: false, code: 'MODEL_DOWNLOAD_FAILED' }));
    };
    try {
      request(urlCheck.url.href, MAX_REDIRECTS);
    } catch {
      finish({ ok: false, code: 'MODEL_DOWNLOAD_FAILED' });
    }
  });
}

module.exports = { downloadModel, validateModelUrl, safeFileName };
