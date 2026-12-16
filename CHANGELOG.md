# Changelog

## 1.0.0-alpha.1 — 2026-12-13

First public release of Omni: a self-hosted desktop product where "digital
employees" plan, preview and execute work across the software you already use,
and nothing that matters happens without your review. This is an **alpha**: it is
feature-complete for V1, honest about what is simulated, and explicit about what
has not been verified.

This changelog has exactly four sections:

- **Implemented** — shipped, with the code and the test/proof named.
- **Simulated** — deliberately not real, labelled as such in the product.
- **Unverified** — could not be proven in the environment it was built in.
- **Known limitations** — real gaps a user or contributor should know about.

---

## Implemented

- **Trust core.** Every action passes `authorize()` in `src/core/policy/kernel.ts`
  in a fixed order: emergency stop → red lines → connection → network egress →
  five-dimension permission → auto-approval rule → risk level. Risk and
  reversibility come from a closed action catalogue; an unknown action is
  high-risk and irreversible by default. High-risk or irreversible work creates an
  approval bound to a fingerprint of the exact parameters, re-checked before
  execution (TOCTOU); auto-approval rules are structured key/value allowlists and
  can never cover high-risk, irreversible, external-send or red-line actions.
  Emergency stop freezes approvals rather than deleting them.
- **Append-only audit with masking.** A SHA-256 hash chain (`src/core/security/audit.ts`)
  that detects insertion, reordering and edits, with secrets masked **before** the
  write; diagnostics packages and encrypted backups include the chain and its
  anchor.
- **Credential vault.** AES-256-GCM with either a passphrase-derived key
  (PBKDF2-SHA256, 310k iterations) or an OS-keychain device key. The UI and the
  store only ever hold a `tokenRef`; there is no password field anywhere in the
  product.
- **One network boundary.** All outbound HTTP goes through the injected
  `HttpTransport`: the two-class SSRF rule (§7.11) is enforced on the way out
  (user-configured intranet bases allowed; untrusted URLs checked, including a
  DNS-rebinding resolver seam), responses are size- and time-bounded, and every
  request is recorded in a process-wide ledger. The shipped default makes **zero**
  network requests — asserted by `tests/offline.test.ts` against that ledger, not
  just documented. Per-connector egress switches gate every service; there is no
  telemetry.
- **Real model seam.** `src/core/model/` ships an OpenAI-compatible adapter
  (SSE `/v1/chat/completions`) and a native Ollama adapter (NDJSON `/api/chat`),
  with incremental SSE/NDJSON decoders that survive frames split at arbitrary byte
  boundaries, usage extraction, abort, mapped error codes with `Retry-After`,
  health checks, and a vault-backed API key that never appears in a chunk, error,
  detail or audit record — even if the endpoint echoes it. A model may only pick
  an intent id from the closed catalogue (`validatePlanPick`); anything else falls
  back to the deterministic planner, and the audit log records which of the two
  decided.
- **Real GitHub connector and OAuth.** `src/core/connectors/github.ts` implements
  nine catalogued actions over REST v3: bearer header only, `Link` pagination with
  a same-origin check and a hard page/item cap, rate-limit mapping, idempotency
  keys on writes, and bounded diff summaries. `oauth-pkce.ts` implements RFC 7636
  S256 (authorize URL, code exchange, refresh) with state-validated loopback
  callback handling.
- **The product surfaces.** 18 routes: chat (plan card, stop/regenerate, `@`
  employee, attachments), approvals (inbox, batch rules, dry-run snapshot,
  timeout policy), tasks (list + detail, every lifecycle action derived from the
  task machine), employees (fleet, hire wizard, workbench), observability (trace,
  replay, ledger, audit integrity), shared memory, skills (consent, install,
  rollback), automation flows (cron + condition, 5-step wizard), credentials,
  settings (16 sections), onboarding, history, global search, notifications, help,
  backup.
- **State machines as tables, with generated documentation.** Five lifecycles /
  six diagrams live as transition tables; `tests/spec-drift.test.ts` proves every
  drawn edge exists and every extra edge is declared with a reason and a PRD
  amendment, and `docs/generated/machines.md` (diagrams + the §14.3 matrix) is
  generated from them, with a staleness test. `tests/machines.test.ts` proves every
  declared transition is reachable.
- **Electron shell.** Single-instance lock, tray menu, global hotkey with conflict
  detection, main/mini windows driven by the window state machine, close
  interception, autostart, startup restore, and an enumerated IPC bridge including
  `safeStorage` secret sealing. Verified on a real Electron 33.4.11 binary on
  Windows 11: **29 PASS / 0 FAIL / 3 NOT-VERIFIABLE** after fixing three real
  defects found by that run (documented in `docs/ELECTRON-VERIFICATION.md`).
- **Capsule window form removed.** The floating capsule is gone from this release:
  the window machine, navigation, settings and Electron windows now use the main
  and mini forms only, with the summon key as the fast entry. The change is
  covered by RFC-004 (`docs/rfc/`; the RFC document and the PRD/roadmap updates
  were still landing at the time of writing).
- **Internationalisation and design system.** English and complete Simplified
  Chinese with tested key/placeholder parity, a hard-coded-string scan, exactly 71
  icons from one component, colour only through CSS variables (accent validated
  against the active theme at AA), and loading/empty/error/happy states on every
  surface.
- **Performance within budget** (measured on the production bundle with
  `tools/perf.cjs`): first interactive paint **290 ms** (budget 800), warm route
  switch **7–16 ms** (budget 100), cold lazy-route visit **231–319 ms**, summon
  **15 ms** (budget 300). Route-level code splitting + idle prefetch took the
  initial bundle from 897 kB to ≈510 kB (153 kB gzip).
- **Open-source release tooling (this release).** Apache-2.0 `LICENSE`,
  `SECURITY.md` with a reporting process and a claims-to-tests table,
  `CONTRIBUTING.md` with the repository's non-negotiables, Contributor Covenant
  2.1 `CODE_OF_CONDUCT.md`, `docs/RELEASE-GATES.md` (honest pre-publish status of
  every gate), `.gitleaks.toml` (default rules; allowlist only for deliberate
  fixtures), and `.github/workflows/ci.yml` (install → typecheck → test →
  `check:docs` → `check:machines` → build → artifact upload, plus a secret-scan
  job and a loopback e2e job).
- **Tests: 456 assertions in 20 files**, 5 credential-gated e2e checks that skip
  without an endpoint/token. The suite includes 75 model-adapter assertions and
  61 GitHub/OAuth assertions against protocol-accurate loopback doubles, a
  zero-egress lifecycle test, a generated-document check, and a new
  `tests/e2e-mock.test.ts` (9 assertions) that executes the credential-gated e2e
  loop against `node:http` doubles so CI proves it instead of skipping it.

- **QQ local images and files (OneBot, 2026-12-16).** New `sendQQFile` intent
  (`parseQQFileCommand`: private/group/caption/partial forms) and a composer path for
  **local** images: attach a file in the chat composer, then say “给张三发 QQ 图片” /
  “给张三发 QQ 文件” (optional “并说：…”). A new in-memory `LocalAttachmentRegistry`
  validates the payload (images ≤5 MB png/jpeg/webp; files ≤8 MB; attachment MIME
  allowlist; name/base64/size checks) and exposes only metadata
  (`{id,name,mime,size,kind}`) to the planner, approval snapshot, audit and localStorage;
  the store injects `imageBase64`/`fileBase64` into that single connector call and drops
  the bytes afterwards. OneBot sends `image` segments with `base64://…` or uploads via
  `/upload_private_file` / `/upload_group_file` (optional caption as a following text
  message) with base64 never appearing in outputs, summaries or audit. ClarifyCard keeps
  the attachment through a missing-recipient answer; if the bytes are gone after a
  restart the step fails honestly with the new `CONN_ATTACHMENT_UNAVAILABLE` error and
  makes no gateway call. 11 assertions in `tests/qq-local.test.ts`; the loopback OneBot
  double gained upload routes. Not yet verified against a real NapCat/LLOneBot gateway.
- **Flow automation engine (2026-12-16).** `flowMetrics()` replaces the hard-coded
  sample numbers with live workspace metrics (`pending_approvals`, `active_tasks`,
  `queued_tasks`, `failed_tasks`, `unread_notifications`, `enabled_flows`);
  `validateFlowStep()` rejects bad/unknown actions before anything is dispatched. The
  tick and “Run now” call one `executeFlow()` engine: `dispatchAgent` materialises a
  real plan/task with its flow intent + `flowId`; `notify` raises a real notification;
  `connectorAction` builds a one-step plan through the ordinary policy dry-run,
  approval/confirm gate, audit and replay pipeline; runs record per-action statuses,
  task ids, reason and error code, apply failure streaks/auto-pause, pause on e-stop,
  and fail on permission drift. The flow wizard gained an agent selector and validated
  JSON parameters for connector actions; sample metrics/default condition/help text use
  the live metric names; the seeded condition flow is now an approval-backlog reminder.
  11 assertions in `tests/flow-engine.test.ts`. Limits: `retryPolicy` is stored/displayed
  but automatic retries are not implemented; connector metrics (e.g. unread mail) are
  absent rather than fabricated; a connector action counts as dispatched once admitted
  to approval/confirm.
- **Durable audit journal (JSONL in the Electron main process, 2026-12-16).**
  `electron/audit-journal.cjs` appends one hashed `AuditEvent` JSON per line to
  `<userData>/audit.jsonl`, re-validating shape + the core hash chain + `seq`/`prevHash`
  in main, deduping idempotent retries, bounding line/event/read sizes, writing complete
  lines with `writeSync`+`fsyncSync` and refusing to reset/truncate a corrupt journal.
  New IPC `omni:audit-read` / `omni:audit-append` (main/mini senders only) + preload +
  bridge; `src/app/audit-journal.ts` provides a single-flight bounded append queue with
  diagnostics and a boot loader that calls `store.adoptAuditJournal()` (adopts only a
  strictly valid journal extending the local chain; never splices). `main.tsx` wires
  the port without blocking first paint; browser preview stays localStorage-only. 34
  assertions in `tests/audit-journal.test.ts` + 4 in `tests/electron-main.test.ts`.
  Limits: localStorage remains the store policy reads; no SQLite; no external
  anchoring; file-only fsync (no directory fsync on Windows); a partial final line is
  reported and never trusted; two windows sharing one profile can diverge (a stale
  chain is rejected, never reset).
- **Session search across messages + batch export (2026-12-16).** New
  `searchSessions()` matches title (localized), message content and attachment names
  with literal case-insensitive matching (no user-built regex; CJK-safe), bounded plain
  snippets and chronological matches; the History page now filters by message content
  with snippets/counts and a query-specific empty state. `buildBatchExport()` produces
  one Markdown document (localized header + existing per-session export) or a JSON
  bundle with metadata-only attachments (no `textPreview`, contents or drafts);
  `exportSessions()` reuses the desktop save dialog / browser download; the History page
  adds row checkboxes, select-all/clear, Markdown/JSON switch and Export-selected with
  toasts. 19 new en/zh keys in `src/features/history/strings.ts`; 13 + 12 + 3 assertions
  in `tests/chat-export.test.ts`, `tests/session-search.test.ts`,
  `tests/history-strings.test.ts`.
- **Third open-source sibling: `omni-connector-contract`.** The connector protocol +
  closed error vocabulary, a validated **Connector Action Manifest** (21 issue codes) and
  TOCTOU **approval fingerprint** helpers (`approvalMatches`, `assertApprovalMatches`)
  are now a standalone Apache-2.0, zero-dependency project with 30 test cases and a
  pre-release `v0.1.0-preview.1`: https://github.com/jiangyilun666/omni-connector-contract.
  The README’s siblings section now lists all three projects (omni-trust,
  omni-model-sign, omni-connector-contract).
- **Suite at the end of this pass:** **933 passing assertions / 5 credential-gated skips
  / 64 test files** (62 files green, 2 skipped), plus flow/QQ/audit/search suites listed
  above; `pnpm verify` components (typecheck, docs, machines, build) green.
- **Flow retry/backoff (2026-12-16, second pass).** `Flow` gained `retryAt` /
  `retryAttempt`; `shouldFire()` returns `'retry'` when a scheduled retry is due and
  `executeFlow()` schedules one attempt at `now + intervalMinutes` (clamped 1 min–24 h)
  after a failed run while retries for that failure episode remain. Success, e-stop,
  auto-pause or exhaustion clears the timer; enabling/resuming resets the episode.
  Run records carry `reason: 'retry'` and `retryAt`; FlowDetail shows the next retry
  time, run reason and error code (4 new i18n keys); 3 checks in
  `tests/flow-engine.test.ts`. Limits: tick-driven; `attempts` is per failure episode;
  no flow editing UI.
- **“Repeated work → propose automation” (2026-12-16, second pass).**
  `src/core/engine/flow-suggestions.ts` (`suggestAutomations`) groups **succeeded,
  human-started** tasks in the last 30 days over a conservative 8-intent allowlist
  (inbox/PR/issue triage, weekly report, Notion sync, backup, cleanup, research), per intent+agent, threshold 3; tasks generated by a flow
  (`flowId`) are excluded and any flow covering an intent (even a disabled draft)
  suppresses the suggestion. Store adds `flowSuggestions()` and
  `createFlowFromSuggestion()` — creates a **disabled** draft flow (weekdays 09:00,
  one dispatchAgent step, current permission snapshot, retryPolicy 2×10m) and audits
  `flow.create`; it refuses unknown/offline agents, unknown intents and duplicates.
  FlowsPage shows a “Suggested automations” card with repeat counts and “Create draft
  flow” (selects the new draft) above the list; 5 new i18n keys. 5 checks in
  `tests/flow-suggestions.test.ts`. Nothing is auto-enabled; only the conservative
  intent list is considered.
- **Local attachment restart recovery (2026-12-16, second pass).**
  `LocalAttachmentMeta` records `sha256` (computed from decoded bytes with the core
  SHA-256); `LocalAttachmentRegistry.restore(meta, input)` accepts bytes only when
  name, MIME, kind, size and the recorded SHA-256 match (new `ATT_HASH_MISMATCH` error
  + en/zh copy; legacy meta without a digest must still match name/MIME/kind/size and
  gains the digest on restore). Store adds `localAttachmentAvailable()`,
  `missingLocalAttachmentsForTask()` (active/pending/failed tasks, unfinished steps
  only) and `reattachLocalAttachment()` (audits `attachment.restore` metadata-only).
  TaskDetailPage shows a warn panel listing missing files with **Re-attach file**
  buttons; a correct file restores the bytes and auto-retries a failed task (a
  high-risk step still asks for a fresh approval), a different file is rejected with a
  localized message. Bytes remain memory-only and are freed after the send attempt.
  4 checks in `tests/local-attachment-recovery.test.ts`; the shared `fileToBase64`
  helper moved to `src/app/file-read.ts`.
- **Real OneBot 11 gateway verification harness (2026-12-16, second pass).** New
  env-gated `tests/e2e-onebot.test.ts` + `pnpm test:e2e:onebot` (also in `test:e2e`):
  read-only phase verifies `get_login_info` and friend/group list resolution
  (`ONEBOT_BASE_URL`, optional token/name env vars; unknown-name probes must return
  `CONN_NOT_FOUND`); opt-in send phase requires `ONEBOT_TEST_FRIEND_ID` **and**
  `ONEBOT_E2E_SEND=1` and sends a real base64 image segment plus a real
  `upload_private_file` base64 file with caption; token leakage is asserted against
  all outputs. `docs/ONEBOT-VERIFICATION.md` records what the loopback double proves,
  the local gateway-port probe result (none found here), the one-command real run,
  expected gateway differences/troubleshooting, and the rule that evidence is only
  added after an actual run. **The real-gateway run was NOT executed here** (no
  NapCat/LLOneBot gateway or QQ account); the 5 tests skip without env vars and no
  evidence is fabricated. The adapter still speaks the documented OneBot 11 HTTP API
  (plus NapCat/LLOneBot `upload_private_file`/`upload_group_file`); compatibility
  depends on gateway version/config (e.g. whether `base64://` media/file upload is
  enabled).
- **Fifth open-source sibling: `omni-guard`.** https://github.com/jiangyilun666/omni-guard
  — a zero-dependency, framework-agnostic drop-in trust guard for AI tool calls:
  declare an action catalog, wrap existing tool handlers and get a fixed-order guard
  (e-stop → red lines → egress/connection → permission → auto-approval rules → risk;
  unknown actions default to high-risk/irreversible and need approval, while e-stop,
  red lines, permissions, connection and egress can hard-block),
  dry-run preview, approval bound to a canonical parameter fingerprint (approve /
  deny / execute with expiry, single-use and TOCTOU re-check), a hash-chained masked
  audit and small tool-dispatch helpers for OpenAI/Anthropic/MCP-style tool calls.
  Apache-2.0, TypeScript native on Node ≥ 22.18/24, **39 test cases** (`node --test`),
  README + SPEC + SECURITY + CI, public repo with a pre-release. Adapted from Omni's Trust OS and positioned as a
  patch most products can adopt without rewriting their agent stack.
- **Sixth open-source sibling: `omni-receipt`.** https://github.com/jiangyilun666/omni-receipt
  — portable, dual-signed **Agent Action Receipts** (an open proposed primitive for
  accountable AI delegation): a JSON receipt binds actor + action + resource + params
  fingerprint, policy/risk, outcome, an optional **approval attestation** countersigned
  by the approver over the exact parameters (expiry + `approvedAt ≤ executedAt`), an
  optional audit anchor, and an issuer ECDSA P-256/SHA-256 signature; receipts link
  into a verifiable chain (`chainId`/`seq`/`prevReceipt`); verification returns
  structured checks and never throws; WebCrypto + JWK so it runs in browsers and on
  Node 24. Apache-2.0, zero dependencies, **37 test cases** (`node --test`), README +
  SPEC + SECURITY + CI, public repo with a pre-release. Threat model is explicit: a receipt proves a key holder signed a
  claim — not that the action was safe; no identity/KYC, revocation or transparency log
  yet.
- **Suite at the end of this pass:** **945 passing assertions / 10 credential-gated
  skips / 67 test files** (64 files green, 3 skipped).
- **Flow duplicate + honest Run-now feedback (2026-12-16, third pass).**
  `store.duplicateFlow()` creates a disabled copy (`name (copy)`, cloned
  trigger/actions with fresh step ids, copied permissions/retry policy, no history,
  failure streak, auto-pause state or timers) and audits `flow.create`; both FlowRow
  and FlowDetail offer **Duplicate**, and selecting the copy happens in FlowsPage.
  `store.runFlowNow()` now returns the recorded result (`success`/`failed`/`paused`)
  or `null`, and FlowsPage picks its toast from that result instead of always
  reporting success (new en/zh keys for failed/paused/duplicate/copy suffix).
  2 new checks in `tests/flow-engine.test.ts`. Still no full flow-editing UI beyond
  duplicate.
- **Suite after the third pass:** **947 passing assertions / 10 credential-gated
  skips / 67 test files** (64 files green, 3 skipped).
- **`omni-receipt` 0.2.0 — framework/rules milestone for the Agent Action Receipts
  track (format v1 frozen).** Added **80 conformance vector cases** with test-only
  fixed keys and cumulative L1–L5 levels (`vectors/receipt-v1/`), a browser-safe
  conformance runner + CLI `conformance` (80/80), draft-2020-12 JSON Schemas for
  receipt/approval/bundle, **portable proof bundles** (embedded keys self-declared;
  `trusted` only with caller-pinned issuer/approver keys; arbitrary keyId labels are
  not trust anchors; private key material rejected), a **reference CLI** (`keygen`,
  `verify`, `verify-chain`, `verify-bundle`, `inspect`, `digest`, `conformance`;
  exit codes 0/1/2; never prints private keys; no issuing commands), **replay /
  freshness helpers** (`createReplayGuard`, `checkFreshness`/`isFresh`, documented as
  verifier policy), and `GOVERNANCE.md` / `CONTRIBUTING.md` / `ROADMAP.md` /
  `CHANGELOG.md` / vectors README. Fixed two real 0.1.0 bugs: chain-level option
  errors reported `index: 0` instead of `-1`; receipt hashing unwrapped a signed body
  that legitimately carried extra `body`/`signature`-named members (now hashes the
  complete body via `receiptBodyDigest`; wire format unchanged, regression vectors
  added). **76 tests** pass, strict tsc clean; pre-release `v0.2.0-preview.1`.
  Limits: still a proposed primitive (no independent implementation/audit/pilots,
  not a standard); no key discovery/rotation/revocation, transparency/anchoring
  protocol, trusted timestamps, privacy-preserving fingerprints, multi-approver/
  threshold or delegation; schemas are structural only; replay guard process-local
  by default; bundles verify with embedded keys (pins establish trust).
- **Suite after the fourth pass:** **947 passing assertions / 10 credential-gated
  skips / 67 test files** (64 files green, 3 skipped) — Omni itself unchanged in
  this sub-pass.
- **Flow editing UI (2026-12-16, fifth pass).** `store.updateFlow(flowId, patch)`
  validates (unknown flow, blank name, malformed schedule/condition/connector,
  empty/malformed actions, bad snapshot → `false` with no audit), deep-clones
  actions/params (fresh ids for new actions), refreshes the permission snapshot when
  provided, keeps runs/lastRun/permissionInherit/retryPolicy/descriptionKey, and
  **always saves a disabled draft for review** (clears nextRun/retryAt/retryAttempt/
  failureStreak/autoPauseReason) with audit `flow.update` (`{ name, actions: n }`).
  FlowWizard gained `editing?: Flow | null`: fields (including connector params JSON)
  are prefilled, edit mode shows its own title/save button/review note, state resets
  on `[open, editingId]`, and the create path is unchanged. FlowRow ⋯ menu and
  FlowDetail offer **Edit**; FlowsPage keeps `editingId` and selects the saved flow;
  new en/zh keys (`flows.edit`, `flows.editTitle`, `flows.saveChanges`,
  `flows.updated`, `flows.updateFailed`, `flows.editReviewNote`). 6 checks in
  `tests/flow-edit.test.ts`. Limits: no in-place editing of an enabled flow; no
  automated DOM click-through of the wizard.
- **Task export includes task-scoped approvals (2026-12-16, fifth pass).**
  `src/core/tasks/task-export.ts` (`buildTaskExport`) emits
  `{ schema:'omni.task.v1', exportedAt, task, approvals: only this task's, audit }`;
  TaskDetailPage now uses it. 2 checks in `tests/task-export.test.ts`. This is the
  input contract for `omni-receipt from-omni-task`; Omni itself still does not sign at
  action/approval time.
- **`omni-receipt` 0.3.0 — cross-implementation evidence, signed checkpoints and an
  Omni bridge.** Added an **independent Node/OpenSSL verifier** (own canonical JSON,
  SHA-256 and ECDSA path via `node:crypto`) that also passes all **80** conformance
  vectors (tests compare both implementations case-by-case; CLI
  `conformance --implementation reference|openssl`); **signed chain checkpoints**
  (`createChainCheckpoint`/`verifyChainCheckpoint`/`verifyChainAgainstCheckpoint`,
  checkpointVersion 1, ES256 over a domain-separated digest, pinned signer key
  required, detects truncation/fork/behind/mismatch, optional `maxAgeMs`, schema +
  10 tests; a trusted checkpoint needs a trusted channel — no transparency log);
  **Omni task-export bridge** (`src/omni-task.ts` + CLI `from-omni-task`): maps
  settled steps (done/failed/skipped) to chained format-v1 receipts and co-signs
  approval attestations from approved records (derived expiry
  `max(approvedAt+1h, startedAt+1h)`, signed caveat note; Omni did not sign at action
  time and the bridge does not verify Omni's audit chain); tolerant of missing
  approvals/audit; 11 tests incl. CLI e2e and no-private-key-leak checks; 4 JSON
  Schemas. **102 tests** pass, strict tsc clean; format v1 unchanged; pre-release
  `v0.3.0-preview.1`. Honest: same-author cross-crypto-stack evidence, not a
  third-party implementation/audit; still not a standard.
- **Suite after the fifth pass:** **955 passing assertions / 10 credential-gated
  skips / 69 test files** (66 files green, 3 skipped).
- **Weekly work review in chat (2026-12-16, sixth pass).** New
  `src/core/chat/review.ts` (`buildWeeklyReview`) computes a grounded, local review
  of the **last 7 days** from live state: completed/failed/cancelled tasks, open and
  awaiting-input tasks, per-employee output, approvals decided/pending, automation
  runs and enabled/auto-paused flows, repeat-work suggestions (existing conservative
  rule, 7-day window, threshold 3) and a prioritized next step. The router adds
  `{kind:'review'}` with Chinese/English phrases, guarded so “write/generate a
  weekly summary/report” remains real work; `store.reviewAnswer()` returns a notice
  with plain text, action chips (approvals/tasks/flows/backup), pending approval ids
  and failed/open task ids. 12 new `chat.review.*` en/zh keys plus the `chat.anchorReview` empty-state chip (shown as “Weekly review”); 4 checks in `tests/weekly-review.test.ts`. Deterministic and local — no LLM narrative, no
  performance scoring; “本周” means a rolling 7-day window. Real-browser probe
  confirmed the reply and chips with 0 console errors.
- **Flow templates (2026-12-16, sixth pass).** `src/features/flows/templates.ts`
  provides four one-click starting points for the new-flow wizard — Morning inbox
  brief, Weekly report, Approval reminder, Workspace backup — that only prefill the
  editable draft (name, trigger, actions; first available employee for agent steps).
  Permissions, dry-run, review and disabled-by-default saving are unchanged. 8 new
  en/zh keys; 2 checks in `tests/flow-templates.test.ts`; real-browser probe filled
  the Weekly report template (custom cron `0 18 * * 5`) with 0 console errors.
- **`omni-receipt` 0.4.0 — lifecycle & anchoring conformance (2026-12-16, sixth
  pass).** Added a **checkpoint-v1 conformance suite** (**50 cases / 34 fixtures**,
  test-only keys, valid/tamper/pin/freshness/issuance/truncation/fork/chain-mismatch/
  malformed), `runCheckpointConformanceVectors`/`runAllConformanceSuites`, CLI
  `conformance --suite receipt-v1|checkpoint-v1|all`, and an independent Node/OpenSSL
  checkpoint implementation — **both implementation paths pass 80 receipt-v1 + 50
  checkpoint-v1 = 130 cases** (compared case-by-case). Added **signed key-rotation
  statements** (old key endorses a new key; `resolveRotatedKey` walks from a pinned
  root; rejects cycles/branches/gaps/not-yet-effective; does not revoke or rewrite),
  **signed revocation lists** (receipt/approval/key entries; pinned revoker key;
  `nextUpdateAt`/`maxAgeMs` freshness; no online status/transparency log — stale
  lists are a risk), and CLI lifecycle/anchoring commands (`checkpoint create`,
  `verify-checkpoint`, `verify-chain/verify-bundle --checkpoint --checkpoint-key`,
  `rotation create`, `verify-rotation`, `revocation create`, `verify-revocation`,
  `check-revocation`; private keys never printed, rejected in public positions).
  **6 JSON Schemas**; **144 tests** pass, strict tsc clean; format v1 frozen;
  pre-release `v0.4.0-preview.1`. Limits: same-author cross-crypto-stack evidence
  only (no third-party implementation/audit/pilots, not a standard); checkpoint
  vectors are cross-checked by both implementations, but **rotation and revocation
  are reference-only in 0.4.0 (no conformance vectors or independent implementation
  yet)**; rotation cannot
  prove the old key was uncompromised; revocation needs a trusted current list and
  pinned revoker keys; freshness policy is the verifier's job; no key discovery,
  transparency log/witnesses, trusted timestamps, threshold approvals or
  privacy-preserving fingerprints.
- **Suite after the sixth pass:** **961 passing assertions / 10 credential-gated
  skips / 71 test files** (68 files green, 3 skipped) — Omni suite unchanged by the
  omni-receipt 0.4 sub-pass.

## Simulated

Each of these says so in the UI; none is presented as real work.

- **The deterministic planner** is the default and the fallback. It is keyword
  scoring, not a language model, and it cannot invent an action outside the closed
  catalogue.
- **Connector calls for Gmail, Notion and Gitea** are simulated stand-ins with
  realistic fixtures. GitHub is the only real connector, and without a sealed
  token it falls back to the simulator with an audit note.
- **OAuth redirects** do not open a real browser from the app; the PKCE primitives
  are real and tested, but the end-to-end browser round-trip is not wired.
- **Model download, hash verification and the file picker** for imported models
  are simulated. Verification states are real in the data model
  (`signature_failed` is un-loadable and shown in red); the download is not.
- **Cost ledger figures**, including "saved hours", are estimates with their
  formulas shown, kept visually separate from measured numbers. A configured
  model's token counts are real, but its price is not tracked (recorded as 0).
- **Hardware detection**: core count is really detected; GPU/RAM/VRAM are sample
  values labelled "sample".
- **System notifications** are an in-app notification centre only; **OS permission
  prompts** for screen/clipboard do not exist (the switches and copy do).
- **The screenshot/QA tooling** drives the real renderer, but it is a development
  tool and is not shipped.

- **First run.** A brand beat (the mark flies in, brakes, springs back 2px — measured
  frame by frame in `docs/shots/motion/`), then a full-screen language choice, then three
  paced beats: what Omni is, what it can do, and how you want it to work. The flow can be
  skipped at any point and can never trap you: `onboarded` is written the moment it mounts,
  so a crash or a hard kill still lands the next launch in a working workspace. Keyboard
  only: focus lands on each beat's primary action, Enter advances, Esc leaves.
- **Two workspace modes.** `standard` (talk, approve, see the result) and `pro` (adds
  Flows, observability, shared memory, skills, the credential vault, backups). Navigation
  items declare which mode they belong to and an architecture test fails if one does not.
- **A capability card that follows the workspace.** "What can you do?" answers with at most
  four real actions, at most one of each kind, filtered by which connections are actually
  usable — revoke a credential and its row disappears.
- **A conversation that does not fight the reader.** Scroll position is kept unless you are
  at the bottom (with a "jump to latest" affordance), consecutive messages group, greetings
  and capability questions are answered instead of being turned into blocked tasks, and the
  local planning/answering capabilities are implicitly allowed.
- **Measured, not asserted.** An axe-core audit over all 18 routes (0 violations), a
  data-volume pressure test (502 tasks / 2 009 audit events → 2.0 MB of `localStorage`,
  39.6 % of quota; the audit log, not the task list, is what will hit the limit first), and
  frame-accurate motion evidence generated by `pnpm motion:capture`.


### Polish pass — fixes from the installed desktop app (2026-12-14)

- **Chat.** Voice input is now real: Web Speech API with interim results inserted at the
  caret, and explicit errors (no speech service, permission denied, network) instead of a
  silent recording state. Typing `@` opens an employee picker above the composer, the same
  width as the composer, with ↑/↓/Enter/Esc and each row's real abilities; picking inserts
  `@Name` and assigns the employee. The hero mark is the Omni brand mark. Greetings,
  "what can you do", "who are you", "what time is it" and "what's the date" are answered
  directly (the clock and date are the real local ones) and never create a task.
- **Desktop shell.** Tray now has a real icon (32 px tray + 256 px window icon generated
  from the brand mark). `omni:window` is sender-aware, so the mini window's pin, minimise,
  close and expand act on the mini — never on the main window; the mini title bar is
  draggable. Opening the mini no longer flips the main renderer into the mini state (which
  blanked it). Tray → Quit always shows the main window first, "Open Omni" works, and a
  second Quit after cancelling works again. The main window is created visible so the
  splash is actually seen from the first frame. Ctrl/⌘+N now does what the sidebar has
  always advertised: a new chat.
- **First run.** The splash is a fuller brand beat — the mark flies in, settles with a 2 px
  spring, the ring draws with a single light sweep, satellites pop in, the wordmark rises
  letter by letter with a hairline under it, and it leaves on its own after ~1.25 s (no
  skip hint, no progress bar, 5 s safety fallback).
- **Remember where you left off.** The app reopens the page you were on when you last
  quit (`Settings → Workspace → Remember the last page`, on by default). Detail pages fall
  back to their list; turning the switch off reveals the Startup page selector, which now
  actually works. The mini window can no longer overwrite the saved route.
- **Tray status.** The tray tooltip shows what is running — `Omni — 2 tasks running`,
  `Omni — 1 task running`, or plain `Omni` when idle.
- **Conversation as a console (stage 1).** Messages are routed into small-talk answers,
  a 35-topic product-help index, status queries read from real state, honest "this needs
  a model" answers, clarification chips for ambiguous requests, and contextual
  stop/continue/retry with an explicit target echo — only work orders reach the planner.
  Replies can carry actions (safe commands, in-conversation drawer panels, routes,
  external links), inline approval cards (explicit clicks only — "好的" never approves)
  and task cards. The drawer reuses the real pages (settings section, task detail, task
  list, approvals, credentials) and the mini window hands off to the main window. The
  screenshot button is honest now: disabled with an explanation until desktop capture
  exists.
- **Conversation console hardening.** The in-conversation drawer no longer covers modals
  opened from it (the connect wizard is clickable; Esc closes the modal first). Chat
  actions are allowlisted (approval/delete/revoke/authorise ids are never commands;
  panels/settings/routes are enumerated; external links must be https; `send` only
  re-routes text through the planner). Approval cards are risk-gated: inline only for
  low/medium reversible approvals in the main window, read-only for high-risk /
  irreversible / compensable and red-line, never inline in the mini window. Retry
  re-runs the policy kernel instead of reusing consent. Status answers leak no
  credential refs, secrets or memory content. Model settings gained one-click presets
  for DeepSeek, Moonshot (Kimi), Qwen (DashScope), SiliconFlow, OpenAI and Ollama.
- **Clarification and executor (stage 2).** Tasks can wait for the user's answer:
  `awaitingInput` in the task machine (RFC-005), a visible ClarifyCard with option
  chips and free text in the main and mini windows, Q&A written to the transcript and
  audit, re-planning with the answer appended, e-stop freeze/resume preserving the
  questions. The planner may ask deterministic questions for vague requests or
  model-generated questions. The composer now shows the session's executor (Automatic or
  a named employee), automatic selection picks the employee whose own permissions cover
  the request, and a missing grant is caught before sending with a one-click switch to
  an employee who can do it.
- **Conversation polish and localized tray (stage 3).** Wider conversation column,
  roomier typography, softer user bubble, hover-only message actions, a slowly
  breathing brand mark with a faint ambient glow on the empty state, subtle chip/button
  lifts and a running-step pulse — all reduced-motion aware. The tray menu and tooltip
  follow the interface language (English / 简体中文) through a validated `omni:locale`
  IPC. Fixed two axe findings on Observability (event-row accessible name now includes
  the visible text; low-risk chip contrast).
- **Ordinary-user pass.** Model settings now show only provider preset, API key and
  test/save, with endpoint/model/protocol behind an advanced disclosure. Employee roles,
  @-mention summaries, referenced skill names and seeded conversation titles are
  localized in Chinese. The chat home gained a category-chip row above the composer, a
  one-line subtitle, and a 新人须知 chip that answers with a structured must-know
  briefing card.
- **Deepening pass.** Model settings gained a prominent 本机规划（离线） / 接入模型服务
  switch; choosing a model prefills DeepSeek so only the API key is left. Onboarding's
  last beat links to the simplified model setup. Seeded demo names (user title, task
  titles, flow names) are localized in the Chinese interface through a shared
  `seedLabel` mapping; user-written names are untouched.
- **Model answers and Chinese label sweep.** Knowledge questions can be answered by the
  configured model provider (free-form answer, in-place thinking placeholder, honest
  fallback; text only, never actions). Employee roles, skill labels, connector names,
  seeded session titles, credential types and backup scope are localized across all
  employee/task/approval/observability/settings surfaces.
- **Real GitHub connection.** The GitHub connect wizard now asks for a personal access
  token, verifies it against `GET /user`, seals it in the keychain and uses it for real
  connector calls (a task's PR review hits `api.github.com` with the bearer token instead
  of the simulator). Invalid tokens are rejected with a clear message and never stored;
  revoking forgets the sealed value. Demo credentials (seeds, simulated services) carry
  a visible 演示/Demo badge and notice.
- **Local models only + real signing.** The external model-provider entry is removed
  (paused): Settings → Models lists the four local models only, and no external model is
  called. Model files can be signed/verified for real (`tools/sign-model.mjs`,
  `electron/model-trust.cjs`, WebCrypto mirror, `omni:model-verify`): per-model verify,
  import from a real local file, unverified models load only after explicit confirmation,
  failed signatures are never loadable and can be removed. Chat can open WeChat / QQ via
  whitelisted desktop protocols; sending messages is not implemented and says so.
- **QQ connector and approval execution fix.** QQ can be connected through a local
  OneBot 11 gateway (NapCat / LLOneBot): real verification, optional token sealed in the
  vault, friend lookup by name/remark/number and private-message sending, with a
  high-risk approval before anything is sent. “给张三发 QQ 消息：…” carries the
  recipient and text from the prompt into the dry run and approval. Fixed a serious bug
  where an approved step was marked done without being executed; approved steps now run
  through the connector after the policy re-check. Off-state employee chips meet
  contrast requirements. A real connection whose token disappears now fails the step
  honestly instead of silently falling back to the simulator.
- **QQ command safety.** Partial QQ commands (“给张三发 QQ 消息” / “发 QQ 消息：…”)
  now ask for the missing recipient or message instead of falling back to template
  defaults; the dry run and approval show the message content alongside the recipient.
- **QQ group messages.** “在 QQ 群 摸鱼群 发 QQ 消息：…” (and “在摸鱼群发消息：…”,
  “send QQ group 项目组: …”) are resolved through `get_group_list` and sent with
  `send_group_msg` after approval; missing group names are asked via ClarifyCard, and
  numeric group ids work directly.
- **Notion real connector.** Notion can be connected with a real integration token,
  verified against `api.notion.com`, sealed in the vault, and used for real page reads,
  page creation (in a database found by name) and block appends after the normal
  confirm/approval gates.
- **Approval deep links fixed.** Navigating from a chat plan/approval card to the
  approvals centre now selects the linked approval instead of the first pending one —
  approving can no longer hit the wrong item. In-chat approval card buttons pass their
  approval id into the drawer as well.
- **WeChat draft helper.** “给张经理发微信消息：今晚聚餐” copies the exact text to the
  clipboard and opens WeChat for you to pick the contact and press send; Omni never
  claims it sent, and missing recipient/text is asked via ClarifyCard. New bounded
  clipboard-write IPC; local low-risk actions `wechat.draft` / `wechat.open`.
- **UI sweep fixes.** First-run language step showed raw translation keys
  (`locale.chooseEnglish`/`locale.chooseChinese`) — strings added, plus a test that every
  literal translation key used in the source exists in both locales. Dark-theme text
  buttons meet contrast (`.btn--text` → `--accent-ink`; dark axe clean). Search now
  matches and displays the localized titles/roles/skill names users actually see, so
  Chinese queries like “收件箱” return results.
- **Real model download.** The “下载” button on standard/large models opens a dialog for an
  https model-file URL and an optional SHA-256. The Electron main process streams to
  `~/Omni/models` (no overwrite, 100 GB cap, redirects re-validated, hash checked while
  streaming; mismatch discards the file) and the model entry switches to
  `hash_verified`/`unverified` accordingly. Preview states honestly that it needs the
  desktop app. New `omni:model-download` IPC and `model-download.cjs`.
- **QQ images.** “给张三发 QQ 图片：https://…” / group form / optional “并说：配文” send
  OneBot 11 image segments over the real gateway (image URL only; same approval and
  policy path as QQ text, ClarifyCard for missing URL/recipient).
- **Real encrypted backups.** “Back up now” asks for a passphrase and seals a real
  workspace snapshot (AES-256-GCM, PBKDF2-SHA256; no credential tokens inside); Restore
  prompts for the passphrase, verifies the snapshot shape and audit chain, then replaces
  the workspace while keeping the backup list. Wrong passphrase/tampered blob leave the
  workspace untouched; demo backups without data are gone/disabled honestly.
- **Smarter on-device answers.** The assistant now answers “今日简报 / 工作概览”,
  “下一步该做什么”, “为什么需要审批 / 为什么这条消息没发出去 / 这个任务怎么样了” and
  “找一下收件箱” from real workspace state — with action chips, inline approval/task cards
  and honest explanations (policy block codes, waiting questions). Capabilities replies
  include live state. No model required; no fake actions.
- **Chat memory commands.** “记住：…” writes a real shared memory (audited, no task;
  duplicates/empty/too-long handled), “还记得关于…吗 / do you remember about …” recalls
  matches with sources, and “你记得什么” lists the top entries instead of just a count.
- **Durability.** Damaged saved workspaces are recovered or repaired (readable data kept,
  unreadable copy preserved, honest boot banner) instead of crashing or silently resetting;
  a malformed audit trail reports `ok: false`. The shell now has an outer error boundary
  with a calm fallback and “back to chat”, and the page-level error boundary asks for
  confirmation before resetting the workspace.
- **GitHub issues in chat.** “给 acme/omni-web 提个 issue：标题 / 正文” creates a real GitHub
  issue (`issue.create`, medium risk → confirm + approval; missing repo/title asked),
  “看看 acme/omni-web 的 issue” lists real open issues. Demo credentials now really fall
  back to the offline simulator with a marked `simulated: true` output instead of failing
  after a second adapter call.
- **GitHub issue threads in chat.** “给 acme/omni-web 的 issue 71 评论：…” comments on an
  issue and “关闭 acme/omni-web 的 issue 71” closes it (optional 原因：not_planned) — real
  connector calls behind confirmation + approval, ClarifyCard for missing repo/number/text,
  structural intent patterns so triage/review/create/list routing stays intact.
- **Briefing card & issue labels.** “今日简报” renders as a structured card (five live
  rows with tone dots + suggested next) while keeping its plain text; “给 X 的 issue 71
  加标签 bug, p1” applies real labels through `issue.label` with ClarifyCard for missing
  repo/number/labels.
- **Export conversation.** The chat footer’s “导出对话 / Export” writes a real Markdown
  transcript (messages, tasks with step states, approvals; localized, size-bounded) —
  native save dialog on desktop (`omni:save-text-file`), real browser download in preview.
- **Compound commands.** “先 A，然后 B” (2–3 complete intents, Chinese/English connectors)
  becomes one task whose plan concatenates both actions’ steps with per-segment
  parameters, the usual confirm/approval gates (including two sequential QQ approvals),
  and a composed task title. Ambiguous splits (message bodies, incomplete segments)
  stay single intents.
- **Follow-ups & storage warning.** “它呢 / 那这个呢 / what about it?” resolves the last
  referenced task or approval and reuses the grounded explanation; a failed local-storage
  write now shows a persistent banner (kept in memory only) that clears once writes work.
- **Workflow shortcuts & digest actions.** Save any sentence (compound included) as a
  one-click shortcut from the composer bar/manager or “保存为快捷指令 名称：指令”; running
  it uses the same router/planner/policy/approvals as typing it. Briefing rows now carry
  inline “展开任务 / 处理待审批 / 去连接 / 做备份” actions that open the real panel.
- **Shortcut upgrade.** `{编号}` placeholders prompt for values at run time (nothing is
  sent while unfilled), shortcuts can be edited/renamed and reordered in the manager, and
  any user message has a one-click “存为快捷指令” action that opens the manager prefilled.
- **More Notion work.** “搜索 Notion：…” searches pages/databases (`notion.search`,
  `POST /v1/search`) and “看看 Notion 数据库 Weekly 里的记录” reads database rows with
  property summaries (`notion.query`, `POST /v1/databases/:id/query`); both low-risk reads
  with ClarifyCard for missing text/database, real-token tests, and demo simulation.
- **Merge pull requests.** “合并 acme/omni-web 的 PR 73” (optional “用 squash”) calls the
  real `PUT /repos/:repo/pulls/:n/merge` behind the high-risk approval gate; missing PR
  number/repo is asked, 405 not-mergeable fails honestly, and Clara-style clarify flows
  rebuild the command from your answer.
- **Gitea (self-hosted).** Real connector (`repo.read` / `issue.list` / `issue.create` /
  `issue.comment` / `issue.close`) + real PAT connection in the credentials wizard (was a
  fake demo path); chat can list and close Gitea issues, asking for repo/number when
  missing.
- **Native OS notifications.** New desktop banners for approvals/done/failures via
  bounded `omni:notify` (Electron `Notification`, unsupported-safe), localized like the
  panel, forwarded only for newly raised notifications (no history replay), respecting
  the switch, DND and quiet hours (incl. overnight ranges).
- **Open-source siblings extracted from Omni.** `omni-trust` (policy gate, risk
  catalogue, auto-approval rule restrictions, 8 red lines, two-class SSRF URL policy,
  path guard, hash-chained masked audit, AES-256-GCM vault; 11 test cases / 119
  assertion calls) and `omni-model-sign` (ECDSA P-256 provenance signatures for local
  model files with a CLI/library; 4 test cases) are now standalone zero-dependency
  TypeScript projects under Apache-2.0, linked from the README.
- **Task timeline replay.** Each task detail page has a read-only “回放 / Replay” modal that
  walks stored events one at a time (created → plan → clarifications → approvals → steps
  → outcome) with play/pause/next/restart controls, progress bar, current-event card and
  clickable event list; seeded/imported history is filled from step/approval timestamps.
- **Layout & content.** Collapsed sidebar shows icons only again (labels are `display:
  none`, not a 36 px box). Segmented controls never wrap their label into a column.
  Settings: the capsule section is gone — it is just "Mini window" now, the sub-nav stays a
  sticky column at every width, toggle rows print their label once, and the models /
  backups / network-exits tables became readable entry cards. Skills market: built-in
  skills speak Chinese and every card opens a keyboard-accessible detail view. Employees
  show what they can actually do — derived from their granted actions, skills and
  connectors, with "Not connected" flagged in words.

## Unverified

Stated plainly, because a trust-first product's credibility depends on it.

- **No live model endpoint has ever been contacted.** The adapters are proven
  against a local socket that speaks both protocols (75 assertions: frame
  splitting, heartbeats, usage, aborts, 401/403/404/429/500, retry-after,
  truncated streams, key never echoed). `pnpm test:e2e:model` runs the whole loop
  against a real endpoint in one command, but could not be executed here: there is
  no Ollama and no model server in this environment.
- **No live GitHub / Gitea / Notion / OneBot call has been made** in this
  environment. Their protocol behaviour is tested against loopback API doubles
  (GitHub, Gitea, Notion and OneBot suites), plus OAuth PKCE tests. `pnpm
  test:e2e:github` (read-only PAT) exists for the credentialed run; it was not
  possible here. In particular, QQ **local file uploads**
  (`upload_private_file`/`upload_group_file`) and base64 image segments were only
  exercised against the loopback OneBot double, not a real NapCat/LLOneBot gateway; a
  probe of common local gateway ports found no listener and no QQ account was
  available, so the new **real-gateway run was NOT executed** — the env-gated harness
  (`pnpm test:e2e:onebot`, read-only by default) and `docs/ONEBOT-VERIFICATION.md`
  exist so a maintainer can run it and record the output.
- **Electron was verified on one host only**: Windows 11, Electron 33.4.11, a
  single 1920×1080 display at 125 % scaling. macOS and Linux targets are
  configured but have never been built or run. Four checklist rows are
  NOT-VERIFIABLE on that host: a physical global-hotkey press, multi-display
  behaviour, the autostart registry write (the code path is unit-tested), and the
  real OS-notification banner. Desktop notifications were added after that run
  (`omni:notify`, covered by mock-Electron/IPC tests); a real banner has not been
  visually verified here.
- **No signed installer exists.** No code-signing certificates are available here;
  `electron-builder.yml` carries the signing/notarisation hooks but no signed
  build, and `publish: null` means no update feed.
- **CI runs on every push.** Runs #1–#2 were red for three reasons only: gitleaks
  flagged two cron-preset expressions in `src/core/engine/cron.ts` and the
  deliberately public development signing key; the accessibility job lacked a
  Playwright install. Both were fixed in public commits (`42baa59`, `9e3597a`);
  run #3 was the first fully green run on all four jobs (`verify`, `e2e`,
  `accessibility`, `secret scanning`). Later runs are visible on the repository’s
  Actions page; live-credentialed e2e runs remain unexecuted (see above).
- **Automated accessibility audit done, manual assistive-tech testing not done.**
  `pnpm a11y` (axe-core, WCAG 2.1 A/AA) over the 18 production routes reports
  **0 violations** (the first pass found 40 issues in 3 rules, all fixed). This is a
  semantic scan, not a substitute for manual screen-reader testing.
- **Capsule removal documentation has one tracked remainder.** RFC-004 is accepted
  and implemented in code/tests; folding its paste-ready blocks into
  `docs/spec/OMNI-V1.md` is still tracked in `docs/RELEASE-GATES.md` (row 24), and
  11 state-machine extensions (RFC-003) await the PRD merge.

## Known limitations

- **Alpha, small team.** No support SLA, no security team/on-call, no bug bounty.
  Reports are answered best-effort (see `SECURITY.md`).
- **11 state-machine extensions are pending a PRD merge** (RFC-003). Each is
  declared with a reason and an amendment reference, and the drift test fails on
  any undeclared edge; the count reaches zero when the documentation merge lands.
- **One accent colour token per theme** (RFC-002). Applying an accent that fails AA
  in the *other* theme is allowed with an explicit warning; the proper two-token
  design is a V1.1 data-model change.
- **Persistence: localStorage + an append-only JSONL audit journal.** The store
  still persists the workspace and policy reads in `localStorage`; Electron 33
  bundles Node 20.18, so `node:sqlite` (Node ≥ 22.5) is unavailable in the main
  process without an ABI rebuild, and SQLite is still not used. The audit chain is
  now also copied to an append-only, hash-validated, per-line-fsynced
  `userData/audit.jsonl` (see Implemented), reconciled at boot without splicing a
  divergent chain. Limits: localStorage remains authoritative for policy; no
  external anchoring; file-only fsync (no directory fsync on Windows); a partial
  final line is reported and never trusted; two windows sharing a profile can
  diverge (a stale chain is rejected, never reset).
- **No auto-updater; no clipboard/screen permission flows.** OS notifications are
  implemented (desktop via `omni:notify`; in-app always). Update channels and
  signing are configured but there is no updater client.
- **Connectors:** GitHub, Gitea, Notion and QQ (OneBot 11) are real connectors in
  this build; Gmail is demo-only; WeChat is a draft helper and never sends; QQ can
  now send **local** images/files attached in the composer (images ≤5 MB,
  files ≤8 MB), but attachment bytes live only in memory — after a restart the task
  detail shows **Re-attach file** (same name/MIME/kind/size/SHA-256 required); without
  re-attaching, the step fails honestly with `CONN_ATTACHMENT_UNAVAILABLE`, and a
  high-risk send retried after recovery asks for approval again; the cloud-model entry
  is paused.
- **Model pricing is not tracked.** Token counts are recorded; cost is 0 and the
  UI says so rather than inventing a price.
- **The browser preview keeps the provider key in memory only.** After a reload the
  vault reference remains but the key is gone and the page says so; the desktop
  build stores it in the OS keychain.
- **Secret scanning allowlists fixtures, not secrets.** `tests/**` contains
  token-shaped strings on purpose; the `gitleaks` allowlist is path- and
  value-scoped so a real credential in the same file is still detected.
- **Name/trademark caveat.** "Omni" is used by The Omni Group (OmniFocus,
  OmniGraffle, OmniOutliner, OmniPlan). This project is not affiliated with it and
  makes no trademark claim; the README carries a non-affiliation note, and see
  `docs/RELEASE-GATES.md` row 5 before redistributing under the name.
- **Model signing key.** `tools/model-signing-key.pem` is a development/test key
  committed for tests, not a release trust root; production key management belongs
  to the paused signing work.
- **UI edge coverage is store-level for many interactions**, with browser probes
  covering key flows; the real-binary checklist is manual and the screenshots in
  `docs/shots/` were regenerated after the capsule removal. The new History
  search/batch-export controls, the flow-wizard connector params field, the automation
  suggestion card, the task-detail re-attach panel and the flow edit wizard are
  covered by tsc + i18n/string/node tests, not by an automated DOM click-through.
- **Flows:** conditions only read live workspace metrics (`pending_approvals`,
  `active_tasks`, `queued_tasks`, `failed_tasks`, `unread_notifications`,
  `enabled_flows`); connector metrics such as unread mail are absent rather than
  fabricated. Retry/backoff runs on the one-second tick with `attempts` counted per
  failure episode (min interval 1 min, max 24 h); enabling/resuming resets the episode.
  Flows can be duplicated and edited; **every edit saves a disabled draft for review**
  (validation + audit `flow.update`, fresh step ids for new actions, refreshed
  permission snapshot, history kept, failure/retry state reset) — there is no in-place
  editing of an enabled flow. A `connectorAction` counts as dispatched once admitted
  to the ordinary approval/confirm pipeline; the resulting task can still be rejected
  or blocked.
- **Automation suggestions** are proposals only: conservative 8-intent allowlist,
  30-day window, threshold 3, succeeded human-started tasks only, any covering flow
  (even a disabled draft) suppresses the intent, and “Create draft flow” creates a
  disabled weekday-09:00 flow — nothing is auto-enabled. The suggestion UI is covered
  by tsc/i18n/node tests, not an automated DOM click-through.
- **Local attachment recovery UI** (Task detail re-attach panel) is covered by the
  registry/store tests and tsc/i18n checks, not an automated DOM click-through; the
  hidden file input uses the same browser `FileReader` path as the composer.
- **JSONL audit journal:** there is no SQLite store and no external anchoring; fsync is
  on the file descriptor only (not the directory on Windows); a corrupt journal is
  reported, never auto-repaired; the in-process cache revalidates on size+mtime (an
  out-of-process rewrite preserving both is not noticed until reload).
