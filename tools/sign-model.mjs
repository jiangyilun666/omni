#!/usr/bin/env node
/**
 * Sign a local model file for Omni's import/verify flow.
 *
 *   node tools/sign-model.mjs sign   <file.gguf>          -> writes <file.gguf>.sig
 *   node tools/sign-model.mjs verify <file.gguf>          -> verifies the signature before importing
 *
 * The signature is ECDSA P-256 / SHA-256 over the UTF-8 string
 * `omni-model-v1:<sha256 hex of the file>` in IEEE-P1363 (raw r||s) form, matching
 * what WebCrypto and the Electron main-process verifier expect. The dev signing key
 * lives at tools/model-signing-key.pem; replace it with the release key before
 * shipping signed models.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const PRIVATE_KEY = join(here, 'model-signing-key.pem');
const PUBLIC_KEY = join(here, '..', 'electron', 'model-public-key.pem');
const PREFIX = 'omni-model-v1:';

function sha256OfFile(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

const [command, file] = process.argv.slice(2);
if (!command || !file) {
  console.error('usage: node tools/sign-model.mjs <sign|verify> <file>');
  process.exit(2);
}
if (!existsSync(file)) {
  console.error(`not found: ${file}`);
  process.exit(2);
}
const digest = await sha256OfFile(file);
const payload = `${PREFIX}${digest}`;
const sigPath = `${file}.sig`;

if (command === 'sign') {
  const key = createPrivateKey(readFileSync(PRIVATE_KEY, 'utf8'));
  const signature = sign('sha256', Buffer.from(payload, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }).toString('base64');
  const envelope = { algorithm: 'ECDSA-P256-SHA256', payload, signature, file: basename(file), sizeBytes: statSync(file).size };
  writeFileSync(sigPath, JSON.stringify(envelope, null, 2) + '\n');
  console.log(`signed ${basename(file)} (${statSync(file).size} bytes)`);
  console.log(`sha256:${digest}`);
  console.log(`signature: ${sigPath}`);
  process.exit(0);
}

if (command === 'verify') {
  if (!existsSync(sigPath)) {
    console.error(`no signature file: ${sigPath}`);
    process.exit(1);
  }
  const envelope = JSON.parse(readFileSync(sigPath, 'utf8'));
  const key = createPublicKey(readFileSync(PUBLIC_KEY, 'utf8'));
  const ok =
    envelope.payload === payload &&
    verify('sha256', Buffer.from(payload, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(envelope.signature ?? '', 'base64'));
  console.log(ok ? `signature verified: ${basename(file)}` : 'signature INVALID');
  process.exit(ok ? 0 : 1);
}

console.error('unknown command');
process.exit(2);
