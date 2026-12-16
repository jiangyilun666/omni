# Omni

**Self-hosted digital employees that run on your machine.** You brief them in
conversation, they plan, preview and execute work across the software you already
use — and nothing that matters happens without your review.

This repository is the V1 implementation of the `Omni 产品设计文档 V1` design
document that ships alongside it (`spec/OMNI-V1.md`). The document is treated
as the single source of truth: where the implementation refines it, the change is
recorded in [`DECISIONS.md`](DECISIONS.md), and where the document draws
a state diagram, a test asserts that the code still contains every edge.

## First run

| 01 · Brand | 02 · Capabilities | 03 · Mode |
|---|---|---|
| ![brand](shots/46-onboarding-brand.png) | ![capabilities](shots/47-onboarding-capabilities.png) | ![mode](shots/48-onboarding-mode.png) |

A brand beat, a language choice, three beats of introduction, and you are delegating. The
whole flow can be finished with the keyboard, skipped at any point, and watched again from
Settings.

### The one-step way

The interface is written in web technology, but this is a desktop application: the window,
the tray, the global summon key (Ctrl+Alt+O) and the OS-encrypted credential vault come
from Electron. The browser preview exists for development and is missing all of that.

| What you want | Windows | macOS / Linux | What you get |
| --- | --- | --- | --- |
| **The desktop app** (default) | `start.bat` | `./start.sh` | native window, tray, Ctrl+Alt+O, OS keychain |
| **A quick UI preview** | `start.bat web` | `./start.sh web` | a page in your browser — no tray, no global key |
| Production preview | `start.bat prod` | `./start.sh prod` | the built bundle in a browser |
| Check the toolchain | `start.bat check` | `./start.sh check` | a report, nothing launched |

If the desktop window cannot start because Electron is not installed, the launcher says so
and offers to install it (or to open the browser preview instead) — it never silently
switches you to the web build.

### Or by hand

```
pnpm install
pnpm dev        # preview shell on http://127.0.0.1:4726
pnpm test       # 955 passing assertions (+10 credential-gated checks skipped in CI)
pnpm build      # production bundle
pnpm desktop    # Electron shell (requires `pnpm add -D electron`; see docs)
```

---

## What is actually here

| Surface | State | Notes |
| --- | --- | --- |
| Chat (empty, thread, plan card, stop/regenerate, `@` employee, attachments) | working | deterministic planner by default; a configured model takes over planning |
| Window system (main / mini / tray menu, 8 states) | working | driven by the §2.5.1 state machine, with the capsule form removed by RFC-004; Electron main process included |
| Approvals (inbox, batch rules, dry-run snapshot, timeout policy) | working | step-level approval, freeze during e-stop, TOCTOU check |
| Tasks (list + detail, every lifecycle action, audit per task) | working | actions derived from the task machine, never hard-coded |
| Employees (fleet, hire wizard, workbench, pause/stop/recover) | working | six seeded specialists with real permission sets |
| Observability (trace, replay, ledger, audit integrity) | working | three separately-labelled cost figures per §12 |
| Shared memory (partitions, freshness, poison review) | working | one seeded prompt-injection attempt to review |
| Skills (browse, consent, install, rollback, re-consent on new permissions) | working | unsigned skills refused by default |
| Automation flows (cron + condition, 5-step wizard, auto-pause) | working | event triggers deliberately absent (Post-V1) |
| Credentials (GitHub, Gitea, Notion, QQ; Gmail demo; scope tightening, rotation) | working | no password field exists anywhere |
| Settings (16 sections, accent contrast validation, egress switches) | working | accent below AA 4.5 cannot be applied |
| Onboarding, history, global search, notifications, help, backup | working | |

**What is simulated by default, and says so in the UI:** the planner (a deterministic
fallback, not an LLM), connector calls when no real credential is connected, demo
OAuth redirects, and the cost ledger's "saved hours" estimate. Model download is
real (HTTPS + optional SHA-256 into `~/Omni/models`), and real connectors exist for
GitHub, Gitea, Notion and QQ (OneBot 11).

**What is real, once you point it at something.** A configured model provider
(OpenAI-compatible or Ollama) is wired to genuinely drive the planning step, and real
credentials make the GitHub, Gitea, Notion and OneBot connectors genuinely call their
APIs (their protocol behaviour is tested against loopback doubles; live calls were not
made in this environment). All of it lives behind the same policy, approval and audit
path as everything else, and is off until you configure it: out of the box, the
shipped build makes **zero** network requests — a claim that `tests/offline.test.ts`
asserts against the shared request ledger rather than just documenting. There is no
telemetry, ever.

| Layer | Default | Real when configured | Proof |
|---|---|---|---|
| Planner | deterministic scanner | OpenAI-compatible SSE / Ollama NDJSON | protocol tests against a loopback socket + store-level planning tests |
| GitHub | simulated steps | REST v3 + PAT / OAuth PKCE helpers | protocol tests against a loopback API double |
| Gitea | simulated steps | REST v1 on your base URL + PAT | protocol tests against a loopback API double |
| Notion | simulated steps | REST (`search`, `databases/:id/query`, pages/blocks) + integration token | protocol tests against a loopback API double |
| QQ (OneBot 11) | simulated steps | HTTP gateway (friend/group lookup, text, image URL or local composer attachment, file upload via `upload_private_file`/`upload_group_file`) | connector tests against a loopback gateway double (`tests/onebot.test.ts`, `tests/qq-image.test.ts`, `tests/qq-local.test.ts`, `tests/local-attachment-recovery.test.ts`); real-gateway harness `pnpm test:e2e:onebot` (skipped without `ONEBOT_BASE_URL`; see `docs/ONEBOT-VERIFICATION.md`) |
| Vault | session device key | OS keychain via `safeStorage` | bridge tested with a fake; real keychain on a desktop host |

---

## Architecture in one screen

```
┌──────────────────────────── renderer (React 19 + TS strict) ────────────────────────────┐
│  features/*  ── one folder per surface; no business rules                                │
│      │ useAppState / useStore                                                            │
│  app/*       ── shell: title bar, sidebar, routing, palette, window layer                │
│      │                                                                                   │
│  core/       ── framework-free domain (also imported by tests, no DOM needed)             │
│    machines/     five machines / six diagrams, as transition tables + drift test          │
│    policy/       risk catalogue, red lines, kernel, SSRF (two URL classes), paths         │
│    security/     SHA-256 hash chain, audit masking, AES-GCM vault                         │
│    engine/       intents, planner, dry-run, cron, scheduler, flow runtime                 │
│    store/        the single writer: state + actions + persistence + migrations            │
│    i18n/         en + zh dictionaries, feature-registered tables                          │
└──────────────────────────────────────────────────────────────────────────────────────────┘
                    ▲ enumerated IPC only (window, tray, hotkey, keychain)
┌───────────────────┴──────────────── Electron main process ───────────────────────────────┐
│ single-instance lock · tray/menu bar · global hotkey · four window forms ·               │
│ close interception · autostart · startup restore · safeStorage                           │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

More detail: [`docs/ARCHITECTURE.md`](ARCHITECTURE.md).

---

## Why the state machines are tables

The design document went through five review rounds, and the review log is almost
entirely "an edge was missing from a diagram". That is a documentation-drift
problem, so it is solved structurally:

1. Every lifecycle is a **transition table** (`src/core/machines/*.ts`), not
   `if/else` scattered through components.
2. `tests/spec-drift.test.ts` parses the mermaid blocks out of the design document
   and asserts, per section, that **every drawn edge exists in code** and that
   **every code edge is either drawn or declared as a justified extension**
   (three window edges and seven employee edges are declared, each with a reason
   in `registry.ts` and in `DECISIONS.md`).
3. `tests/machines.test.ts` additionally proves every declared transition is
   reachable from some context — a guard that can never pass is a missing branch.

So the six diagrams are executable, and the next review round cannot silently
introduce a gap.

**One source, generated artefacts.** The transition table is the source;
`docs/generated/machines.md` (six mermaid diagrams + the full §14.3 migration matrix
+ every declared extension with its reason) is regenerated from it with
`pnpm gen:machines`, and `tests/generated.test.ts` fails when the committed file is
stale. That removes the third of the three places the same edge used to be written
down by hand.

---

## Trust model, in one paragraph

Every action passes `authorize()` in `core/policy/kernel.ts`, in this order:
**e-stop → red lines → connection → network egress → five-dimension permission →
auto-approval rule → risk**. Risk and reversibility come from an action catalogue;
an unknown action is high-risk and irreversible by default. High risk or
irreversible work creates an approval bound to a fingerprint of the exact
parameters; the fingerprint is re-checked before execution, so a parameter change
invalidates the approval (TOCTOU). Auto-approval rules can never cover high-risk,
irreversible, external-send or red-line actions, and are structured key/value
allowlists — never regex. Everything is written to an append-only, hash-chained
audit log with secrets masked **before** the write.

---

## Verification

```
pnpm verify          # typecheck + tests + production build
pnpm gen:machines    # regenerate docs/generated/machines.md from the tables
```

* `tests/spec-drift.test.ts` — six diagrams ↔ transition tables
* `tests/machines.test.ts` — per-edge reachability + the behaviours five review rounds kept breaking
* `tests/policy.test.ts` — kernel ordering, red lines, rule exclusions, rule shape validation
* `tests/security.test.ts` — SHA-256 vectors, hash-chain tamper detection, secret masking, SSRF two classes, path traversal, attachment limits, AES-GCM vault
* `tests/engine.test.ts` — intent detection (en + zh), planner, cron, approval scheduler arithmetic, flow auto-pause
* `tests/store.test.ts` — window transitions, e-stop freeze, approval timeout cascade, batch approval ban, TOCTOU, flow permission revocation
* `tests/ui.test.tsx` — exactly 71 icons, en/zh key parity, placeholder parity, no untranslated Chinese
* `tests/architecture.test.ts` — no `fetch` outside the transport, no direct state writes, no memo keyed on the store object, no colour literals outside tokens, no emoji, every §8.4 error code has copy
* `tests/offline.test.ts` — a full lifecycle with zero outbound requests
* `tests/generated.test.ts` — the generated machine reference is current
* `tests/model-planning.test.ts` / `tests/connector-runtime.test.ts` — a model can only pick a catalogue intent and falls back on failure; a registered connector is used, its errors become codes, and the shipped build stays simulated without a token
* `tests/model.test.ts`, `tests/connector-github.test.ts`, `tests/notion.test.ts`, `tests/gitea.test.ts`, `tests/oauth-pkce.test.ts` — connector/model protocol suites against loopback doubles

Accessibility is machine-checked, not claimed: `pnpm a11y` runs axe-core over all 18 routes
(WCAG 2.1 A/AA) against the production build and writes `docs/a11y/report.json`; `pnpm
a11y:gate` fails on any serious/critical finding, and CI runs it. The first pass found 40
issues in 3 rules — all fixed, now **0 violations**.

Motion is verified frame by frame rather than asserted: `pnpm motion:capture` drives the
built app through the CDP animation-playback lever (the DevTools Animations panel, scripted)
and writes contact sheets and per-frame PNGs on demand. `tests/motion.test.ts` holds the
limits that are assertable (no `box-shadow` animation, the 300ms budget, reduced-motion
coverage, the splash geometry); the sheets are for the ones that are not.

Screenshots of every surface (light, dark, mini, palette) are in
[`shots/`](shots).

Measured against the §12 budgets with `tools/perf.cjs` on the production bundle:
first interactive paint **290 ms** (budget 800), warm route switch **7–16 ms**
(budget 100), cold first visit to a lazy route **231–319 ms**, summon
**15 ms** (budget 300).

The state machine reference (`docs/generated/machines.md` — six diagrams, the full
§14.3 matrix, every extension with its reason) is generated from the tables with
`pnpm gen:machines`; `pnpm test` fails if it is stale. Migration status against the
agreed roadmap is in [`ROADMAP-STATUS.md`](ROADMAP-STATUS.md).

---

## Repository layout

```
src/core/        domain: types, machines, policy, security, engine, store, i18n
src/design/      tokens.css, base.css, ui.css, Icon.tsx (71 icons), ui.tsx (primitives)
src/app/         shell: App, TitleBar, Sidebar, CommandPalette, NotificationPanel
src/features/    chat, approvals, tasks, observability, agents, flows, memory,
                 skills, credentials, settings, history, search, help, onboarding
electron/        main.cjs (tray, hotkey, windows, IPC), preload.cjs (enumerated bridge)
src/app/desktop-bridge.ts   maps the window state machine onto native windows
docs/            CONTRACTS.md, ARCHITECTURE.md, DECISIONS.md, spec/, shots/
tests/           vitest suites described above
```

## Deliberate non-goals (per §13.2)

Multi-device sync, organisation/SSO, 100+ connectors, community skill publishing,
Flow event triggers, OAP console, multi-profile approval routing. The navigation
shows the two Post-V1 entries so the roadmap is visible instead of hidden, and the
pages say plainly that they are out of scope.
