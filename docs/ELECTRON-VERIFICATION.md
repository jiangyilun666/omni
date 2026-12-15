# Electron layer — verification report

Why this document exists: the Electron shell (`electron/main.cjs`, `preload.cjs`,
`src/app/desktop-bridge.ts`) is the one part of Omni the renderer suite cannot reach. This
is what was **executed on a real binary**, what was observed, and what is still a guess.

> **Current state of the window model:** RFC-004 removed the capsule form. The four
> window forms became three (main window, tray, mini window) and minimising is a native
> taskbar operation. This document has been rewritten for that model; any statement about
> the capsule below is history, not current behaviour.

**Host** — Windows `win32` 10.0.26300 x64, 1920×1080, 125 % scaling, Node 24.21.0,
interactive desktop session.
**Binary** — Electron **33.4.11** at `<electron-binary>`.
**Renderer** — production build (`vite build`) served on `http://127.0.0.1:4741`.
**Harness** — `tools/electron-verify.cjs`, driven by `playwright-core._electron`.
**Evidence** — `tmp/electron-verification.json` (one row per check, with the raw
observation). `tmp/` is git-ignored.

```bash
# reproduce (fresh terminal; the shell must NOT export ELECTRON_RUN_AS_NODE)
cd omni && ./node_modules/.bin/vite build
(cd dist && python -m http.server 4741 --bind 127.0.0.1) &      # separate shell
export NODE_PATH=<playwright-core-node_modules>
export OMNI_ELECTRON=<electron-binary>
export OMNI_RENDERER_URL=http://127.0.0.1:4741
node tools/electron-verify.cjs
```

Two harnesses exist and they are complementary:

| Harness | What it proves | Location |
| --- | --- | --- |
| Node-level, mock `electron` | every branch of `main.cjs` without a display: single-instance lock, close interception, hide-to-tray, IPC allowlist, preload↔main channel parity, tray template, hotkey keep-on-failure | `tests/electron-main.test.ts` — **36 mock-Electron tests**, green |
| Real app, `playwright-core._electron` | the same logic against the real binary, driven through the renderer's own controls | `tools/electron-verify.cjs` |

---

## 1. What was executed in this pass (RFC-004 model)

Every row below was observed, not inferred. The quoted evidence is the raw value from
`tmp/electron-verification.json`.

The table mirrors `tools/electron-verify.cjs` one-to-one: 16 checks, one row each, in the
order the harness records them. The two small tables after it hold the rows that are
deliberately **not** part of that run, so the counts cannot drift from the rows.

| # | Check | Observation | Verdict |
|---|---|---|---|
| 1 | App launches and the renderer paints | `launchMs: 2032`; preload bridge present; store boots `mainShown`; `rendererErrors: []` | **PASS** |
| 2 | Form 1 — main window renders the app | `docs/shots/electron-main.png`, full shell at 1320×860 | **PASS** |
| 3 | Preload bridge + store boot | `platform: {trayAvailable:true, hotkey:'Control+Alt+O', version:'33.4.11', safeStorageAvailable:true}` | **PASS** |
| 4 | Tray created on this host | `trayAvailable: true`; the process stays alive with zero visible windows | **PASS** |
| 5 | Summon key registers against the real OS | `registerHotkey('Control+Alt+O') → true` | **PASS** |
| 6 | F4 — a *failed* re-registration keeps a working key | `registerHotkey('Control+Alt+NotARealKey') → false`; `hotkey` still `Control+Alt+O`; another free accelerator still registers | **PASS** |
| 7 | Close intercepts → hidden to tray, process alive | `window-state.json`: `mainShown → mainHidden`; `processAlive: true` | **PASS** |
| 8 | No capsule window is created (RFC-004) | window list is `['…/#main']` only | **PASS** |
| 9 | Form 2 — the summon key opens a window rendering the **mini** form | `{state:'miniShown', miniDom:1}` at 380×520 | **PASS** |
| 10 | Mini window screenshot | `docs/shots/electron-mini.png` | **PASS** |
| 11 | Form 3 — mini expands back to the main window | click on `aria-label="Expand to main window"`; main state `mainShown` | **PASS** |
| 12 | `safeStorage` seal/open round-trip | seal `{ok:true}`, open `{ok:true, value:'omni-verify-secret'}`, `vault.bin` 49 bytes, plaintext **not** on disk | **PASS** |
| 13 | Quit | `quitCode: 0`; `window-state.json → {lastState:'mainShown', cleanExit:true}` | **PASS** |
| 14 | Single instance | second process exits `0`, first stays alive with one window | **PASS** |
| 15 | Crash recovery | hard kill leaves `cleanExit:false`; the relaunch writes a **new** record (`savedAt` advances) with `lastState:'mainShown'` | **PASS** |
| 16 | Title-bar **minimise** button | the real button is clicked, then the main process is asked: `{minimised: true}`; the window is restored afterwards | **PASS** — this row exists because the button did nothing after RFC-004 (minimise stopped being a state, and the renderer call had been left as a no-op) |

**Result of the last continuous run: 16 PASS / 0 FAIL / 4 NOT-VERIFIABLE-HERE.** Row 15 is
spawned by the same script and runs in its own process; every other row is the same
execution (§4).

### Rows outside that run — 4 not verifiable here

| Check | Verdict | Why not | What covers it instead |
|---|---|---|---|
| §11.1 physical global key press | **NOT-VERIFIABLE-HERE** | injecting a real `Ctrl+Alt+O` would steal input from the interactive desktop | registration is verified against the OS (row 5); the three-state reaction is unit-tested |
| §11.1 multi-display / DPI movement | **NOT-VERIFIABLE-HERE** | single display at 125 % | nothing — this needs a second monitor |
| §11.1 autostart write | **NOT-VERIFIABLE-HERE** | writing a real `HKCU\…\Run` entry on the operator's machine was deliberately not done | the IPC path is unit-tested |
| §11.1 desktop OS notifications | **NOT-VERIFIABLE-HERE** | this run predates the Electron `Notification` handler (`omni:notify`) | implemented after this run: bounded IPC + mock-Electron tests (shown / invalid / unsupported); a real OS banner was not visually verified on this host |

### Two rows verified only against a mock

| Check | Why not on the real binary | Where the assertion lives |
|---|---|---|
| §2.6 — hiding the window is refused with no tray entry | this host has a tray, so the refusal path cannot be reached | `tests/electron-main.test.ts` (F7) |
| Signed installer / updater | no certificate on this machine; `electron-builder.yml` has the hooks only | `docs/RELEASE-GATES.md` #19 |

---

## 2. Findings, and what happened to each

All findings below were found **by executing the app**, not by reading it. Every one is
fixed and re-verified; none is outstanding.

### Fixed in run 2 (real binary, pre-RFC-004 model)

- **F1 — a window had no concept of which form it was.** All windows shared one origin and
  one localStorage profile, so the mini window booted by re-reading whatever window state
  was flushed last (`capsuleShown`) and painted the capsule backdrop instead of the
  conversation; and three renderers overwrote one persisted window record.
  *Fixed:* each window reads its role from the URL hash (`src/app/window-role.ts`), a
  dedicated window renders only its own form, adopts that form as its state and never
  writes the shell's bookkeeping; only the main window reports window state.
  *Residual:* after RFC-004 the *same class* of bug reappeared one level up — the shell
  could surface the main window while its renderer still believed it was in the mini
  form, so the window was blank. Fixed with an `omni:show-main` event that makes the
  renderer reconcile (`store.syncFromShell()`), and that specific bug is now the reason
  row 9 exists as an assertion.
- **F2 — §2.3 level 1 was violated by the shell.** Close/minimise always showed the
  capsule, even after the user had dragged it away. *Obsolete:* RFC-004 deleted the
  capsule and the preference with it.
- **F3 — startup restore was computed and then ignored.** `resolveStartup()` produced an
  intent and the `ready-to-show` handler always showed the main window. *Fixed:* the
  intent is honoured (`startupIntent === 'hidden'` restores hidden), except after a
  non-clean exit, where §2.6 requires the visible main window.
- **The bridge quit the app on mount** (no `quitting` guard), so the real build died ~2 s
  after launch, before first paint. *Fixed.*
- **A dedicated mini window rendered at the wrong offset** — it kept the floating form's
  `translateX(-50%)`, shifting it off-screen. *Found by looking at the screenshot, not
  the logs.* *Fixed* in `shell.css`.

### Fixed in run 3 (code review of `main.cjs`, each with a regression test)

- **F4** — `registerHotkey` called `unregisterAll()` first, so a failed re-registration
  left the user with **no** summon key. Now the new accelerator is probed first and the
  old binding survives a failure.
- **F5** — tray actions fired during startup were dropped (sent before the renderer had
  listeners). Now queued until `did-finish-load` and flushed in order.
- **F6** — `omni:state` accepted and persisted any string, which could put the next cold
  start into a state the machine does not know. Now filtered against the machine's state
  set, and a test asserts the two lists agree.
- **F7** — hiding the anchor ignored `trayAvailable`, violating §2.6. Still true after
  RFC-004, moved from the capsule to the window: `hideMainToTray()` refuses without a tray.
- **F8** — `open-external` allowed plain `http:`, handing OAuth redirects and user content
  to a network attacker. Now https-only.

### Environment defects found while running it

- `ELECTRON_RUN_AS_NODE=1` (exported by some tool shells) makes the Electron binary
  behave as plain Node: the app then fails with `Cannot find module 'electron'` and every
  Chromium switch is reported as a bad option. The harness strips it.
- Electron 33 rejects `--user-data-dir` when it arrives through a launcher's argument
  list. The profile is now selected with `OMNI_USER_DATA`, which `main.cjs` applies with
  `app.setPath('userData', …)` before anything reads it — also a documented capability for
  portable installs.

---

## 3. What the three forms actually do now

1. **Main** — launches in ~1.8 s, paints the shell, tray created, summon key registered.
2. **Minimise** — `BrowserWindow.minimize()`. Native taskbar minimise; no state
   transition, no other window appears.
3. **Close** — intercepted, window hidden, `window-state.json → mainHidden`, process
   alive, **no capsule window exists**. The tray is the way back.
4. **Summon key** — from a visible-and-focused main window it hides; otherwise it opens
   and focuses the mini window (380×520, `docs/shots/electron-mini.png`).
5. **Mini → expand** — the main window is surfaced and its renderer reconciles to
   `mainShown` through `omni:show-main`.

---

## 4. How the tail is executed

The last three rows needed structural fixes rather than retries, and they are worth
recording because each one was a real trap:

- **Quit** used to `page.evaluate(() => window.omni.quit())`, which tears the page down
  before the evaluation resolves. The call is now fire-and-forget and the **process exit**
  is the observable.
- **Single instance** needed its own freshly launched first instance, because the previous
  app had already exited by then.
- **Crash recovery** hard-kills an Electron process. Playwright's `_electron` launcher
  cannot recover from that in the same Node process (*"Target page, context or browser has
  been closed"*), so it lives in `tools/electron-crash-check.cjs` — and that check does not
  need playwright at all: it drives the binary with `child_process` and asserts on
  `window-state.json` across two process lifetimes. Verified: the hard kill leaves
  `cleanExit: false`, and the relaunch writes a **new** record (`savedAt` advances) with
  `lastState: mainShown`.

Two environment notes, both learned by hitting them:

- `ELECTRON_RUN_AS_NODE=1` (exported by some tool shells) makes the Electron binary behave
  as plain Node: `require('electron')` fails and every Chromium switch is a bad option. The
  harness strips it, and the app takes its profile from `OMNI_USER_DATA` because Electron 33
  rejects `--user-data-dir` when it arrives through a launcher's argument list.
- **Orphaned Electron processes from an interrupted run hold the global accelerator**, so
  the next run's registration returns false and the F4 row fails for a reason unrelated to
  the product. Check `Get-Process electron` / `pgrep electron` before reading a red row as a
  regression.
