# Open-source alternatives for the open gaps

Prepared 2026-12-13 for the open-source release of Omni (Apache-2.0, Electron 33.4.11).
Scope: **one document, no code changes.** The brief is the "not started" rows of
[ROADMAP-STATUS.md](ROADMAP-STATUS.md) plus the product owner's instruction: if a gap
looks hard, look for a stable open-source alternative before building it.

**Verification method.** Repository metadata (stars, licence, last release) was read
from the GitHub REST/GraphQL API on 2026-12-13; release dates and prebuilt assets from
the release pages; package size/engines from the npm registry; platform requirements
from the vendors' own documentation. Stars are shown rounded and are only an
order-of-magnitude signal. Everything I could not confirm is marked **unverified** and
listed again in the [Unverified register](#unverified-register) — no claim below is
based on a live call to a paid service, a real signing certificate or a real installer
run on this machine.

**Constraints used to decide.**

- Offline-first by default; the shipped build makes zero requests
  ([README "zero network requests"](../README.md), [offline.test.ts](../tests/offline.test.ts)).
- No telemetry, ever ([README](../README.md)); secrets never leave the machine
  ([vault.ts](../src/core/security/vault.ts)).
- No cloud account required to use the product.
- Must build on Windows, macOS and Linux ([electron-builder.yml](../electron-builder.yml)).
- Prefer pure JS/WASM over native when the only gain is performance; say plainly when
  native is unavoidable.
- Runtime is Electron 33.4.11, whose renderer/main Node is 20.18.x: the Electron 33
  release notes list Node **20.18.0** ([Electron 33.0.0 release notes](https://www.electronjs.org/blog/electron-33-0)),
  and the real-binary checklist in this repo pins 33.4.11
  ([ELECTRON-VERIFICATION.md](ELECTRON-VERIFICATION.md)). Any package whose `engines`
  requires Node 22+ is therefore a *build-tool* option, not a *runtime* option, unless
  it is isolated in CI.

---

## Summary: primary pick per gap

| # | Gap | Primary pick | Fallback | Verdict |
|---|---|---|---|---|
| 1 | Audit persistence | **Append-only JSONL + `fsync` in the Electron main process** | `node-sqlite3-wasm` (pure WASM SQLite) | **ADOPT NOW** (sink); SQLite **ADOPT LATER** |
| 2 | OS notifications | **Electron built-in `Notification` — no dependency needed** | Renderer HTML5 `Notification` | **ADOPT NOW** |
| 3 | Accessibility testing | **`@axe-core/playwright` + existing `playwright-core`** | `axe-core` injected with `addScriptTag` | **ADOPT NOW** (dev dependency) |
| 4 | Model download + hash/signature verification | **Node `crypto` SHA-256 + Ed25519 detached signature over a manifest; sign releases with `minisign`** | Hash-only + explicit unverified import; `ssh-keygen -Y verify` if SSH keys are already the release keys | **ADOPT NOW** (hash) / **ADOPT LATER** (signature) — the verifier is **build it ourselves** |
| 5 | Truly local model provider | **`node-llama-cpp` (in-process, prebuilt)** | Keep the existing external Ollama / OpenAI-compatible provider | **ADOPT LATER** (bundling + model distribution) |
| 6 | Second `ConnectorAdapter` (Notion) | **Thin REST adapter on the injected `HttpTransport`** | Official `@notionhq/client` with an injected `fetch` shim | **ADOPT NOW** (thin adapter); SDK **REJECT** for this slice |
| 7 | Auto-update + code signing | **`electron-updater` + static HTTPS feed** | Electron built-in `autoUpdater` (macOS/Windows only) or Velopack if leaving electron-builder | **ADOPT LATER** (blocked on certificates + feed + CI) |
| 8 | Secret scanning / supply chain | **Keep the existing `gitleaks` job; add OSV-Scanner offline + `pnpm audit --prod`** | Betterleaks (active Gitleaks successor) | **ADOPT NOW** (no new secret tool) |
| 9 | macOS clipboard / screen-capture permission flows | **Electron `systemPreferences` + `desktopCapturer` built-ins** | `node-mac-permissions` for Settings deep-links / extra permission types | **ADOPT NOW** (built-ins); **LATER** native helper |
| 10 | BOM/encoding drift detectors | **Keep our own normalizer + architecture test** | `iconv-lite` + `chardet` only for imported legacy text | **REJECT** new dependencies now; **LATER** for imports |

**Where the honest answer is "build it ourselves" (5 items).** The audit sink (1), the
signature verifier and manifest format (4), the thin Notion adapter (6), the small
permission glue and Settings deep-link (9), and the BOM/encoding gate (10) are all
small, protocol-shaped pieces that no dependency removes. For 4 this is the whole
point: the maintained pure-JS minisign verifiers either require Node 24
(`@kaito-tokyo/minisign-verify`) or are still a release candidate
(`@threema/wasm-minisign-verify`); see §4.

---

## 1. Audit persistence — hash chain is in `localStorage`

**Recommendation: an append-only JSONL file written by one main-process writer with
`fs.writeSync` + `fs.fsyncSync` per event; SQLite is not required for an append-only
log. Fallback: `node-sqlite3-wasm` if the whole workspace becomes relational.**

The audit log is an append-only chain, not a query workload: it is written once via
`store.record()`, verified with `verifyAuditChain()` on load, and exported for
observability ([audit.ts](../src/core/security/audit.ts)). Today it rides inside the
single `localStorage` blob that `store.flush()` rewrites after a 350 ms debounce
([store.ts `flush()`](../src/core/store/store.ts), [store.ts `load()`](../src/core/store/store.ts)). A crash can lose the last
debounced write, and a rewrite is not an append. The seam is already isolated — the
roadmap itself names `load()`/`flush()` as the swap point
([ROADMAP-STATUS.md](ROADMAP-STATUS.md)).

| Candidate | Licence / stars | Latest release | Prebuilt? | Electron native rebuild? | Verdict |
|---|---|---|---|---|---|
| **JSONL + `fsync`** (Node `fs`) | Node built-in | Node 20.18 has `fs.fsyncSync` ([Node 20 fs docs](https://nodejs.org/docs/latest-v20.x/api/fs.html)) | n/a | **No** | **ADOPT NOW** |
| [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | MIT / ~7.5k | v13.2.0, 2026-11-14 ([release](https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.2.0)) | Yes, prebuilt binaries for major platforms ([README](https://github.com/WiseLibs/better-sqlite3#installation)) | **Yes — `electron-rebuild`** ([troubleshooting](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/troubleshooting.md)) | **REJECT for this gap** (v13 also requires Node >=22; see below) |
| [node-sqlite3-wasm](https://github.com/tndrle/node-sqlite3-wasm) | MIT / ~0.1k | v0.8.62, 2026-12-11 ([release](https://github.com/tndrle/node-sqlite3-wasm/releases/tag/v0.8.62)) | Pure WASM, 1.3 MB unpacked ([npm](https://www.npmjs.com/package/node-sqlite3-wasm)) | **No** — README: "without recompiling on every target platform… especially useful for Electron" | **Fallback** (if SQL is needed) |
| [sql.js](https://github.com/sql-js/sql.js) | MIT / ~13.7k | v1.17.0, 2026-11-19 ([release](https://github.com/sql-js/sql.js/releases/tag/v1.17.0)) | WASM, 30.9 MB unpacked ([npm](https://www.npmjs.com/package/sql.js)) | No | **REJECT** — README: "doesn't persist the changes"; export/import the whole DB |
| `node:sqlite` | Node built-in | Added **v22.5.0** ([Node 22 docs](https://nodejs.org/docs/latest-v22.x/api/sqlite.html)) | n/a | n/a | **REJECT** — unavailable on Node 20.18 (Electron 33) |

**Deciding factor.** The deciding factor is not speed; it is **per-event durability
without a build matrix**. Writing one complete line to an `O_APPEND` descriptor and
calling `fsyncSync` before acknowledging the audit event is designed to survive a crash
once the call returns, on every platform, with no native rebuild and no new dependency.
A SQLite database would additionally give queries the product does not have today (no
audit SQL in the UI; the UI reads the in-memory array) at the cost of a native addon or
a whole-file WASM engine.

**Why not `better-sqlite3` (the roadmap's wording).** It is a good library, but on this
runtime it is the wrong tool:

- better-sqlite3 **v13 requires Node >=22** ([npm v13.2.0 engines](https://www.npmjs.com/package/better-sqlite3/v/13.2.0)),
  so Electron 33's Node 20.18 would have to pin the **v12 line** — latest
  **v12.11.1, 2026-06-15, engines `20.x || 22.x …`** ([npm v12.11.1](https://www.npmjs.com/package/better-sqlite3/v/12.11.1)),
  i.e. a previous major that will not carry the v13 fixes.
- Its own docs say Electron users must run `electron-rebuild`, and native modules must
  now be built with **C++20** in Electron 33 ([Electron 33 notes](https://www.electronjs.org/blog/electron-33-0)).
  That is a Windows/macOS/Linux x64/arm64 rebuild matrix for a log the app appends to
  once per action.
- 27 MB unpacked for v13 ([npm](https://www.npmjs.com/package/better-sqlite3)) and
  `**/*.node` must stay unpacked from asar (already configured in
  [electron-builder.yml](../electron-builder.yml)).

**What the JSONL sink must get right.** One main-process writer (all BrowserWindows,
including the capsule/mini renderers, funnel through it, so no interleaved sequence
numbers); `O_APPEND` writes of complete lines; `fsyncSync(fd)` after each append;
on load, tolerate a torn final line, then re-verify the chain with `verifyAuditChain`
and surface a red integrity failure instead of silently accepting it. On POSIX `fsync`
is `fsync(2)`; on Windows libuv implements it with `FlushFileBuffers` — **unverified**
in this pass at the libuv level, so the release gate should include a kill -9 /
power-cut test on Windows and macOS before trusting the durability claim.

**Exact integration point.**

- New sink module in the main process (e.g. `electron/audit-log.cjs`) plus an IPC pair
  (`omni:audit-append`, `omni:audit-read`) in [electron/main.cjs](../electron/main.cjs),
  exposed through [electron/preload.cjs](../electron/preload.cjs).
- In [src/core/store/store.ts](../src/core/store/store.ts): `flush()` keeps writing the
  non-audit workspace state as today, but the audit array is mirrored through the sink
  before the blob write; `load()` reads the JSONL first and only falls back to the
  legacy blob when the file is absent (browser preview and first run after upgrade).
- No change to [audit.ts](../src/core/security/audit.ts) semantics: masking still
  happens before the write, the chain format is unchanged.

**Cost / what breaks.** Roughly 100–150 lines plus IPC and tests; zero installer
growth. Audit is no longer inside the workspace blob, so "restore from backup" and the
diagnostic package must learn the second file; a browser-only preview still uses the
legacy path; `localStorage` remains the source for the rest of the state until a later
migration.

**Verdict: ADOPT NOW** (JSONL sink). **ADOPT LATER** (node-sqlite3-wasm) only if the
workspace itself moves to SQL and the audit becomes one table among many. `better-sqlite3`
and `sql.js`: **REJECT** for this gap.

---

## 2. Desktop OS notifications

**Recommendation: Electron's built-in `Notification` in the main process. No dependency
is needed.** The honest answer to "which package" is *none*.

| Candidate | Licence / stars | Latest | Prebuilt / native | Verdict |
|---|---|---|---|---|
| **Electron `Notification`** | Electron (MIT) | Electron 33 docs | built in | **ADOPT NOW** |
| Renderer HTML5 `Notification` | Browser standard | Chromium 130 in Electron 33 | built in | Fallback (same OS backend) |
| Third-party notification wrappers | — | — | — | **REJECT** — they wrap the same API |

**What the platform actually requires** ([Electron notifications tutorial](https://www.electronjs.org/docs/latest/tutorial/notifications),
[Notification API](https://www.electronjs.org/docs/latest/api/notification)):

- **macOS:** notifications use `UNNotification`; "an application must be code-signed in
  order for notifications to appear. Unsigned binaries will emit a failed event." This
  is a release-gate dependency, not a library choice.
- **Windows:** a Start Menu shortcut with an `AppUserModelID` and a matching
  `ToastActivatorCLSID`. Electron automates this with Squirrel; in development you may
  have to call `app.setAppUserModelId()` yourself. Our NSIS installer sets `appId` and
  `createStartMenuShortcut: true` ([electron-builder.yml](../electron-builder.yml)), but
  the ToastActivatorCLSID wiring on an installed build is **unverified**.
- **Linux:** Electron sends through `libnotify` / Desktop Notifications Specification;
  a running notification daemon is assumed.

**Exact integration point.** `store.notify()` in
[src/core/store/store.ts](../src/core/store/store.ts) stays the single producer; the
shell forwards it through [src/app/desktop-bridge.ts](../src/app/desktop-bridge.ts) to
a new `omni:notify` IPC handler in [electron/main.cjs](../electron/main.cjs), exposed by
[electron/preload.cjs](../electron/preload.cjs). The main process decides whether the
window is focused, honours Do Not Disturb, and only then shows the notification. The
in-app notification centre remains the source of truth.

**Cost / what breaks.** A few dozen lines, no installer growth. Breaks: macOS
notifications require a signed build; Windows requires the installed shortcut (not the
zip/dev run); Do Not Disturb silently suppresses; macOS shows a one-time permission
prompt and the user can deny it.

**Verdict: ADOPT NOW** — built-in, zero dependencies.

---

## 3. Accessibility testing over the 18 routes

**Recommendation: `axe-core` through `@axe-core/playwright`, driven by the existing
Playwright route harness. Add both as dev-only dependencies.**

The repo already drives all **18 routes** with `playwright-core` and a shared route
table ([../tools/routes.cjs](../tools/routes.cjs)); it is the natural runner. The
`@axe-core/playwright` wrapper injects axe into every frame and returns the standard
axe results object, so the gate can be a new `tools/a11y.cjs` that reuses the route
list and fails on serious/critical violations.

| Candidate | Licence / stars | Latest | Electron rebuild | Notes |
|---|---|---|---|---|
| [axe-core](https://github.com/dequelabs/axe-core) | **MPL-2.0** / ~8k | v4.14.1, 2026-11-16 ([release](https://github.com/dequelabs/axe-core/releases/tag/v4.14.1)) | No | the rule engine; 3.3 MB unpacked ([npm](https://www.npmjs.com/package/axe-core)) |
| [@axe-core/playwright](https://github.com/dequelabs/axe-core-npm) | **MPL-2.0** / ~0.7k (repo) | v4.14.1, 2026-11-24 ([release](https://github.com/dequelabs/axe-core-npm/releases/tag/v4.14.1)) | No | 48 KB; peer `playwright-core >= 1.0.0` ([npm](https://www.npmjs.com/package/@axe-core/playwright)) |
| [Playwright](https://github.com/microsoft/playwright) | **Apache-2.0** / ~102k | v1.66.0, 2026-12-10 ([release](https://github.com/microsoft/playwright/releases/tag/v1.66.0)) | No | Chromium download is the cost |
| `@axe-core/cli` | MPL-2.0 | same family | No | **REJECT** — needs Chromedriver/Selenium; we already own a Playwright page |

**Why this runner fits.** `@axe-core/playwright` is the only wrapper whose peer
dependency is `playwright-core`, which the repo's tools already use, and it supports
`include`/`exclude` selectors so a route can be scoped to `.app__main`. It runs in
CI on the same Node 24 that [.github/workflows/ci.yml](../.github/workflows/ci.yml)
already uses; its `engines` says Node `>=22.12`, which is fine for a dev tool (it is
*not* an Electron runtime package). Note that `playwright-core` is currently an
undeclared tool dependency (the scripts resolve it from the developer environment), so
the gate must add it (or the full `playwright` package) to `devDependencies`. Axe is an
automated subset — it cannot replace keyboard and screen-reader review, which the
existing manual checklist still owes.

**Exact integration point.** New `tools/a11y.cjs` that imports the same 18-route list
and the already-working Chromium launch logic from
[../tools/routes.cjs](../tools/routes.cjs), runs `new AxeBuilder({ page }).analyze()` per
route, prints `{ route, id, impact, help, nodes }`, and exits non-zero on
serious/critical. A dedicated CI job provisions Chromium (the `playwright` package's
CLI, e.g. `pnpm exec playwright install --with-deps chromium`; whether `playwright-core`
alone exposes that CLI is **unverified**) and uploads the JSON report. Gate policy: fail
on serious/critical, report moderate as non-blocking for the first pass.

**Cost / what breaks.** Two new dev dependencies (axe-core 3.3 MB + wrapper 48 KB; the
wrapper's only dependency is axe-core), plus declaring the already-used
`playwright-core` (13.8 MB unpacked, [npm](https://www.npmjs.com/package/playwright-core))
or the full `playwright` package for the browser CLI, and a Chromium download in CI
(hundreds of MB, cacheable). The route table is duplicated between `routes.cjs` and the
new script unless it is extracted to a shared module. The first run will likely surface
real violations, so it should start as a non-blocking report, then become a gate —
otherwise it blocks the release on day one. Actual violation count: **unverified** (not
run).

**Verdict: ADOPT NOW**, dev-only. Fallback: pull `axe-core` from `node_modules` and
inject it with `page.addScriptTag`, no wrapper — same licence, one less package.

---

## 4. Model download + hash/signature verification (§7.12)

**Recommendation: SHA-256 with Node's built-in `crypto`, plus an Ed25519 detached
signature over a small canonical manifest; sign the manifest at release time with
`minisign`. The verifier is ours (small, testable); no runtime signing library is
required.**

§7.12 requires official source + hash + signature "when supported", refusing to load on
failure, validating a resumed download's complete file, and treating offline imports as
explicitly unverified; the `Model.verified` enum already has the four states
([spec](spec/OMNI-V1.md), [types.ts](../src/core/types.ts)). The current build
simulates the download ([Models.tsx](../src/features/settings/sections/Models.tsx),
[ROADMAP-STATUS.md](ROADMAP-STATUS.md)).

| Candidate | Licence / stars | Latest | Prebuilt? | Verdict |
|---|---|---|---|---|
| **Node `crypto` SHA-256 + Ed25519** | Node built-in | Node 20 supports Ed25519 key pairs and `crypto.sign`/`crypto.verify` ([Node 20 crypto docs](https://nodejs.org/docs/latest-v20.x/api/crypto.html)) | n/a | **ADOPT NOW** (hash + verify) |
| [minisign](https://github.com/jedisct1/minisign) | **ISC** / ~3k | 2.0.1, 2026-12-08 ([release](https://github.com/jedisct1/minisign/releases/tag/2.0.1)); Linux/macOS/Windows assets | Yes (release assets) | **ADOPT NOW as release-side signer** |
| [cosign / Sigstore](https://github.com/sigstore/cosign) | Apache-2.0 / ~6.5k | v3.1.6, 2026-11-25 ([release](https://github.com/sigstore/cosign/releases/tag/v3.1.6)) | Yes | **REJECT for runtime** — keyless verification depends on Fulcio/Rekor and certificate lifetimes; overkill once the app is offline |
| `minisign` npm package | ISC / — | 2.2.0 | n/a | **REJECT for runtime** — depends on `sodium-native`, a native addon ([npm](https://www.npmjs.com/package/minisign)) |
| [@threema/wasm-minisign-verify](https://www.npmjs.com/package/@threema/wasm-minisign-verify) | MIT OR Apache-2.0 | 0.2.0-rc.1 | WASM | **LATER/fallback** — still a release candidate |
| [@kaito-tokyo/minisign-verify](https://www.npmjs.com/package/@kaito-tokyo/minisign-verify) | Apache-2.0 | 0.1.4 | JS | **REJECT** — `engines` Node >=24, not Electron 33's Node 20.18 |
| OpenSSH `ssh-keygen -Y sign/verify` | OpenBSD/ISC | OS-provided | Depends on OS | **Fallback** if SSH keys already are the release keys; Windows availability **unverified** |

**Deciding factor.** Hash-only is not enough for the spec, and every "signature
library" for Node is either native, pre-1.0, or needs a cloud trust root. Ed25519
verification is 20 lines with Node's built-in `crypto.verify` — the part that must be
built is the **manifest canonicalisation and key rotation**, not the maths. That is a
"build it ourselves" answer, but a small and auditable one.

**Proposed format (small enough to review).**

1. Release publishes `manifest.json` per model: `{ id, version, fileName, size, sha256,
   source, keyId }` canonicalised as JSON (existing `canonicalJson` from
   [hash.ts](../src/core/lib/hash.ts) can be reused).
2. CI signs the manifest with `minisign -Sm manifest.json` (Ed25519 key) and ships
   `.minisig`; the public key(s) are compiled into the app, with `keyId` allowing rotation.
3. App downloads to `<file>.part`, resumes with HTTP `Range`, then computes the
   **whole file's** SHA-256 and compares to the manifest; only then renames to the final
   path. A re-download restarts the hash.
4. App verifies the manifest signature before trusting any hash, and sets
   `Model.verified` to `signature_verified` / `hash_verified` / `signature_failed` /
   `unverified`; `signature_failed` remains un-loadable (already modelled).
5. Minisign 2.x uses SLH-DSA signatures by default and also supports Ed25519
   ([README](https://github.com/jedisct1/minisign#overview)); the release must generate
   an Ed25519 key, and the exact CLI flag for that is **unverified**. Verifying the
   minisign 2.x wire format with Node's `crypto` is **unverified** until parsed and
   tested against a generated signature — if that proves fragile, sign the canonical
   JSON directly with Node's Ed25519 (own format) rather than parsing minisign's
   trusted-comment fields.

**Exact integration point.** A new main-process download/verify module (native `fs` +
`https`; renderer cannot write files) behind new IPC (`omni:model-download`,
`omni:model-import`, progress events) in
[electron/main.cjs](../electron/main.cjs) and [electron/preload.cjs](../electron/preload.cjs);
`Model.verified` transitions in [store.ts](../src/core/store/store.ts) (`importModel`,
`setModelLoaded`); UI in [Models.tsx](../src/features/settings/sections/Models.tsx).
No new runtime dependency; the CI gains the `minisign` binary (ISC) and key custody.

**Cost / what breaks.** No installer growth, no native module. The release process
gains a signing key and a manifest; key loss/rotation needs a dual-key window; mirrors
must be allowlisted (official source); offline import stays `unverified` by design;
`electron-dl` is **not** adopted (26 KB but `engines` Node >=22, and range/resume/hash
is a small amount of code — [npm](https://www.npmjs.com/package/electron-dl)).

**Verdict: ADOPT NOW** for SHA-256 + the manifest/hash pipeline. **ADOPT LATER** for
public-key signatures until the release-gate owner owns the key. Until then, the
honest state is `hash_verified` with a visible "unsigned" marker.

---

## 5. A truly local model provider

**Recommendation: `node-llama-cpp` as the in-process provider, bundled later; keep the
existing external Ollama/OpenAI-compatible provider as the no-bundle path.**

The product promise is an offline "tiny" model out of the box plus a larger downloaded
model later ([spec §1.2](spec/OMNI-V1.md)). The provider seam already exists:
`ModelProvider` in [types.ts](../src/core/model/types.ts) and the factory in
[index.ts](../src/core/model/index.ts), with OpenAI-compatible SSE and Ollama NDJSON
adapters today.

| Candidate | Licence / stars | Latest | Prebuilt binaries | Electron native rebuild | Notes |
|---|---|---|---|---|---|
| [node-llama-cpp](https://github.com/withcatai/node-llama-cpp) | **MIT** / ~2.2k | v3.22.4, 2026-11-25 ([release](https://github.com/withcatai/node-llama-cpp/releases/tag/v3.22.4)) | **Yes** for macOS/Linux/Windows, with fallback build from source ([README](https://github.com/withcatai/node-llama-cpp#installation)); Metal/CUDA/Vulkan | Prebuilt bindings; native code is unavoidable for inference. Docs: fully supported in Electron, **main process only** — renderer crashes ([Electron guide](https://node-llama-cpp.withcat.ai/guide/electron)) | 40 MB unpacked, 28 deps ([npm](https://www.npmjs.com/package/node-llama-cpp)); `engines` Node >=20 (fits 20.18) |
| [Ollama](https://github.com/ollama/ollama) | MIT / ~190k | v0.40.22, 2026-12-05 ([release](https://github.com/ollama/ollama/releases/tag/v0.40.22)) | Yes (installers/scripts) | n/a — separate service | External install, separate lifecycle, model pulls over the network; already supported as an Omni provider |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | MIT / ~139k | v1.1.1, 2026-12-04 ([release](https://github.com/ggml-org/llama.cpp/releases/tag/v1.1.1)) | Yes (server binaries) | n/a — separate process | Same as Ollama but manual; building/packaging a server duplicates what node-llama-cpp embeds |

**Deciding factor.** `node-llama-cpp` is the only option that keeps the model inside the
app process, ships prebuilt bindings for all three OSes, and is documented as
Electron-supported; anything else is a *second product to install and update*. Native
is unavoidable for inference — this is the case where the "prefer WASM" rule cannot
apply, and saying so is honest. The cost is size: 40 MB package plus platform/GPU
libraries (exact installed size **unverified**) plus the §7.12 tiny model (~300 MB per
the spec) means the installer grows by hundreds of MB; the alternative is to download
the tiny model on first run, which contradicts "works offline out of the box".

**Exact integration point.** Add a provider kind (e.g. `embedded`) to `ProviderKind`
in [types.ts](../src/core/model/types.ts) and a case in `createModelProvider`
([index.ts](../src/core/model/index.ts)); because it is main-process-only, the inference
call needs a new IPC surface (`omni:model-complete` with streaming events) in
[electron/main.cjs](../electron/main.cjs) + [preload](../electron/preload.cjs), and the
renderer-side `ModelProvider` becomes a thin IPC client. Settings already lists models
and hardware ([Models.tsx](../src/features/settings/sections/Models.tsx)); the download
path is §4.

**Cost / what breaks.** Large installer (package + GPU libs + tiny model); native
packaging per arch (`asarUnpack: '**/*.node'` already exists in
[electron-builder.yml](../electron-builder.yml)); macOS hardened runtime/notarization
of embedded dylibs (**unverified**); GPU driver variance and slow first load; CI has no
GPU to test acceleration. Model weights carry their own licences (Qwen/Llama families
differ) and must be verified before bundling.

**Verdict: ADOPT LATER** — after signing/notarization and the model-download pipeline
exist. **Fallback now:** the external local Ollama/OpenAI-compatible server already
shipped; it keeps Omni's installer small and the "no cloud account" promise intact.

---

## 6. A second `ConnectorAdapter` (Notion)

**Recommendation: a thin REST adapter on the injected `HttpTransport`. The official SDK
is the wrong side of the seam.**

The whole point of the connector abstraction is that every byte leaves through the one
transport ([types.ts](../src/core/connectors/types.ts), [transport.ts](../src/core/net/transport.ts)).
A second real adapter proves the seam only if it obeys the same rules: no direct
network, no policy decisions, tokens only as `Bearer`, bounded results, testable against
a dependency-free server. The thin adapter is the stronger proof: it exercises the seam
end-to-end, while the SDK would only prove that Notion's HTTP client works.

| Candidate | Licence / stars | Latest | Engine | Verdict |
|---|---|---|---|---|
| **Thin REST adapter** (`node:http` test double, `HttpTransport`) | ours | — | Node 20 | **ADOPT NOW** |
| [@notionhq/client](https://github.com/makenotion/notion-sdk-js) | MIT / ~5.7k | v5.35.0, 2026-12-09 ([release](https://github.com/makenotion/notion-sdk-js/releases/tag/v5.35.0)) | **`node >= 22`** ([README](https://github.com/makenotion/notion-sdk-js#installation)) | **REJECT for this slice** |

The SDK *can* accept a custom `fetch` ([README "The Client constructor also accepts a
custom fetch function"](https://github.com/makenotion/notion-sdk-js)), so a transport
shim is technically possible. But it ships 1.5 MB ([npm](https://www.npmjs.com/package/@notionhq/client)),
its engine excludes Electron 33's Node 20.18, and its retry/throttle defaults would sit
between our transport and the call — exactly the kind of second network path the
architecture forbids. Neither option is native, so no Electron rebuild is involved. The
Notion actions are already catalogued
(`notion.read`, `notion.create`, `notion.update` in
[risk.ts](../src/core/policy/risk.ts)); a REST adapter is request building, cursor
pagination, `Notion-Version` header and normalisation — roughly the same shape as the
GitHub adapter.

**Exact integration point.** New `src/core/connectors/notion.ts` implementing
`ConnectorAdapter`, registered next to the GitHub adapter by the runtime registry (the
Lead owns that wiring in [store.ts](../src/core/store/store.ts)); tests under
`tests/connector-notion.test.ts` with a `node:http` double, mirroring the GitHub suite.
No policy or approval code in the adapter.

**Cost / what breaks.** ~300–500 lines plus tests; version header churn when Notion
changes API versions; cursor/block JSON is verbose and must be normalised to keep step
outputs bounded. Losing the SDK's generated types means maintaining small local types.
Rate limit ([Notion request limits](https://developers.notion.com/reference/request-limits))
must be honoured by the adapter or the caller.

**Verdict: ADOPT NOW (thin adapter). REJECT the SDK for this slice.**

---

## 7. Auto-update + code signing

**Recommendation: `electron-updater` (already the updater half of electron-builder) with
a static HTTPS feed, signed installers, and macOS notarisation. Adopt only when
certificates and a feed exist; the shipped default must remain "manual check".**

| Candidate | Licence / stars | Latest | Platforms | Verdict |
|---|---|---|---|---|
| [electron-updater](https://github.com/electron-userland/electron-builder) | MIT / ~14.7k (repo) | `electron-updater@6.8.12`, 2026-10-26 ([releases](https://github.com/electron-userland/electron-builder/releases)); npm 6.8.11 ([npm](https://www.npmjs.com/package/electron-updater)) | Windows NSIS, macOS DMG (+zip for Squirrel.Mac), Linux AppImage/DEB/RPM/Pacman ([docs](https://www.electron.build/docs/features/auto-update)) | **ADOPT LATER** |
| Electron built-in `autoUpdater` | MIT (Electron) | Electron 33 docs | macOS + Windows only; **no Linux**; macOS app must be signed ([docs](https://www.electronjs.org/docs/latest/api/auto-updater)) | **REJECT as primary** — no Linux and Windows expects Squirrel, not our NSIS |
| [update-electron-app](https://github.com/electron/update-electron-app) | MIT / ~0.8k | v3.3.0, 2026-06-28 ([release](https://github.com/electron/update-electron-app/releases/tag/v3.3.0)) | Hooks `update.electronjs.org` (hosted) or static storage; **macOS/Windows only** per [README](https://github.com/electron/update-electron-app#requirements) | **REJECT as primary** — no Linux; the hosted path also couples to a public GitHub repo |
| [Velopack](https://github.com/velopack/velopack) | MIT / ~2.5k | 1.2.161, 2026-09-29 ([release](https://github.com/velopack/velopack/releases/tag/1.2.161)) | Cross-platform installer/updater | **Fallback only if leaving electron-builder** — Electron integration **unverified** |

**Deciding factor.** Electron's built-in updater covers only macOS and Windows and
expects Squirrel; Omni ships NSIS on Windows and AppImage/DEB on Linux
([electron-builder.yml](../electron-builder.yml)). `electron-updater` is the only
mainstream option that handles exactly those targets, validates signatures on Windows
as well as macOS, and supports a **static generic HTTPS feed** (no vendor service, no
account). Today `publish: null` and only `dmg` under `mac.target`; the docs say a macOS
**zip** target is required for Squirrel.Mac, otherwise `latest-mac.yml` cannot be
created ([electron.build auto-update](https://www.electron.build/docs/features/auto-update)).

**Signing / notarisation implications.** Neither updater is a native module, so no
Electron rebuild is involved; the cost is certificates and the feed.

- **macOS:** Developer ID certificate, hardened runtime (already set), notarisation via
  Apple's notary service. `@electron/notarize` (MIT, ~200 stars, v3.1.2, 2026-10-09,
  [release](https://github.com/electron/notarize/releases/tag/v3.1.2)) wraps
  `notarytool`; electron-builder can also drive it. Apple requires notarisation for
  Gatekeeper distribution ([Apple docs](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)).
  The app must be signed for **notifications** too (§2).
- **Windows:** Authenticode code-signing certificate (EV or Azure Trusted Signing in
  CI); electron-updater validates the signature on updates. The current config only
  sets `signingHashAlgorithms: [sha256]` and expects the certificate in CI
  ([electron-builder.yml](../electron-builder.yml)).
- **Linux:** AppImage/DEB are not OS-signed; update integrity relies on the feed over
  TLS and electron-updater's SHA-512 metadata.

**Exact integration point.** New updater bootstrap in
[electron/main.cjs](../electron/main.cjs) (after `app.whenReady`, manual
`checkForUpdates` first; auto-check only when the user opts in), publish config +
`mac.target: [dmg, zip]` in [electron-builder.yml](../electron-builder.yml), signing
steps in [.github/workflows/ci.yml](../.github/workflows/ci.yml). The update check must
register as a network exit so [offline.test.ts](../tests/offline.test.ts) can keep
proving "zero requests by default"; the Settings update channel already has copy.

**Cost / what breaks.** `electron-updater` adds 565 KB and 8 dependencies
([npm](https://www.npmjs.com/package/electron-updater)); certificates cost money and
must be renewed; the update feed is a new hosted endpoint (still self-hosted, but it is
egress); macOS zip target changes the artifact set; update failures must be visible but
never silent; Linux DEB/RPM updates prompt for elevation.

**Verdict: ADOPT LATER** — correct choice, blocked on release infrastructure, not code.

---

## 8. Secret scanning / supply chain

**Recommendation: keep the `gitleaks` job that is already wired into CI, and add
OSV-Scanner (offline mode) plus `pnpm audit --prod` for dependencies. No new secret
scanner and no runtime dependency.**

The repo already ships a scoped `.gitleaks.toml` allowlist for token-shaped fixtures
([.gitleaks.toml](../.gitleaks.toml)) and a full-history `gitleaks` job in CI
([ci.yml](../.github/workflows/ci.yml)). That is the right local-first shape: a Go
binary, no network needed for detection, MIT. Both scanners below are CI-only binaries;
neither ships in the app and neither needs an Electron rebuild.

| Candidate | Licence / stars | Latest | Network needed? | Verdict |
|---|---|---|---|---|
| [gitleaks](https://github.com/gitleaks/gitleaks) | **MIT** / ~31.8k | v8.30.1, 2026-03-21 ([release](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1)) | No | **ADOPT NOW (already)** — README states it is feature-complete and will receive security patches only |
| [Betterleaks](https://github.com/betterleaks/betterleaks) | MIT / ~3.3k | v1.10.1, 2026-11-12 ([release](https://github.com/betterleaks/betterleaks/releases/tag/v1.10.1)) | Optional validation makes HTTP calls | **Fallback / next** — maintained by the Gitleaks authors; config is Expr-based, migration **unverified** |
| [TruffleHog](https://github.com/trufflesecurity/trufflehog) | **AGPL-3.0** / ~30k | v3.100.1, 2026-11-23 ([release](https://github.com/trufflesecurity/trufflehog/releases/tag/v3.100.1)) | "verified" results call providers | **REJECT as default** — licence and live verification conflict with the no-network posture |
| [OSV-Scanner](https://github.com/google/osv-scanner) | Apache-2.0 / ~11.8k | v2.7.1, 2026-11-09 ([release](https://github.com/google/osv-scanner/releases/tag/v2.7.1)) | Offline mode with downloaded DB | **ADOPT NOW** (CI job) — supports `pnpm-lock.yaml` ([docs](https://google.github.io/osv-scanner/supported-languages-and-lockfiles/)) |
| `pnpm audit` / `npm audit` | built-in | — | Registry advisory API | **ADOPT NOW** — cheapest baseline |
| GitHub secret scanning / Dependabot | hosted | — | GitHub service | Complement only; not local-first |

**Why not TruffleHog.** AGPL-3.0 is a real policy decision for an Apache-2.0 project,
and its headline feature — verifying that a leaked key is live by calling the provider —
is a network operation against third parties. It can run unverified, but then it offers
nothing the existing gitleaks job does not already do. Keep it out of the default gate.

**Exact integration point.** `.github/workflows/ci.yml`: keep the `gitleaks` job and
`.gitleaks.toml`; add an `osv-scanner` job that runs
`osv-scanner scan source -r .` (or `--offline` with a cached DB artifact) and a
`pnpm audit --prod --audit-level=high` step. Treat Betterleaks as a follow-up
evaluation, not a migration now.

**Cost / what breaks.** Two CI steps and a DB cache; no installer growth. False
positives need allowlist maintenance (already the case); `pnpm audit` fails on
advisories that may have no fix — decide `--audit-level=high` and document exceptions.

**Verdict: ADOPT NOW** — no new secret scanner.

---

## 9. macOS clipboard / screen-capture permission flows

**Recommendation: Electron's built-in permission APIs. No dependency. Native
`node-mac-permissions` is only needed if we want to open the exact Settings pane or
check Full Disk Access.**

The app already has preference switches for perception (`clipboard`, `screenshotReplay`
in [types.ts](../src/core/types.ts) and
[Data.tsx](../src/features/settings/sections/Data.tsx)) and a `screen.capture` action in
the catalogue ([risk.ts](../src/core/policy/risk.ts)), but the OS prompt/status flow does
not exist yet.

| Need | Built-in API | Notes |
|---|---|---|
| Accessibility trust (global input / observing other apps) | `systemPreferences.isTrustedAccessibilityClient(prompt)` | macOS only; the boolean prompts the user when `prompt: true` ([systemPreferences docs](https://www.electronjs.org/docs/latest/api/system-preferences)) |
| Screen capture status | `systemPreferences.getMediaAccessStatus('screen')` | macOS 10.15+; returns `not-determined/granted/denied/restricted/unknown` |
| Prompt for microphone/camera | `systemPreferences.askForMediaAccess(mediaType)` (microphone or camera) | **macOS only**; the docs list microphone/camera — there is **no** `askForMediaAccess('screen')` |
| Screen capture itself | `desktopCapturer` + `session.setDisplayMediaRequestHandler` | macOS shows the Screen Recording prompt on first capture; the user must grant it in System Settings ([desktopCapturer docs](https://www.electronjs.org/docs/latest/api/desktop-capturer)) |
| Clipboard | `clipboard` module | No permission API in Electron ([clipboard docs](https://www.electronjs.org/docs/latest/api/clipboard)); a paste is a normal user action |

**Screen Recording cannot be granted programmatically.** The OS prompts when the app
first attempts capture and the user answers in System Settings; Electron can only read
the status and guide. That is why the app must show a clear "grant Screen Recording to
Omni, then relaunch" state instead of pretending a switch is sufficient. Whether the
app must be relaunched after the grant is **unverified** for the current macOS version.

**Candidate helper.** [node-mac-permissions](https://github.com/codebytere/node-mac-permissions)
(MIT, ~240 stars, v2.5.0, 2025-03-15,
[release](https://github.com/codebytere/node-mac-permissions/releases/tag/v2.5.0)) wraps
Accessibility, Screen Capture, Full Disk Access and more, and
`askForScreenCaptureAccess(openPreferences)` can open the right Settings pane. It is a
**native module** built against the OS (macOS 12.3+ also needs Python at build time),
so it would need `electron-rebuild` and a macOS-only packaging branch. **LATER/fallback**
only if the built-ins cannot produce an acceptable UX.

**Exact integration point.** New IPC handlers in
[electron/main.cjs](../electron/main.cjs) (`omni:permission-status`,
`omni:permission-request`, `omni:open-privacy-settings`), exposed via
[preload.cjs](../electron/preload.cjs) and [desktop-bridge.ts](../src/app/desktop-bridge.ts);
status surfaced in the existing privacy section
([Data.tsx](../src/features/settings/sections/Data.tsx)); `screen.capture` execution
checks status before attempting capture. For microphone/camera add
`NSMicrophoneUsageDescription` / `NSCameraUsageDescription` through electron-builder's
`mac.extendInfo`; Screen Recording needs no Info.plist key.

**Cost / what breaks.** Small glue code, no installer growth. These APIs are
macOS-only (Windows supports `getMediaAccessStatus` but not the same prompt model;
Linux has neither). Clipboard privacy behaviour varies by OS version (**unverified**);
screen capture with no permission typically yields an empty/black frame (behaviour
**unverified** on current macOS), so the UI must detect and say so. Deep-linking to System Settings via a URL scheme is **unverified** across macOS
versions; prefer the user-facing instruction or the fallback package.

**Verdict: ADOPT NOW** (built-ins). **ADOPT LATER** `node-mac-permissions` only if the
Settings deep-link/Full Disk path is required.

---

## 10. BOM/encoding drift detectors (low priority)

**Recommendation: keep our own gate; add no dependency. If Omni later imports arbitrary
text files, add `iconv-lite` + `chardet` behind an explicit "detected encoding" step.**

The repo already turned this into a mechanical guarantee: `tools/normalize-docs.mjs`
rewrites every `.md` to UTF-8 with BOM and LF, `--check` fails CI otherwise, and
`tests/architecture.test.ts` asserts it ([normalize-docs.mjs](../tools/normalize-docs.mjs),
[architecture.test.ts](../tests/architecture.test.ts), [DECISIONS.md D-12](DECISIONS.md)).
Nothing in the product currently ingests arbitrary legacy-encoded files.

| Candidate | Licence / stars | Latest | Size | Verdict |
|---|---|---|---|---|
| **Own normalizer + test** | ours | — | 0 | **ADOPT NOW (keep)** |
| [iconv-lite](https://github.com/pillarjs/iconv-lite) | MIT / ~3.2k | v0.7.3, 2026-07-03 ([release](https://github.com/pillarjs/iconv-lite/releases/tag/v0.7.3)) | 336 KB, 1 dep | **LATER** for imports |
| [chardet](https://github.com/runk/node-chardet) | MIT / ~0.3k | v2.2.0, 2026-06-20 ([release](https://github.com/runk/node-chardet/releases/tag/v2.2.0)) | 175 KB, 0 deps | **LATER** with iconv-lite |
| [jschardet](https://github.com/aadsm/jschardet) | 0BSD / ~0.7k | v4.1.0, 2026-10-25 ([release](https://github.com/aadsm/jschardet/releases/tag/v4.1.0)) | 7.4 MB unpacked ([npm](https://www.npmjs.com/package/jschardet)) | **REJECT** — size for no gain over chardet |
| `TextDecoder('utf-8', { fatal: true })` | Node/browser built-in ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder/TextDecoder)) | — | 0 | **ADOPT NOW** in any import path |
| [file-type](https://github.com/sindresorhus/file-type) | MIT / ~4.3k | v22.3.0, 2026-10-29 ([release](https://github.com/sindresorhus/file-type/releases/tag/v22.3.0)) | 134 KB; `engines` Node >=22 | **REJECT now** (engine; not needed for text docs) |

**Exact integration point.** No new module: the gate is
[normalize-docs.mjs](../tools/normalize-docs.mjs) (`pnpm check:docs`, already in
`verify` and CI) plus the assertion in
[architecture.test.ts](../tests/architecture.test.ts). If legacy-encoded imports are
added later, the decode step belongs in the attachment/import pipeline next to
[attachments.ts](../src/core/policy/attachments.ts), not in the UI.

**Why no dependency now.** For our own docs, a BOM check plus a fatal UTF-8 decode is
strictly stronger than a heuristic detector: a mojibake file either decodes or it does
not. A detector is only useful for text *from the outside* (pasted or attached files),
and today the attachment layer validates size/type/count, not encoding
([attachments.ts](../src/core/policy/attachments.ts)). If that changes, `iconv-lite` +
`chardet` are the small, maintained pair; decide strictly by BOM, then UTF-8-fatal,
then `chardet` confidence, and always show the detected encoding to the user.

**Verdict: REJECT new dependencies now; LATER only for an import feature.** No gap left
open for the release itself.

---

## What we should NOT add

These are the tempting additions that would quietly break the offline/no-telemetry
promise or bloat the installer.

- **Hosted vector databases / cloud embedding APIs** ([Pinecone](https://www.pinecone.io/),
  [Weaviate Cloud](https://weaviate.io/cloud), [Qdrant Cloud](https://qdrant.tech/cloud/),
  [Chroma Cloud](https://www.trychroma.com/)). They require an account and send memory
  content off the machine — the opposite of the product promise ([README](../README.md)).
  If embeddings are needed, run a local model; do not add a cloud client.
- **Analytics / crash-reporting SDKs that phone home** ([PostHog](https://posthog.com/),
  [Segment](https://segment.com/), [Amplitude](https://amplitude.com/),
  [Google Analytics](https://analytics.google.com/), [Sentry SaaS](https://sentry.io/)).
  "There is no telemetry, ever" is a tested promise
  ([README](../README.md), [offline.test.ts](../tests/offline.test.ts)); a crash SDK is
  telemetry with a different name. If crash reports are ever wanted, make them a local
  file the user can attach to a report.
- **A bundled full [Ollama](https://github.com/ollama/ollama) or
  [llama.cpp](https://github.com/ggml-org/llama.cpp) server.** It duplicates the
  inference runtime `node-llama-cpp` already embeds, adds a second update lifecycle,
  and inflates the installer well beyond the Electron + model baseline. Keep Ollama as
  an optional external server via the existing provider.
- **Vendor cloud-model SDKs** ([openai](https://github.com/openai/openai-node),
  [@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript), …) as the
  default path. The transport-based OpenAI-compatible provider already covers
  compatible local servers without a second network stack; a vendor SDK adds its own
  retries, headers and telemetry surface. If a cloud provider is ever added, route it
  through `HttpTransport` and keep it opt-in.
- **[update.electronjs.org](https://update.electronjs.org/) / `update-electron-app`.**
  The hosted path is a network call to a third-party service by default and ties
  distribution to a public GitHub repo; the package also has no Linux support. Use a
  self-hosted static feed later, and only on explicit opt-in.
- **`better-sqlite3` (or any native SQLite) for the audit log today**
  ([repo](https://github.com/WiseLibs/better-sqlite3)). It adds a per-platform C++
  toolchain/rebuild matrix and a Node-22-only current major for a log that needs
  append + fsync, not queries.
- **`electron-store` / generic persistence wrappers**
  ([electron-store](https://github.com/sindresorhus/electron-store)). The store already
  owns a versioned schema, forward migrations and a debounce
  ([store.ts](../src/core/store/store.ts)); a second persistence layer would create two
  sources of truth and write to paths the backup/diagnostic flows do not know about.
- **`electron-dl`** ([npm](https://www.npmjs.com/package/electron-dl)). Its latest major
  requires Node >=22 and the remaining value (progress + resume + hash) is a small
  amount of Node code that must be ours anyway for §7.12.
- **Always-on automatic update checks.** The spec's default is manual checking with
  automatic updates only after explicit opt-in ([spec §7.5](spec/OMNI-V1.md));
  turning it on by default would be both an egress and a privacy regression.
- **A second secret-scanning SaaS** ([GitHub secret scanning](https://docs.github.com/en/code-security/secret-scanning),
  Dependabot) as a *replacement* for the local gate. They are useful server-side
  complements for the hosted repository, but they cannot scan a contributor's local
  build and they require the hosted service.
- **An accessibility overlay widget** ([accessiBe](https://accessibe.com/) and similar).
  It is not open source, does not fix the DOM and would fight the design system; axe +
  manual keyboard/screen-reader checks are the honest path.

---

## Hand-off (release-gate owner)

1. **License inventory for the release.** Project is Apache-2.0 ([LICENSE](../LICENSE)).
   All primary picks are permissive: MIT (node-sqlite3-wasm, node-llama-cpp,
   electron-updater, @notionhq/client, node-mac-permissions, @electron/notarize,
   iconv-lite, chardet), ISC (minisign CLI, OpenSSH), Apache-2.0 (Playwright, OSV),
   MPL-2.0 (**axe-core**, dev-only). MPL-2.0 is file-level
   copyleft; as a dev-only dependency axe-core is not distributed with the app, but
   the release notice should still list it and the release-gate owner should confirm
   that position before publishing. Do not ship `gitleaks`/Betterleaks/OSV binaries
   with the app — they are CI tools.
2. **New dependencies to declare when each gap is adopted** (none were added by this
   document):
   dev-only — `@axe-core/playwright`, `playwright-core`, `axe-core`;
   CI-only binaries — `gitleaks` (already), `osv-scanner`, `minisign`;
   runtime — `electron-updater` (when 7 is adopted), `node-llama-cpp` (when 5 is
   adopted), `node-sqlite3-wasm` (only if 1 takes the SQL fallback).
3. **Signing keys are the real blocker.** a) Apple Developer ID + notarytool
   credentials (`@electron/notarize`) for macOS notarisation and notifications;
   b) Windows Authenticode/EV or Azure Trusted Signing for NSIS and update validation;
   c) a minisign Ed25519 key (plus rotation plan) for the model manifest. None of these
   can be invented at build time, and the current CI has no signing step.
4. **Update feed policy.** Pick a static HTTPS origin (generic provider) or GitHub
   Releases, add `publish` to [electron-builder.yml](../electron-builder.yml), add the
   macOS `zip` target, and register the update host as a network exit so
   [offline.test.ts](../tests/offline.test.ts) mode A still proves zero requests.
5. **The new gates this document recommends** (to be reflected in
   `docs/RELEASE-GATES.md`, which another owner holds): axe over all 18 routes on
   serious/critical; OSV-Scanner offline + `pnpm audit --prod`; signed-manifest check
   for any bundled model; BOM/LF check (already exists) covers this file; zero-network
   test must stay green after notifications/updater/model code lands.
6. **Manual release checks that cannot be automated here:** a signed macOS build shows
   a notification and the Screen Recording prompt; an installed NSIS build shows a
   Windows toast (Start Menu shortcut + AppUserModelID/ToastActivatorCLSID); crash/
   power-cut test of the audit sink on Windows and macOS; an installed build's
   auto-update round trip against a staging feed.
7. **[RELEASE-GATES.md](RELEASE-GATES.md) already exists** (owned by another author) and
   currently records the same gaps: #12 suite counts, #15 CI never executed, #19 no
   signed installer, #20 audit persistence / Node 20.18, #28 accessibility, #29 publish
   mechanics. This document's §1 gives gate #20 a path that does **not** require an
   Electron upgrade (main-process JSONL, no `node:sqlite`); §3 closes #28; §7 and the
   signing-key item above close the mechanics behind #19/#29. Add these as rows or
   links there rather than duplicating the gate list.
8. **Route-table drift.** `tools/routes.cjs` and the new a11y script must share one
   route list (18 entries) or a test must assert both stay in sync; otherwise a new
   route silently escapes the accessibility gate.

---

## Unverified register

Everything below was **not** executed or measured in this environment; do not present it
as proven in release notes.

| Claim | What is missing |
|---|---|
| `node:sqlite` is unavailable on Electron 33.4.11 | Inferred from Node 22.5.0 docs + Electron 33's Node 20.18; no import test was run against the packaged Electron. |
| `fsync` durability under power loss on Windows/macOS | No crash/power-cut test; libuv's Windows mapping (`FlushFileBuffers`) was not inspected. |
| Windows toast on the NSIS installer | No installed build was run; AppUserModelID/ToastActivatorCLSID behaviour with electron-builder NSIS is unverified. |
| macOS notification on a signed build | No Apple certificate; docs say unsigned binaries fail. |
| Screen Recording prompt/relaunch behaviour on current macOS | No macOS host was used; deep-link URL scheme is unverified and should not ship without a real test. |
| Clipboard privacy prompt behaviour | Electron documents no permission API; OS-version-specific paste prompts were not verified. |
| Screen capture with permission denied | Not exercised; the "black/empty frame" description is the usual behaviour, not measured here. |
| Actual axe violation count over the 18 routes | The a11y script does not exist yet; no axe run was performed. |
| Chromium download size/time for the CI a11y job | Estimated only; no browser install was measured in CI. |
| node-llama-cpp on Electron 33.4.11 specifically | Docs claim full Electron support; no native load, packaging or GPU test was run. |
| Installed size of node-llama-cpp + GPU libraries + tiny model | Only the 40 MB npm unpacked size is measured; prebuilt runtime binary selection and model are not. |
| electron-updater against Electron 33 + this repo's config | No feed, certificate or packaged round trip; version compatibility is inferred from docs. |
| Velopack's Electron integration | Not investigated beyond its repository; docs claim cross-platform installers. |
| Minisign 2.x Ed25519 wire-format verification with Node `crypto` | No signature was generated/parsed; the fallback (own digest signature) avoids the format risk. Also unverified: the exact CLI flag that selects an Ed25519 key in minisign 2.x. |
| Betterleaks migration from `.gitleaks.toml` | Config is Expr-based; compatibility with the current allowlist was not tested. |
| OSV-Scanner result on this `pnpm-lock.yaml` | Supported lockfile list includes `pnpm-lock.yaml`; no scan was run. |
| Notion API version header / rate limit | No Notion token or call; adapter not written. |
| Stars and release dates | Read from GitHub API on 2026-12-13; they drift after that date. |

---

## Method and citations

- Repo metadata: GitHub GraphQL API (`stargazerCount`, `licenseInfo.spdxId`,
  `latestRelease`), 2026-12-13. Release pages are linked per row.
- Package size/engines: npm registry (`dist.unpackedSize`, `engines`), 2026-12-13.
- Platform requirements: Electron docs (Notification, systemPreferences,
  desktopCapturer, clipboard, autoUpdater), Node 20/22 docs (`fs`, `crypto`, `sqlite`),
  electron-builder auto-update docs, Apple notarisation docs, and each project's README.
- Internal integration points are cited by relative path into this repository; no code
  was changed while writing this document.
