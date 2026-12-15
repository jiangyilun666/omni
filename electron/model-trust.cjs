/**
 * Local model file trust: SHA-256 hashing and detached-signature verification.
 *
 * The signing format is shared with tools/sign-model.mjs and the renderer's WebCrypto
 * helper: ECDSA P-256 / SHA-256 over the UTF-8 string `omni-model-v1:<sha256 hex>`
 * in IEEE-P1363 form. A file whose `.sig` does not verify is `signature_failed`
 * (never loadable); a file without a `.sig` is `unverified` (the user may still
 * choose to load it after an explicit confirmation).
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const PREFIX = 'omni-model-v1:';
let cachedKey = null;

function publicKey() {
  if (cachedKey) return cachedKey;
  cachedKey = crypto.createPublicKey(fs.readFileSync(path.join(__dirname, 'model-public-key.pem'), 'utf8'));
  return cachedKey;
}

/** Expand `~/` against the real home directory; null for anything that is not a string. */
function expandHome(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return path.join(os.homedir(), trimmed.slice(2));
  return trimmed;
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function verifySignature(digestHex, signatureBase64) {
  try {
    const signature = Buffer.from(String(signatureBase64 ?? ''), 'base64');
    if (signature.length === 0) return false;
    const payload = Buffer.from(`${PREFIX}${digestHex}`, 'utf8');
    return crypto.verify('sha256', payload, { key: publicKey(), dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    return false;
  }
}

/**
 * Verify a model file on disk. Never throws for user/file errors: returns a
 * structured result the renderer can act on. Only reads/hashes the file — the
 * contents never leave the main process.
 */
async function verifyModelFile(inputPath) {
  const resolved = expandHome(inputPath);
  if (!resolved) return { ok: false, canceled: false, code: 'MODEL_PATH_MISSING' };
  let stat;
  try {
    stat = await fs.promises.stat(resolved);
  } catch {
    return { ok: false, canceled: false, code: 'MODEL_FILE_MISSING', path: resolved };
  }
  if (!stat.isFile()) return { ok: false, canceled: false, code: 'MODEL_FILE_MISSING', path: resolved };
  let sha256;
  try {
    sha256 = await hashFile(resolved);
  } catch {
    return { ok: false, canceled: false, code: 'MODEL_FILE_UNREADABLE', path: resolved };
  }
  let state = 'unverified';
  let signatureFile = false;
  try {
    await fs.promises.access(`${resolved}.sig`);
    signatureFile = true;
  } catch {
    signatureFile = false;
  }
  if (signatureFile) {
    try {
      const envelope = JSON.parse(await fs.promises.readFile(`${resolved}.sig`, 'utf8'));
      const payloadMatches = envelope && envelope.payload === `${PREFIX}${sha256}`;
      state = payloadMatches && verifySignature(sha256, envelope.signature) ? 'signature_verified' : 'signature_failed';
    } catch {
      state = 'signature_failed';
    }
  }
  return {
    ok: true,
    canceled: false,
    path: resolved,
    name: path.basename(resolved),
    sizeBytes: stat.size,
    sha256,
    state,
    signatureFile,
  };
}

module.exports = { SIGNATURE_PREFIX: PREFIX, expandHome, hashFile, verifySignature, verifyModelFile };
