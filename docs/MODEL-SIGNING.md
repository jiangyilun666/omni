# Signing local model files

Omni verifies local model files before they can be trusted or loaded. The flow is
implemented end to end and runs entirely on the machine — no server is involved.

## What is signed

For a file `model.gguf` the signer writes `model.gguf.sig`:

```json
{
  "algorithm": "ECDSA-P256-SHA256",
  "payload": "omni-model-v1:<sha256 hex of the file>",
  "signature": "<base64 IEEE-P1363 r||s signature>",
  "file": "model.gguf",
  "sizeBytes": 123456
}
```

The signature is ECDSA P-256 / SHA-256 over the UTF-8 string `omni-model-v1:<sha256>`.
The desktop verifier (`electron/model-trust.cjs`) and the renderer mirror
(`src/core/models/trust.ts`, WebCrypto) both implement this exact format.

## Sign / verify a file

```bash
node tools/sign-model.mjs sign   path/to/model.gguf   # writes path/to/model.gguf.sig
node tools/sign-model.mjs verify path/to/model.gguf
```

Then in **设置 → 模型**: click **验证文件** on that model entry, or use **导入模型 →
选择本地文件…** so Omni records the real SHA-256, size and verification state.

## What the statuses mean

| Status | Meaning | Loadable? |
| --- | --- | --- |
| 签名已验证 (`signature_verified`) | `.sig` verified against the bundled public key | yes |
| 哈希已验证 (`hash_verified`) | hash recorded from a trusted source (e.g. official manifest) | yes |
| 未验证 (`unverified`) | file readable but no valid signature | only after the explicit "加载未验证的模型？" confirmation |
| 签名失败 (`signature_failed`) | file changed after signing, or the signature is forged | never; the entry can be removed |

Hashing happens in the Electron main process (`omni:model-verify`); only the digest,
size, path and verdict reach the renderer. Model file contents never leave the machine.

## Keys

- Public key (shipped with the app): `electron/model-public-key.pem`; its JWK form is
  `src/core/models/model-public-key.json` for the WebCrypto mirror.
- Signing key: `tools/model-signing-key.pem`. **This is a development key committed for
  the seed/tests — replace it with your release key before signing models for users**
  and keep the release private key offline. If you rotate the key, regenerate
  `model-public-key.pem` / `model-public-key.json` and re-sign existing `.sig` files.

## Remote download

Settings → Models can download a model file from an `https` URL (optional SHA-256)
into `~/Omni/models` through the Electron main process: the body is streamed to a
`.part` file while hashing, with a size cap, idle timeout, revalidated redirects
(max 5), no overwrite of an existing file, and a hash mismatch discards the partial
file. Model contents never reach the renderer; failures map to `MODEL_*` error codes
with localised copy. Large/standard models are downloaded by you; the cloud-model
entry in the UI is deliberately paused in this preview.
