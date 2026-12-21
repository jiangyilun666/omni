[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/jiangyilun666/omni/badge)](https://scorecard.dev/viewer/?uri=github.com/jiangyilun666/omni)

﻿# Omni

### Self-hosted digital employees that run on **your** machine.

**Preview announcement — not a formal release.**

Omni is built, it runs as a real Windows desktop application today, and we are polishing it before the formal release. This repository is the public preview: the source code, the tests, the screenshots and the honest limitations are all here so you can judge every claim yourself. There is **no signed installer, no auto-update and no production SLA** yet.

[中文版 README](README.zh-CN.md) · [First run & technical reference](docs/README-TECHNICAL.md) · [Architecture](docs/ARCHITECTURE.md) · [Roadmap status](docs/ROADMAP-STATUS.md) · [Verification report](docs/ELECTRON-VERIFICATION.md)

---

## 1. What Omni is

> **Omni is a fleet of digital employees that runs on your own machine and operates the software you already use under official authorisation. You brief them like a manager, review the results, and can revoke their access at any time. Zero cloud-token cost by default. Data stays local by default.**

Omni is a desktop product, not a web demo. You talk to it in plain Chinese or English. It turns the request into a plan with visible steps, a dry-run preview, a risk level and a reversibility class; anything meaningful waits for your approval; everything that happens is written to a tamper-evident local audit chain.

It is **not** another chat wrapper, not a launcher, and not an RPA recorder.

---

## 2. Why we are building this

AI assistants are very good at answering. They are still bad at *doing* — across the real tools where work actually happens — without either taking your credentials and data into the cloud or doing things behind your back.

We think the bottleneck of the agent era is **trust, not intelligence**:

- Who let this agent touch that repository, mailbox or database?
- What exactly will it do, before it does it?
- Can I stop it midway? Can I undo or compensate it?
- What evidence remains afterwards?
- Where did my data and keys go?

Omni is our answer: a **local-first operating layer for delegated work**. The model can be swapped; the trust layer and the real connectors are the product. We are not trying to build another foundation model. We are building the thing that makes a model — local or remote — safe and useful enough to actually run your work.

**What we are really doing:** creating a trustworthy execution and governance layer for personal and small-team AI agents. Start as a desktop product (chat + digital employees + real connectors + Trust OS). Long term: an open, auditable way for agents to act across tools with human control — dry-run, permissions, approvals, reversibility, audit — so you can delegate without losing ownership.

---

## 3. What it can do today (Preview)

Everything below exists in this repository. Real / simulated / unverified is stated explicitly — no feature is faked.

### 3.1 Conversation as the interface

| Capability | What it does |
| --- | --- |
| Plain-language work orders (中文 / English) | 25 catalogued intents; deterministic planner by default, a real model provider can take over the planning step when configured |
| **Compound commands** | “看看 acme/omni-web 的 issue，然后关闭 acme/omni-web 的 issue 71” → one task, one plan, all steps gated (2–3 segments; Chinese & English connectors) |
| Clarifying questions instead of guessing | Missing recipient, message, repo, PR number, issue body, database name, image address, labels… asked first; never defaulted |
| **Follow-up context** | “它呢 / 那这个呢 / what about it?” resolves the last referenced task or approval and reuses the grounded explanation |
| **Workflow shortcuts** | Save any sentence as a one-click button; `{编号}`-style placeholders asked at run time (nothing is sent while unfilled); edit, rename, reorder, delete; save from any user message |
| On-device assistant (no model needed) | “今日简报” as a live structured **Digest card** with inline actions (展开任务 / 处理待审批 / 去连接 / 做备份), next-step advice, “why / what happened” grounded explanations, local search, remember/recall commands, live capability card |
| Export & history | Export a conversation as Markdown (desktop save dialog / real browser download); history, search, command palette, per-session agents, attachments validation, voice input (Web Speech where available) |

### 3.2 Real places to work

| Service | Real actions in this build | How it is real |
| --- | --- | --- |
| **GitHub** | 11 actions: `repo.read`, `pr.list`, `pr.diff`, `pr.review`, `pr.comment`, **`pr.merge`**, `issue.list`, `issue.create`, `issue.comment`, `issue.label`, `issue.close` | Personal access token verified against the API, sealed in the vault; REST v3 with pagination caps, rate-limit mapping, idempotency keys; merge is high-risk and waits for explicit approval |
| **Gitea (self-hosted)** | 5 actions: `repo.read`, `issue.list`, `issue.create`, `issue.comment`, `issue.close` | Real PAT connection against **your** base URL (`GET /api/v1/user` verifies before anything is stored); list/close issues from chat with repo/number clarification |
| **Notion** | 5 actions: `notion.read`, `notion.search`, `notion.query` (database rows with property summaries), `notion.create`, `notion.update` | Integration token sealed; real REST `POST /v1/search`, `POST /v1/databases/:id/query`, page/blocks APIs; token never in URL/body/error |
| **QQ via OneBot 11** | friend/group lookup, text, images (URL or a local composer attachment), local files (≤8 MB via OneBot file upload) | Connects to your own OneBot gateway (e.g. NapCat); recipient/message always parsed or asked; high-risk send waits for approval; local attachment bytes stay in memory and are never persisted |
| **WeChat** | Draft helper only: copy the message + open WeChat | Deliberately does **not** auto-send (no open desktop API); you pick the contact and press send |
| **Gmail** | Demo-only in this preview | Real OAuth is intentionally deferred (see §7) |

Every connector call goes through one network boundary (SSRF rules, bounded responses, request ledger, per-service egress switches). **The shipped default makes zero network requests** — asserted against the ledger in `tests/offline.test.ts`, not just documented. There is no telemetry, ever.

### 3.3 Digital employees and surface area

Six seeded specialists (**Ada, Maya, Leo, Clara, Ethan, Nova**) with real, per-action permission sets; 6 built-in skills; 4 automation flows; hire / pause / recover / handoff; per-task audit and **timeline replay** (step-by-step playback of stored events); approvals inbox with dry-run snapshots; encrypted backups & restore; observability; shared memory with freshness/poison review; settings with 16 sections; onboarding; history; global search; notifications.

### 3.4 Models — real seam, honest defaults

- Provider adapters for **OpenAI-compatible SSE** and **Ollama NDJSON**, with incremental decoders, error/retry mapping, health checks, and a vault-backed API key that never appears in a chunk/error/audit (protocol-tested against a local socket).
- A model may only pick an intent from the closed catalogue; anything else falls back to the deterministic planner, and the audit records which one decided.
- **4 built-in local model entries** (Omni Tiny 0.5B, Qwen3 8B Instruct, Llama 3.3 70B, Imported · mistral-small). Files are user-downloaded or imported; SHA-256 and ECDSA P-256 signatures are verified in the main process before a model is trusted/loaded.
- **Real model download**: `https` URL + optional SHA-256 → `~/Omni/models`, streamed with a hash, size cap, idle timeout, redirect revalidation, no overwrite and `.part` cleanup on failure.
- **Paused for now:** the cloud-model entry; the default planner stays deterministic and offline. Live model endpoints are **not yet verified** in this environment (no local model server here) — see §6.

### 3.5 Trust OS — the reason to trust it

Every action passes `authorize()` in this fixed order:

**emergency stop → red lines → connection → network egress → five-dimension permission → auto-approval rule → risk**

- **Closed risk catalogue** (34 actions): risk, reversibility, external-egress and destructive flags come from the catalogue; an unknown action is high-risk and irreversible by default.
- **Approval bound to exact parameters**: high-risk or irreversible work creates an approval bound to a fingerprint of the exact parameters; the fingerprint is re-checked before execution, so a changed parameter invalidates the approval (TOCTOU).
- **Auto-approval rules cannot cover** high-risk, irreversible, external-send or red-line actions, and are structured key/value allowlists — never regex.
- **Preview before permission**: every step has a dry-run listing service, method, resource, affected items and risk.
- **Emergency stop** freezes approvals rather than deleting them.
- **Append-only audit** with a SHA-256 hash chain; secrets are masked *before* the record is written. Diagnostics and encrypted backups carry the chain and its anchor.
- **Credential vault**: AES-256-GCM with an OS-keychain device key (or passphrase PBKDF2-SHA256 310k); the UI and store only ever hold a `tokenRef`; there is no password field anywhere.
- **Real encryption for backups/restore** (AES-256-GCM + passphrase) — the earlier fake restore was removed and replaced with a real one.
- **Honest simulation**: without a real credential, a connector step settles through the labelled simulator (`simulated: true` + a `connector.simulatedFallback` audit note). It never pretends to have hit a real API.

### 3.6 Desktop experience

Electron shell: main window, mini window, tray, global summon key (`Ctrl+Alt+O`), single-instance lock, autostart, close-to-tray interception, startup restore, OS-keychain storage, native OS notifications (respecting the switch, DND and quiet hours), native save dialog for exports. Windows portable build exists; see §6 for what was actually verified on real hardware.

Design & accessibility are measured, not asserted: **18 routes**, **74 screenshots** (light/dark/mini/palette), **axe-core 0 violations across all 18 routes**, **0 console errors on 18 routes**, 71 hand-drawn icons, Chinese/English parity tests on every string table (1,100+ base keys + feature tables), reduced-motion coverage, and performance inside budget (first interactive paint **290 ms** vs 800 ms budget; warm route switch 7–16 ms vs 100 ms; cold lazy route 231–319 ms vs 400 ms; summon 15 ms vs 300 ms; initial JS 897 kB → 514 kB, 258 → 154 kB gzip, 17 chunks).

---

## 4. Why Omni — and how it differs

The comparison below is **category positioning, not benchmark results**. We do not claim to out-model foundation labs or replace enterprise RPA suites; we claim a specific combination that is rare today.

| Category | Typical strength | Where it stops for delegated work | Omni's approach |
| --- | --- | --- | --- |
| Launchers (Alfred / Raycast) | Fast command & plugin execution | Not a multi-step delegated worker; no risk governance, approvals or audit chain | Conversation → plan → dry-run → approval → audited execution across real services |
| General AI chat (ChatGPT / Claude / Kimi…) | Excellent reasoning & writing | Answers, not actions in your tools; data lives in the cloud; no per-action permission or local audit | Acts through official/self-hosted APIs you authorise; local-first data and keys; local audit |
| Cloud agent / RPA SaaS (Zapier, Make, enterprise agent platforms) | Broad integrations & automation | Vendor-hosted access and credentials; per-seat/token cost; limited per-action consent; screen RPA is brittle | Self-hosted desktop; credentials never leave your machine; zero cloud-token cost by default; API-first, not screen-scraping |
| Open-source agent frameworks (AutoGPT / LangChain / OpenHands / Dify…) | Flexible building blocks for developers | Toolkits, not an opinionated safe product: governance, approvals, i18n, desktop shell and evidence are DIY | A finished product surface around a Trust OS, real connectors, 6 employees, bilingual UI, measured a11y/perf and a verification culture |
| “AI browser / computer-use” tools | Can click anything | Broad screen control is hard to bound and to audit | Narrow, catalogued actions with explicit risk/reversibility and approvals; no screenshot/OS-control autonomy in V1 |

**Why choose Omni**

1. **Real actions, not just answers.** GitHub/Gitea/Notion/OneBot connectors are in the shipped build; without credentials, every simulated step says so.
2. **Safety is the architecture, not a disclaimer.** Risk catalogue, approvals bound to fingerprints, TOCTOU re-check, e-stop, hash-chained masked audit.
3. **Your machine, your data, your keys.** Local-first; AES-GCM vault + OS keychain; zero network by default; per-service egress switches; no telemetry.
4. **Honest about simulation.** Demo vs real is labelled in the UI and in the audit. We would rather look smaller than lie.
5. **Desktop-native, not a browser tab.** Tray, summon key, mini window, OS notifications, native file dialogs, OS keychain; fully bilingual; accessible and measured.
6. **Open source (Apache-2.0) and verifiable.** Every claim here maps to a test, a measured report or a document in this repo. Hold us to it.
7. **Built for the long term around trust.** Models change; ownership and accountability don't. The trust layer and connector contract are what we are investing in.

**Who it is for right now:** developers and self-hosters who want AI to actually do work on GitHub/Gitea/Notion/QQ without handing over credentials and data; technically curious early users who value control, auditability and a real desktop app; people willing to try an alpha and tell us what to fix.

---

## 5. From zero to now — and where it stands

- **Origin**: built from the single product design document `docs/spec/OMNI-V1.md` (five review rounds; state machines as transition tables; generated diagrams; drift tests that tie every documented edge to code).
- **First public alpha**: `1.0.0-alpha.1` (2026-12-13) — 456 checks in 20 test files.
- **Since then**: 87 of 100 tracked roadmap items are marked done (5 more carry explicit caveats; 8 remain partial or not started); the suite grew to **961 assertions passing across 71 test files** (10 credential-gated checks skipped; 3 files need real credentials). Fixes include **14 issues reported from an installed build**, the five Electron F4–F8 defects plus five found in real-binary runs, and a fake “Gitea connect” path that now performs real token verification.
- **Code & evidence today**: ~58.7k lines across 208 source files; ~17.1k lines under `tests/` (71 test files + helpers); 74 screenshots; 18 routes; 26 intents; 34 risk-catalogued actions; 11 GitHub + 5 Notion + 5 Gitea + 2 OneBot actions; 6 employees; 6 skills; 4 flows; 4 model entries; bilingual UI.
- **Real-hardware check**: Electron real-binary checklist — **16 PASS / 0 FAIL / 4 NOT-VERIFIABLE-HERE** on Windows 11, Electron 33.4.11, 125% scaling, plus 36 mock-Electron branch tests. The 4 N/V rows are host limits (physical keypress, multi-display, autostart registry write, OS notification display).
- **Runtime quality gates**: axe-core over 18 routes — **0 violations**; 18 routes — **0 console errors**; tests — **961 pass / 10 skipped**.

We are calling this a **preview** because the product is real but not finished: polish, remaining roadmap work, live-endpoint verification with your real credentials, and — when we unfreeze it — signing and packaging.

---

## 6. Evidence, and what is *not* verified

We will not ask you to “100% trust us”. We ask you to check.

**Real in this build (verified by automated tests and/or real-binary run)**

- Policy kernel, risk catalogue, approval snapshots + TOCTOU, e-stop, auto-approval rule restrictions, hash-chained masked audit, AES-GCM vault, SSRF/transport boundary, zero-network default, deterministic planner, windows/tray/hotkey/state machines, encrypted backups, shortcuts with placeholders, export, replay, timeline/audit views, i18n parity, a11y (axe 0/18), routes (0 console errors), performance budgets.
- **New in this pass:** OneBot **local image and file** sends from composer attachments (bytes kept in an in-memory registry and injected only into that one connector call) with **restart recovery** (re-attach the same file; SHA-256 checked); a **real flow engine** (live workspace metrics for conditions, ordered action dispatch: agent task / notification / connector action through the normal policy + approval pipeline) with **automatic retry/backoff**, **“repeated work → propose automation”** suggestions on the Automation page, **flow duplication** (disabled copy with cloned steps and no history/timers), **flow editing** (an existing flow opens in the wizard; saving validates and saves a disabled draft for review, audited `flow.update`) and **honest Run-now toasts** (success/failed/paused from the recorded run); a **durable JSONL audit journal** in the Electron main process (hash-chain re-validated, fsynced, reconciled at boot, never spliced); **session search across message content** and **batch export** (Markdown or JSON, multi-select) in History; a **task export that includes that task's approvals** (`omni.task.v1`; feeds `omni-receipt from-omni-task` into a verifiable receipt bundle); a grounded **work-review answer** in chat (“本周复盘 / weekly review”: last 7 days of tasks, employee output, approvals, automation runs, repeat-work suggestions and the next step — computed from real state, no model required) with **flow templates** in the new-flow wizard (morning inbox brief, weekly report, approval reminder, workspace backup — they only prefill the editable draft; dry-run, review and disable-by-default still apply) and an empty-state **“Weekly review”** chip; the sibling track’s `omni-receipt` is now at **0.6.0** (checkpoint conformance, key rotation, revocation lists, Merkle witnesses, m-of-n multi-signature approval quorums, RFC 3161 timestamp evidence, and Evidence Pack v2); and a **real-gateway OneBot 11 e2e harness** (`pnpm test:e2e:onebot`, read-only by default) with an honest verification record.
- Connector **protocol behaviour** for GitHub, Notion, Gitea, OneBot and the model adapters is tested against **real loopback HTTP doubles** that assert authentication headers, error mapping and that tokens never appear in a URL, body, error or audit record.
- The Electron main process (IPC, windows, tray, global shortcut, safeStorage, single instance, autostart path, model verify/download, file save, OS notification handler) is tested with a mocked Electron layer **and** the checklist above was run on a real Windows binary.

**Simulated by default and clearly labelled**

- Without a configured model provider: the **deterministic scanner/planner**, not an LLM.
- Without real credentials: connector steps settle via the offline simulator (`simulated: true`, audit `connector.simulatedFallback`), and demo credentials are marked **Demo**.
- **Gmail** is demo-only in this preview. OAuth redirect/callback is simulated for demo services; the GitHub credential wizard uses a real PAT flow instead.
- The “saved hours” cost figure in observability is an explicit estimate, labelled separately from measured token/usage numbers.

**Not yet verified in this environment — stated plainly**

- **No live calls were made to GitHub, Notion, Gitea, OneBot or any model endpoint** while preparing this preview: no real credentials or local model server existed here. The code paths and protocol tests are real; the credentialed end-to-end runs (`pnpm test:e2e:github`, `pnpm test:e2e:model`) are prepared but skipped without env vars. We will report the first live-credentialed run when we have it. In particular, OneBot **local file upload** (`upload_private_file` / `upload_group_file`) and base64 image segments were exercised only against the loopback OneBot double, not against a real NapCat/LLOneBot gateway yet. A real-gateway harness now exists: `ONEBOT_BASE_URL=… pnpm test:e2e:onebot` (read-only login + friend/group probes by default; real media sends only with `ONEBOT_TEST_FRIEND_ID` and `ONEBOT_E2E_SEND=1`). What it checks, expected gateway differences and the rules for recording evidence are in `docs/ONEBOT-VERIFICATION.md`.
- **Local attachments are in-memory only — with an explicit re-attach recovery.** A QQ local image/file is read from the composer, registered under an opaque id and injected into the connector call; plans, approvals, audit and localStorage carry only `{ id, name, mime, size, kind, sha256 }`. After a restart the task detail shows **Re-attach file** for pending/failed steps; the selected file must match name, MIME, kind, size and SHA-256 (a different file is rejected with `ATT_HASH_MISMATCH`). If you do not re-attach, the step fails honestly with `CONN_ATTACHMENT_UNAVAILABLE`; retrying a failed high-risk send asks for a fresh approval. Limits: images ≤ 5 MB (png/jpeg/webp), files ≤ 8 MB, both from the composer allowlist.
- **Audit journal limits.** The JSONL journal (`userData/audit.jsonl`) is append-only, re-validated in the main process and fsynced per line; localStorage remains the store the policy reads. Boot reconciliation adopts only a strictly valid journal that extends the local chain and never splices a divergent one; a corrupt or partial final line is reported, never trusted or auto-repaired. There is no SQLite, no external anchoring, file-only fsync (no directory fsync on Windows), and two windows sharing one profile can diverge (a stale chain is rejected, not reset).
- **Flow engine limits.** Conditions read live workspace state only (`pending_approvals`, `active_tasks`, `queued_tasks`, `failed_tasks`, `unread_notifications`, `enabled_flows`); connector metrics such as “unread mail” are absent rather than fabricated. A flow `connectorAction` enters the ordinary task/approval/confirm pipeline and its dispatch counts as a successful run once queued for approval; the task can still be rejected or blocked. **Retry/backoff** is implemented: a failed run schedules the next automatic attempt at `intervalMinutes` (bounded 1 min–24 h) until `attempts` retries for that failure episode are used; success, e-stop, auto-pause or exhaustion clears the timer, and enabling/resuming resets the episode. Limits: retries are driven by the one-second tick; the attempt counter is per episode, not a lifetime cap. Flows can be duplicated and edited: **editing validates the draft and always saves it disabled for review** (`flow.update`, with fresh step ids for new actions, permission snapshot refreshed, history kept, failure/retry state reset); there is no in-place editing of an enabled flow. The new-flow wizard offers four **templates** that only prefill the editable draft (still dry-run → review → save disabled); they use the first available employee for agent steps. The **weekly work review** is deterministic and local: “本周/本周复盘” means a rolling 7-day window, counts are computed from the live store, repeated-work suggestions reuse the conservative 8-intent/3-run rule, and there is no LLM narrative; it reports facts, not performance judgments.
- **Automation suggestions are conservative proposals.** Only eight workflow intents (inbox/PR/issue triage, weekly report, Notion sync, backup, cleanup, research), only **succeeded human-started** tasks inside the last 30 days (automation-generated tasks excluded), threshold 3, and an intent already present in any flow (even a disabled draft) is never suggested. Creating one makes a **disabled** draft flow (weekdays 09:00) with the employee's current permission snapshot — nothing is auto-enabled and only the conservative intent list is considered.
- **Electron was verified on one host only**: Windows 11, Electron 33.4.11, single 1920×1080 display at 125%. macOS and Linux targets are configured but never built or run here.
- **No signed installer; no auto-update; no commercial packaging.** The portable Windows build exists locally (unsigned) and is not attached to this preview; source run is the supported path today. Packaging/signing/commercialisation are deliberately paused.
- **Desktop OS notification banners**: the IPC + mock-Electron tests pass; a real banner was not visually verified on this host (it was added after the real-binary checklist).
- **CI**: GitHub Actions now runs the full pipeline on every push (`verify` · `e2e` · `accessibility (axe, 18 routes)` · `secret scanning`). The first run found only allowlist false positives (cron presets and the documented development signing key) and a missing Playwright prerequisite in the accessibility job; both were fixed in public commits and run #3 is **success** on all four jobs ([Actions](https://github.com/jiangyilun666/omni/actions)). Live-credentialed verification runs still remain.
- **Model signing key**: the private key in `tools/model-signing-key.pem` is a **development/test key committed for tests**, not a release trust root. Production key management belongs to the paused signing work; do not treat signatures it produces as release-grade trust.
- **Gmail real OAuth, WeChat auto-send, cloud-model entry** are not implemented — by explicit product decision/scope, not by accident. See §7.
- **Not production-ready**: alpha, small team, no SLA, no security team/on-call, no bug bounty. Security reports are handled best-effort (see `SECURITY.md`).

**How to verify locally**

```bash
pnpm install
pnpm verify          # typecheck + tests + docs check + machines check + production build
pnpm a11y            # axe-core over the 18-route production build (needs Playwright; 0 violations)
pnpm dev             # browser preview on http://127.0.0.1:4726
pnpm desktop         # Electron shell (needs electron installed; see docs/README-TECHNICAL.md)
start.bat            # Windows one-step launcher (desktop / web / prod / check)
./start.sh           # macOS / Linux launcher
```

Where to look: `docs/ROADMAP-STATUS.md` (what is done — with evidence next to each row), `docs/ELECTRON-VERIFICATION.md` (real-binary checklist + per-row verdicts), `docs/ONEBOT-VERIFICATION.md` (OneBot loopback vs real-gateway status and how to run it), `docs/ARCHITECTURE.md` / `docs/CONTRACTS.md` / `docs/DECISIONS.md`, `docs/spec/OMNI-V1.md`, `docs/generated/machines.md`, `docs/shots/` (74 screenshots), `CHANGELOG.md` (Implemented / Simulated / Unverified / Known limitations), `tests/` (71 test files + helpers), `SECURITY.md`, `LICENSE` (Apache-2.0).

---

## 7. What comes next — and what is deliberately paused

**Now → formal release (the polish immediately ahead)**

- Finish the 961→green-plus roadmap items and fix every defect the preview reports expose; keep tests/docs/a11y/routes green on every change.
- Live-credentialed verification runs (real GitHub/Gitea/Notion/OneBot + real model endpoint) once the maintainers have credentials — results will be published.
- Documentation consistency pass and release gates (`docs/RELEASE-GATES.md`); the `1.0.0-alpha.1` line becomes the preview baseline until the gates pass.

**Near-term roadmap (in priority order)**

1. **More places to work**: more GitHub/Gitea/Notion actions behind the approval gate; run the new OneBot real-gateway harness on NapCat/LLOneBot and fix whatever it reveals; richer media handling.
2. **Automation follow-ups**: flow editing/duplication and clearer run history, more condition metrics from real connectors, and broader suggestion sources (with the same review-first rules).
3. **Observability & durability follow-ups**: optional external audit anchoring or a SQLite mirror (the main-process JSONL journal already ships); richer task/timeline views; clearer journal diagnostics.
4. **Experience polish**: more micro-interactions, conversation playbooks/templates, sharper first-run and onboarding.
5. **Community-driven**: whatever the issues tell us matters most.

**Post-V1 / longer horizon (direction, not promises)**

More official connectors (including a real Gmail OAuth flow when unpaused); organisation governance, SSO and multi-approver routing; a signed skill/marketplace ecosystem and release-signed models; event-triggered flows; and an open, auditable contract for dry-run/approval/audit records so other agents and tools can interoperate with the trust layer. **Deliberately out of V1 scope** (visible, not hidden): multi-device sync, org/SSO, 100+ connectors, community skill publishing, flow event triggers, OAP console, multi-profile approval routing.

**Deliberately paused for now** (product decisions, not oversights): real Gmail OAuth; commercialisation; signed installer & auto-update; WeChat automatic sending; cloud-model entry (we keep the 4 built-in local model entries and user-downloaded models).

---

## 8. Open-source siblings — new technologies extracted from Omni

Omni's trust stack is also available as standalone, zero-dependency open-source projects — usable by any agent runtime, not just Omni:

- **[omni-trust](https://github.com/jiangyilun666/omni-trust)** — the Trust OS kernel: one policy gate (e-stop → red lines → connection → egress → permission → auto-approval rule → risk), closed risk catalogue where unknown actions are high-risk/irreversible and need approval, structured auto-approval rules that can never cover high-risk / irreversible / egress / send actions, eight red lines, a two-class SSRF URL policy, lexical path guard, append-only hash-chained audit with pre-write masking, and an AES-256-GCM vault. 11 test cases / 119 assertion calls, zero dependencies, Apache-2.0.
- **[omni-model-sign](https://github.com/jiangyilun666/omni-model-sign)** — provenance signatures for local AI model files: ECDSA P-256/SHA-256 over `omni-model-v1:<sha256>`, with a sign / verify / keygen CLI and library. 4 test cases, zero dependencies, Apache-2.0.
- **[omni-connector-contract](https://github.com/jiangyilun666/omni-connector-contract)** — the connector protocol and closed error vocabulary, a validated **Connector Action Manifest** (type / risk / reversibility / egress / destructive flags; 21 issue codes), and the **approval fingerprint** primitives (`approvalMatches`, `assertApprovalMatches`) for TOCTOU-safe approvals. 30 test cases, zero dependencies, Apache-2.0.
- **[omni-guard](https://github.com/jiangyilun666/omni-guard)** — a **drop-in trust guard for any AI tool-calling stack** (now 0.3.0): declare an action catalog, wrap existing tool handlers and get a fixed-order guard (e-stop → parameters → red lines → cross-call taint/sequence → connection → egress → permission → structured auto-approval rules → risk; unknown actions default to high risk/irreversible and need approval while e-stop, red lines, permissions, connection and egress can hard-block), a bounded dry-run preview, human approval bound to the exact parameter fingerprint (approve / deny / execute with expiry, single-use and TOCTOU re-check), cross-call taint/sequence checks (heuristic, value-based, bounded), evidence ids bound to the masked hash-chained audit, and a **publishable bounded verification report** (`VERIFICATION.md` + `verification-report.json`: 92,160 policy states, 11/11 properties, 6/6 mutants caught with witnesses, approval state machine 11,296 sequences / 45,184 transitions / 8/8 invariants). **75 test cases**, zero dependencies, Apache-2.0. Bounded and heuristic, not a universal proof.
- **[omni-receipt](https://github.com/jiangyilun666/omni-receipt)** — **Agent Action Receipts** (format v1, now 0.6.0): a portable, offline-verifiable, dual-signed proof of what an agent was authorised to do and what it actually did — actor, action, resource, parameter fingerprint, outcome, an optional **approver co-signature** over the exact parameters (expiry checked, `approvedAt ≤ executedAt`), an issuer ECDSA P-256/SHA-256 signature, and a verifiable receipt chain; WebCrypto/JWK, runs in browsers and on Node 24. It ships an **independent Node/OpenSSL verifier**, **signed chain checkpoints**, the **Omni task-export bridge**, signed key-rotation statements and revocation lists, Merkle roots with signed witness statements/quorums, m-of-n **multi-signature** approval certificates (not a compact threshold scheme), RFC 3161 timestamp evidence (pinned TSA key only; no X.509 chain validation), and **Evidence Pack v1/v2** (v2: signed Ed25519 supply attestation + signed guard audit anchor + independent evidence-witness quorum + optional timestamp). Both implementation paths pass **80 receipt-v1 + 50 checkpoint-v1 = 130 cases**; 13 JSON Schemas; **233 test cases**, a real `vectors/evidence-v2` fixture from the sibling builders, zero dependencies, Apache-2.0. Rotation and revocation remain reference-only; still an open proposed primitive — **not an adopted standard, not independently audited**.
- **[omni-evidence-demo](https://github.com/jiangyilun666/omni-evidence-demo)** — an **end-to-end evidence-chain demo** (0.1.0 preview): agent-supply audits and signs a skill, omni-guard runs a real human-approval flow and produces the audit chain, omni-receipt issues the receipt/approval/guard anchor, collects 3 witnesses (threshold 2 of 3) and binds a local test-only RFC 3161 timestamp, then the Evidence Pack v2 is verified by the TypeScript/WebCrypto reference verifier **and** a stdlib-only Python verifier (92 tests; 46/46 v2 + 10/10 v1 mutation parity), with 6 tamper cases. All keys are ephemeral test-only keys; the email handler is a local fake; the TSA is a local test-only TSA — demo/preview, not production, not a third-party audit. It does not directly depend on `omni-trust`, `omni-model-sign` or `omni-connector-contract`.

These projects run their TypeScript source natively on Node ≥ 22.18 / 24 (`node --test`) and are extracted/adapted from the same code that guards Omni's production actions, connector boundary and local-model trust boundary. They are previews too (`0.1.x`–`0.6.x`) with their own honest scope notes.

## 9. Join the preview

- ⭐ **Star / watch** the repo to follow the road to the formal release.
- 🐞 **Open an issue** with what you tried, what you expected and what happened (screenshots/logs welcome). Reproducible bug reports directly set priorities.
- 🔐 **Security reports**: follow `SECURITY.md` (please do not open a public issue for a vulnerability).
- 🧪 **Try the source**: `pnpm install && pnpm dev` (or `start.bat` on Windows), then tell us which connector or workflow you would actually use every day.
- 📐 **Hold us to the evidence**: every claim in this README points to a file, a test or a measured report. If you find a claim we cannot back, that is a bug — report it.

**License**: Apache-2.0. Built with React 19, Vite 7, TypeScript (strict), Electron, Vitest. No telemetry, no trackers, no ads.

---

*Preview announcement · version `1.0.0-alpha.1` · 2026-12 · built and verified from a standing start in this repository. If a feature is simulated, it says so; if something is not verified yet, we say that too.*

**Name note.** Omni is an independent open-source project. It is not affiliated with, endorsed by or sponsored by The Omni Group. OmniFocus, OmniGraffle, OmniOutliner and OmniPlan are trademarks of The Omni Group.

