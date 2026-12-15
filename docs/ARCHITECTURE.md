# Architecture

## 1. Shape of the system

```
                    ┌──────────────────────────────┐
                    │  Electron main (optional)     │
                    │  tray · hotkey · 4 windows    │
                    │  close intercept · autostart  │
                    │  safeStorage (vault key)      │
                    └──────────────┬───────────────┘
                        enumerated IPC (preload.cjs)
                    ┌──────────────┴───────────────┐
                    │  renderer                     │
                    │  ┌──────────────────────────┐ │
                    │  │ features/*   UI only     │ │
                    │  ├──────────────────────────┤ │
                    │  │ app/*        shell       │ │
                    │  ├──────────────────────────┤ │
                    │  │ core/*       domain      │ │
                    │  └──────────────────────────┘ │
                    └───────────────────────────────┘
```

The renderer is the product. The Electron shell owns only what a browser cannot:
the tray, the global key, native windows, close interception, autostart and the OS
keychain. That boundary is deliberate — it means the whole product, including the
trust model, can be exercised in a browser and in tests, and the desktop wrapper
has no privileged path around policy.

`src/app/desktop-bridge.ts` is the whole of the coupling: it maps the window state
machine's output onto native window commands (`mainShown → show-main`,
`mainHidden → hide-main`, `miniShown → show-mini`, …) and routes native events (tray menu,
global key, quit request, e-stop) back into the store. With no `window.omni` present
it is a no-op, which is why the preview shell and the test suite behave identically
to the desktop build.

## 2. `core/` — framework-free domain

Nothing in `core/` imports React or touches the DOM. That is what lets 241
assertions run in plain Node against the same code the UI uses.

| Module | Responsibility | Notable invariant |
| --- | --- | --- |
| `machines/engine.ts` | transition-table kernel | guards evaluate in declaration order; `send()` returns a result instead of throwing |
| `machines/{window,task,agent,approval,flow}.ts` | the five lifecycle machines (six diagrams) | every transition is reachable; no dead ends |
| `machines/registry.ts` | machine ↔ document mapping + declared extensions | extensions require a written justification |
| `policy/risk.ts` | action catalogue (risk, reversibility, egress) | unknown action ⇒ high risk + irreversible |
| `policy/redline.ts` | hard-coded prohibitions | no rule, batch or e-stop recovery can override |
| `policy/kernel.ts` | the single authorization gate | order: e-stop → red line → connection → egress → permission → auto-approval → risk |
| `policy/ssrf.ts` | two URL classes | configured bases may be intranet; constructed URLs may not |
| `policy/paths.ts` | normalisation + containment | traversal is rejected, never clamped |
| `policy/attachments.ts` | size/type/count/timeout/ratio limits | limits are data, not constants in a component |
| `security/hash.ts` | SHA-256 + canonical JSON | key order cannot change a fingerprint |
| `security/audit.ts` | append-only hash chain + masking | masking happens before the write |
| `security/vault.ts` | AES-256-GCM sealing | only `tokenRef` ever reaches state |
| `engine/intents.ts` | intent catalogue + `ModelProvider` seam | emits translation keys, never sentences |
| `engine/planner.ts` | plan + dry-run projection | every step already carries a policy decision |
| `engine/cron.ts` | 5-field cron | real `nextRun`, not a display string |
| `engine/scheduler.ts` | reminders, deadlines, task timeouts | pure `now` parameter |
| `engine/flows.ts` | trigger evaluation, auto-pause | failure streak is a transition, not a flag |
| `store/store.ts` | the single writer + persistence | actions are the only way to change state |
| `i18n/` | dictionaries + registration | en/zh key parity is a test |

## 3. State and rendering

The store is a plain class with a version counter:

```ts
const tasks = useAppState((state) => state.tasks); // re-renders on any mutation
const store = useStore();
store.confirmTask(task.id);
```

`useSyncExternalStore` is fed the version number, so every subscriber re-renders on
mutation. At a few hundred records that is cheaper and far less error-prone than
selector memoisation, and it keeps the store usable outside React.

Mutations always follow `mutate → record audit → touch()`. `touch()` bumps the
version and schedules a debounced persist (350 ms) into `localStorage` under a
schema version. `load()` applies forward-only migrations; `flush()` is called on
teardown and in tests.

**Persistence shape.** Everything except transient runtime is persisted: settings,
sessions, messages, plans, tasks, approvals, snapshots, rules, employees, skills,
credentials, memories, the audit chain, notifications, flows, models, network
exits, backups, window state and the job queue. Jobs carry absolute `dueAt`
timestamps, so a reload resumes in-flight work instead of dropping it.

## 4. Execution model

There is no server. Work advances through a job queue drained by a one-second tick:

```
sendPrompt ─▶ plan job (700 ms)
                │  materialise plan: policy decision per step
                ▼
        awaitingConfirm ──confirm──▶ executing ──▶ step job (≈900 ms/step)
                │                                  │
                └─ needs approval ─▶ awaitingApproval ──approve──▶ executing
                                                   │
                          approval timeout ────────┴──▶ cancelled | compensating
```

* Every step is re-authorized immediately before it runs (`scheduleNextStep`), which
  is the TOCTOU check the spec requires — the same request, the same policy, a
  second look.
* A step that needs approval stops the queue; approving resumes *from that step*.
* Rollback and compensation are their own jobs so a reload cannot lose them.
* `tick()` also drains approval reminders/deadlines and evaluates flow triggers.

## 5. Where to extend

| Want to… | Touch |
| --- | --- |
| add an action the employees can take | `core/policy/risk.ts` catalogue, then a step template in `core/engine/intents.ts` |
| add a lifecycle state | the machine + `machines/registry.ts` aliases + the document |
| add a UI surface | `src/features/<name>/`, route in `app/App.tsx`, strings in a co-located `strings.ts` |
| connect a real model | implement `ModelProvider` and swap it in `store.materialisePlan` |
| connect a real service | implement a connector behind `authorize()`; keep the token in the vault |
| change persistence | `store.load()/flush()` only |

## 6. Performance notes

* First interactive paint is dominated by one 886 kB chunk (252 kB gzip). Route-level
  code splitting is the top item in `DECISIONS.md` Part 4.
* The chat thread re-renders on every store bump; the typewriter runs on a 16 ms
  interval for the newest assistant message only.
* Lists are not virtualised. With the seeded data (tens of rows) this is
  imperceptible; a workspace with thousands of audit events would need it.
* Budgets from §12: first chat response < 800 ms excluding inference (met — planning
  is local), UI interaction < 100 ms (met), global summon < 300 ms (Electron-side;
  the preview simulates the key press).
