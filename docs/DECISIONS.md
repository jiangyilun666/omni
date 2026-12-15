# Decisions, gaps and refinements

The design document (`docs/spec/OMNI-V1.md`) is treated as the authority. This file
records every place where building it surfaced a gap, an ambiguity or a bug, and
what was decided. It is ordered by severity, not by section.

---

## Part 1 — Gaps in the specification (found while implementing)

### GAP-1 · Minimising with the capsule manually hidden — **obsolete (RFC-004)**

> RFC-004 removed the capsule form, so "a manually hidden capsule must not be popped by
> a minimise" no longer describes a state the product can be in: minimising is a native
> taskbar operation with no transition at all. The history is kept below because it is
> the clearest example of the pattern this document keeps finding — a priority rule that
> exists only to arbitrate two competing lifecycle signals, which disappears when one
> signal is removed.

### GAP-1 (historical) · Minimising with the capsule manually hidden
**Document:** §2.3 says a manually hidden capsule is priority level 1 — minimising
*"must not pop the capsule"*. Diagram A (§2.5.1) has only
`主窗口显示 --最小化--> 胶囊显示`, with the guard "优先级允许".
**Problem:** the guard can fail, and the diagram has no destination for that case,
so the window would stay in `主窗口显示` while the OS reports it minimised.
**Decision:** add `主窗口显示 --最小化--> 主窗口隐藏` guarded by
`capsuleManuallyHidden`. The priority table stays authoritative and the state
machine can no longer disagree with it. (Edge declared as an extension in
`machines/registry.ts`; asserted by `tests/spec-drift.test.ts`.)

### GAP-2 · The global key does nothing when the main window is hidden
**Document:** §2.3 defines three states for the summon key ("未显示→显示并聚焦…").
Diagram A only allows the key to act from `胶囊显示` and the mini states.
**Problem:** with the main window hidden (a state the diagram explicitly supports),
the documented "show and focus" branch is unreachable — the single most important
key in the product would be a no-op.
**Decision:** add `主窗口隐藏 --全局键--> mini显示` and
`胶囊手动隐藏 --全局键--> mini显示`.

### GAP-3 · Opening the main window from a manually hidden capsule — **obsolete (RFC-004)**

### GAP-3 (historical) · Opening the main window from a manually hidden capsule
Diagram A routes `胶囊手动隐藏 → 主窗口显示` through "托盘/菜单打开主窗口", but
§2.6 also allows restoring from **settings**. That needs no new edge (the same
destination), but the implementation must accept both sources; the store's
`showCapsule()` covers both and refuses to hide the capsule when no tray exists.

### GAP-4 · `mini显示 → mini隐藏保留` carries a contradictory label
Diagram A labels the edge `全局键(已聚焦)`, which describes a state the diagram
already models separately (`mini聚焦`). Two transitions from `mini显示` on the same
event are therefore required.
**Decision:** keep both, with `miniHasFocus` as the guard, and declare the
focus-race transition first (guards evaluate in table order). This is the one place
where the document contradicts its own state decomposition.

### GAP-5 · A disabled employee can come back to life
**Document:** §2.5.3 has no `[*] → 停用`; the only path into `停用` after a restart
is `离线 → 停用`.
**Problem:** on a first boot (or after importing a profile) there is no `离线`
marker, so a disabled employee boots into `待命` — exactly the failure the fifth
review tried to prevent.
**Decision:** add `[*] --启动(原为停用)--> 停用`, guarded by `wasDisabled`.

### GAP-6 · `appExit` is not expressible in mermaid
Diagram §2.5.3 encodes process exit as the isolated initial edge
`[*] → 离线`, which cannot carry the source state. Restoring `值守` or `停用`
correctly requires that source state.
**Decision:** model `appExit` from every active employee state (six edges), each
declared as an extension with this reason.

### GAP-7 · The approval flow has no direct "approve from the list" path
Diagram §2.5.4 reaches `已批准` only from `审批中`, but §6.4 lets a user approve
straight from the inbox row.
**Decision:** approving always sequences `open` → `approve` internally (one audit
event each), so the diagram stays true *and* the shortcut exists. The store does
this in `approve()`; a test asserts the task lands in `执行中`.

### GAP-8 · The approval deadline has no defined behaviour during an e-stop
§7.14 freezes approvals but says nothing about their clocks. If the clock ran on,
every frozen approval would be rejected during a long stop — punishing the user for
using the emergency brake.
**Decision:** frozen approvals do not tick. `planTick()` skips them entirely
(reminders and expiries), and the deadline is preserved for when they thaw. Tested.

### GAP-9 · "前序副作用" is ambiguous between reversible and compensable
§2.5.2 branches `等待审批/审批中 → 已取消 | 补偿中` on "前序步骤已产生副作用", but the
branch to `已取消` is also described for "无前序副作用".
**Decision:** treat **any** executed side effect as "prior side effects"
(reversible ones are unwound by the compensation run too), so the branch is
`hasReversibleSideEffects || hasCompensableSideEffects`. Exposed as
`hasPriorSideEffects()` in the task machine and explained in a comment.

### GAP-11 · A successful compensable task has no compensation path
**Document:** §6.3 lists both entries in the task detail — "撤销（仅可逆）" and
"补偿动作（可补偿）". Diagram §2.5.2 only draws `成功 → 回滚中` (reversible) and
`成功 → 人工处理` (irreversible).
**Problem:** for the middle class — a successful task whose effects are compensable —
neither edge applies, so the compensation entry the feature list promises is
unreachable. The feature owner built the button and correctly left it disabled
rather than faking the action.
**Decision:** add `成功 --补偿--> 补偿中` as a declared extension, and route
`undoTask()` on a compensable success to the compensation run. `compensationEntry()`
in the task machine now answers which of the two entries the detail page should offer.
Tested in `tests/machines.test.ts`.

### GAP-10 · `Task.prePauseState` has no value for the confirm/paused case
The enum is `执行中 / 等待审批 / 其他活动态`; an e-stop out of `待确认` does not fit
either of the first two.
**Decision:** `other`, and `paused → cancel` treats `other` as "nothing to undo".

---

## Part 2 — Product decisions for a global audience

### D-01 · Internationalisation is not optional
The document is Chinese-only, which would make the product unshippable outside
China. English is the default locale; Simplified Chinese is a complete second
locale, not a partial one.
*Implementation:* `core/i18n` with feature-scoped tables (no shared-dictionary
merge conflicts), ICU-lite plurals, `Intl` number/date formatting, no hardcoded
sentences in JSX. `tests/ui.test.tsx` fails the build on a missing key, a
placeholder mismatch, or an untranslated Chinese string.

### D-02 · "外发" means content leaving the machine, not "any remote write"
Read literally ("any HTTP POST"), auto-approval becomes useless: §6.4 forbids
rules from covering 外发, so every remote write would need manual approval and the
feature could never do its job.
**Decision:** the action catalogue's `egress` flag means *carries user content or
an artifact off the machine*. Labelling and archiving are remote writes with no
payload (auto-approvable, still dry-run + audited); comments, uploads and mail
sends are egress (never auto-approvable). Documented on `ActionDef` itself.

### D-03 · The catalog is closed, and unknown actions are untrusted
Any action not in `ACTION_CATALOG` is treated as high-risk, irreversible and egress.
That is why the kernel cannot be widened by a typo, and why a new capability must be
declared before it can run.

### D-04 · Radius: `--r-input: 16px` for the composer, `10px` for form fields
§5.4 gives inputs a 16px radius. At the 34px height used by dense settings forms
that is a pill and reads as decoration rather than a field.
**Decision:** 16px stays on the large composer surface; compact fields use the
10px control radius. Recorded here because it is a visible deviation from the
document.

### D-05 · Seed data is demo data, and it says so
A real install seeds only the six employees, the bundled skills and the network-exit
table. The repository ships a worked example (two conversations, two tasks, one
pending approval, an audit chain) so every surface has something true to show on
first launch. `Help & diagnostics → Reset workspace` returns to it.

### D-06 · The model is a deterministic planner, labelled as such
There is no LLM in this build. `ModelProvider` is the seam where a llama.cpp /
Ollama / cloud adapter plugs in; until then the chat states plainly that answers
come from a local deterministic planner and that a larger model is needed for
free-form language. The alternative — faking a model — would break the product's
core promise of honesty about what runs where.

### D-07 · Credentials in the preview shell
The Electron shell stores the vault key in the OS keychain via `safeStorage`. A
browser has no such store, so the preview keeps a device key locally and the
Credentials page says exactly that. Plaintext tokens are never written: the vault
is AES-256-GCM with PBKDF2-SHA256 (310k iterations) or a device key.

### D-08 · Simulated surfaces are labelled, not disguised
Connector calls, OAuth redirects, model downloads and the "saved hours" estimate
are simulated. Each one says so where the user meets it, and the ledger keeps the
three cost figures separate and tagged "estimated" / "measured" as §12 demands.

### D-09 · Two known deviations carried by feature-local state
Recorded so they are not mistaken for finished work:
* "Mark important" on a shared memory is a local review annotation stored under
  `omni.feature.memory.important.v1`, because `Memory` has no importance field. The
  UI says so. Promoting it to domain data needs `Memory.important` + an action.
* Custom (non-preset) cron summaries are produced by `describeCron()` in English;
  preset schedules are localised. A localised describier belongs in `core`.

### D-10 · Time is real; deadline simulation is explicit
Approval deadlines use real time with the documented `min(2h, 20%)` reminder and a
10-minute floor. For demos there is an explicitly labelled "simulate deadline"
action rather than a hidden time multiplier, so nobody can mistake a demo for a
working timeout.

### D-12 · Documents are UTF-8 **with BOM**
The markdown in this repository was valid UTF-8 all along, but it was written
without a BOM and (through Windows text mode) with CRLF endings. Windows viewers
that fall back to the legacy OEM codepage when no BOM is present decoded `—` as
`тАФ` and Chinese as `ф╕╗чкЧхПг` — the mojibake reported on `DECISIONS.md`.
**Fix:** every `.md` is now UTF-8 with a BOM and LF endings, enforced by
`tools/normalize-docs.mjs` (`pnpm normalize:docs`) and asserted by
`tests/architecture.test.ts`. The BOM is the signal, not a workaround: it is what
tells an ANSI-guessing viewer that the bytes are UTF-8.

### D-13 · Egress tests have two modes, and the ledger is the referee
The original `offline.test.ts` asserted "zero requests for a whole lifecycle",
which is only true of the shipped default and would start failing the moment a real
endpoint was configured — i.e. it would have to be weakened exactly when the
product became real. It is now explicitly two properties:
**mode A** (nothing configured) → zero requests, ever;
**mode B** (a provider configured) → requests only to the registered exit, and a
foreign host is refused before any socket opens. Both assert against the one shared
`RequestLedger`.

### D-14 · Every state-machine extension must name the PRD amendment that retires it
Eleven extensions accumulated in `machines/registry.ts`. They are not eleven
disagreements; they are five textual gaps in §2.3/§2.5/§6.3 (see RFC-003). An
extension is now required to carry a `specAmendment` reference, and the drift test
fails without one — so a gap can no longer be parked silently. Merging RFC-003 into
the document takes the extension count to zero.

### D-11 · One accent token cannot satisfy AA on both themes
§5.2 asks for a user-chosen accent with live contrast validation, and the dark
theme is a separate surface. Measured: clearing 4.5:1 against `#FAFAF9` needs
luminance ≤ 0.174; clearing it against `#171717` needs ≥ 0.214. No single colour
satisfies both — including the shipped `#2563EB`.
**Decision:** validate against the surface of the **active theme**, show both
ratios, and warn when the other theme would regress. The proper fix is two accent
tokens (light/dark) in `AppSettings`, which is a data-model change rather than a
validation tweak; recorded here so it is a decision, not an oversight.

---

## Part 3 — Bugs the tests caught during the build

These are worth recording because they are the kind of defect that would otherwise
reach users.

| # | Bug | How it surfaced | Fix |
| --- | --- | --- | --- |
| 1 | The seeded approval's snapshot fingerprint was computed from a different payload than the step input, so the **first approval attempt always returned `APPR_SNAPSHOT_EXPIRED`** | `store.test.ts` "approving a pending approval" | derive `dryRunParams` and `hash` from the actual step input |
| 2 | `afterTaskSettled()` removed *all* jobs for a task, including a rollback/compensation job scheduled microseconds earlier, leaving tasks stuck in `回滚中`/`补偿中` | `store.test.ts` approval-timeout cascade | only cancel `step`/`plan` jobs |
| 3 | Guards were evaluated in declaration order, so an unguarded transition made a later guarded one unreachable (`mini显示 → 隐藏保留`, `[*] → 启动恢复`, `[*] → 停用`) | `machines.test.ts` reachability | reorder + guard the fallback transition |
| 4 | The shell string table was never imported by the app, so the title bar and chat header rendered raw keys | screenshot review | side-effect import in `main.tsx`; the i18n parity test only globbed tables, which is why it passed |
| 5 | The task's e-stop branch sent `pause` to `等待审批`/`审批中`, which has no such event — those tasks were silently skipped by the emergency stop | `machines.test.ts` | send `estop` unless the task is `executing` |
| 6 | Seeded data described a "high risk, irreversible" approval for a low-risk action (mail archive), contradicting the policy kernel | screenshot review | the triage intent gained a real `mail.send` step; the seed now tells the same story the kernel would |
| 7 | A successful *compensable* task had no compensation edge, so the §6.3 "补偿动作" entry could never be used | feature owner flagged it as a core gap | GAP-11 extension edge + `compensationEntry()` helper |
| 8 | The desktop bridge quit the app on mount, so the real Electron build died ~2 s after launch before first paint | real-binary run (Electron 33.4.11) | `!quitting` guard |
| 9 | A window had no concept of which form it was; the mini window painted the capsule backdrop | real-binary run | `window-role.ts` + role-scoped window state + only the main window writes bookkeeping |
| 10 | `.windowed .mini` kept the floating form's `translateX(-50%)`, so a dedicated mini window rendered shifted off-screen | real-binary screenshot | dedicated-window geometry rules |
| 11 | The shell ignored §2.3 level 1: close/minimize resurrected a manually hidden capsule; and startup restore always showed the main window | real-binary run | capsule-preference IPC + `startupIntent` honoured in `ready-to-show` |
| 12 | A failed hotkey re-registration called `unregisterAll()` first, leaving the user with **no** summon key | RFC-level review of `main.cjs` (F4) | probe the new key first, keep the old binding on failure |
| 13 | Tray actions fired during startup were dropped (sent before the renderer had listeners) | review (F5) | queue until `did-finish-load` |
| 14 | `omni:state` accepted and persisted any string; `hide-capsule` ignored `trayAvailable`; `open-external` allowed plain `http:` | review (F6–F8) | allowlist / §2.6 refusal / https-only |
| 15 | The "no `fetch` outside the transport" rule matched the word "fetch (" inside a comment | self-inflicted false positive | rules strip comments before scanning |

---

## Part 4 — What I would do next, in priority order

1. **Split the bundle.** One 886 kB chunk is fine for a desktop shell but wasteful;
   route-level `import()` would cut the first paint. *(Highest ratio of effort to
   benefit.)*
2. **Replace localStorage with SQLite in the main process.** The audit log deserves
   an append-only file with `fsync`, and a workspace of 10k audit events will not
   fit comfortably in localStorage. The store already isolates reads/writes behind
   `load()` / `flush()`, so this is a one-file change.
3. **Real model provider.** Wire llama.cpp behind `ModelProvider`, with the tiny
   model as default and a capability gate that refuses multi-step plans on `tiny`
   rather than producing bad plans silently.
4. **Real connectors with PKCE.** The OAuth wizard is already shaped correctly;
   GitHub and Notion are the two with the cleanest APIs.
5. **Playwright end-to-end over the §14.3 matrix.** Every transition test currently
   exercises the store; the UI wiring deserves the same coverage, plus screenshot
   diffs for the visual language.
6. **Streaming planner output.** The typewriter animation is client-side today;
   real token-by-token streaming changes the "stop generating" semantics from
   cosmetic to real.
7. **Axe accessibility pass.** Contrast and focus order are enforced by tokens and
   primitives, but a screen-reader pass over the plan card and the approval detail
   would find things a linter cannot.
8. **Diagnostic package contents.** It currently collects logs, versions and masked
   settings. Adding the last 200 audit events (already masked) and the window-state
   history would make support tickets actionable.
9. **Per-connector rate limiting and retry budgets.** §8.4 defines `NET_RATE_LIMIT`
   but nothing backs off yet.
10. **A second opinion on the red-line list.** It encodes product judgement about
    dangerous actions; it should be reviewed by whoever owns security before GA.
