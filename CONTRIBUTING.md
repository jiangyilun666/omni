# Contributing to Omni

Omni is the V1 implementation of the `Omni 产品设计文档 V1` design document in
`docs/spec/OMNI-V1.md`. The document is treated as the single source of truth:
where the implementation refines it, the change is recorded in
[`docs/DECISIONS.md`](docs/DECISIONS.md) or an RFC in [`docs/rfc/`](docs/rfc/).

This is a `1.0.0-alpha.1` pre-release maintained by a very small team. That has
two consequences you should know before you invest time:

- issues and pull requests are answered best-effort, not on a service level;
- a change that cannot be verified with a test is very unlikely to be merged.
  "It works on my machine" is not accepted; a failing test that reproduces the
  defect is.

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security
problems go to [SECURITY.md](SECURITY.md), never to a public issue.

## Set up

Prerequisites: **Node.js ≥ 22** (CI uses 24) and **pnpm 12.11.2** — the exact
version is pinned in `package.json` under `packageManager`, so use Corepack
rather than a global pnpm of your own choosing.

```bash
corepack enable
pnpm install --frozen-lockfile

pnpm dev        # preview shell on http://127.0.0.1:4726
pnpm test       # the whole suite (no credentials, no network needed)
pnpm build      # production bundle in dist/
pnpm verify     # typecheck + test + check:docs + check:machines + build

**Never delete `tests/`.** The suite (849 assertions) and the architecture checks are the
project's contract: they are what guarantees that a state-machine edge cannot vanish, that
an animation cannot break its own limits, that every string is translated, and that the
documentation on disk matches the running code. A pull request that removes or weakens a
test needs a written argument in its description and a maintainer's sign-off — a test that
is inconvenient is rarely wrong.
```

The desktop shell is optional and is **not** a dependency of the repository:

```bash
pnpm add -D electron     # or install Electron 33 yourself
pnpm build && pnpm desktop
```

`tools/README.md` explains the QA scripts (screenshots, real-click flows, the
Electron verification harness). They require a local Chromium/Electron via
`NODE_PATH` and `OMNI_ELECTRON`; no path is hard-coded in the repository, and no
tool is part of the app.

### Documentation format

Every Markdown file is **UTF-8 with a BOM and LF line endings**. That is not
cosmetic: without the BOM, Windows viewers that guess the codepage rendered the
Chinese text and em dashes as mojibake. Normalise before committing:

```bash
pnpm normalize:docs          # rewrite
pnpm check:docs              # what CI runs: exits 1 if a file drifted
```

Do not hand-edit `docs/generated/machines.md`; it is generated (see below).

## The non-negotiables

These are enforced by tests in CI. Read them before writing code, not after a red
build.

### 1. A state-machine change must regenerate the reference

The transition tables in `src/core/machines/*.ts` are the source. The six mermaid
diagrams, the §14.3 migration matrix and every declared extension in
`docs/generated/machines.md` are derived from them.

```bash
pnpm gen:machines     # regenerate the document
pnpm check:machines   # what CI runs: fails when the committed file is stale
```

`tests/generated.test.ts` fails on a stale file, so a state-machine change
without the regenerated document is an incomplete change.

### 2. A design-document change must keep the drift test green

`tests/spec-drift.test.ts` parses the mermaid blocks out of
`docs/spec/OMNI-V1.md` and compares them with the transition tables:

- **every drawn edge must exist in code** — deleting an implementation of a
  promised edge fails;
- **every edge in code must be drawn, or declared as a justified extension** in
  `src/core/machines/registry.ts`. A declaration needs both a `why` (more than 30
  characters, printed by the test) and a `specAmendment` naming the PRD amendment
  that will retire it, in the form `RFC-003 §A4`;
- **an edge the document draws that the code intentionally does not have** needs a
  `removals` entry with a `why` and an `rfc` reference. A removal without an RFC
  is not a decision, it is drift.

So a design change is a three-part change: the document, the registry declaration
(if any), and an RFC in `docs/rfc/` that the `specAmendment`/`rfc` field points
at. Nothing may be parked silently; the extension count is a tracked backlog, not
an excuse.

### 3. No new runtime dependency without a recorded decision

The shipped app has two runtime dependencies (React and React DOM) and no
telemetry, no analytics, no router, no state library, no CSS-in-JS. Adding a
runtime dependency needs:

1. an entry in `docs/DECISIONS.md` with the problem, the decision, the
   alternative you rejected and the cost (bundle size, licence, supply chain);
2. a licence compatible with Apache-2.0;
3. a reason why the dependency-free approach in this repository is not enough.

Development-only dependencies are cheaper but still get a sentence in the pull
request. Follow the existing code's style: a small module with a test beats a
package.

### 4. No network access outside the transport

`tests/architecture.test.ts` scans `src/` and fails on `fetch(`, `XMLHttpRequest`
or `new WebSocket` outside `src/core/net/transport.ts`. Every outbound request
goes through the injected `HttpTransport`, because that one choke point is what
makes the three promises checkable:

- the two-class SSRF rule (§7.11) is applied on the way out;
- response size and time are bounded;
- every request is recorded in `RequestLedger`, so "zero network requests by
  default" is a test (`tests/offline.test.ts`) and not a claim.

If you need a protocol, write an adapter that takes an `HttpTransport` — not a
module that reaches for the global.

### 5. Every user-visible string goes through i18n

No English or Chinese sentence in JSX. Register a table next to your feature with
`registerMessages({ en, zh })`, use `t('key')`, and keep the two dictionaries at
**identical key sets with identical interpolation placeholders**. Both are tested
(`tests/ui.test.tsx`), including a "Chinese strings contain Chinese" check and a
scan for untranslated prose.

While you are in the UI:

- **all four states** for every surface: loading (skeleton), empty (guidance +
  action), error (reason + recovery), and the happy path;
- colour comes only from CSS variables in `src/design/tokens.css`; no hardcoded
  hex, no gradients, no glow, no emoji — icons come from `src/design/Icon.tsx`
  (exactly 71 ids, also tested);
- risk is never communicated by colour alone: pair it with an icon and text;
- keyboard reachable, visible focus, ≥ 28 px targets, `aria-label` on icon-only
  buttons.

### 6. `pnpm verify` before you open a pull request

```bash
pnpm verify
```

It runs typecheck, the full test suite, the documentation check, the generated
machine check and the production build — the same steps as CI. A pull request
that changes the suite's expected counts should say why in its description.

## Sending a change

1. **Open an issue first for anything larger than a typo** — especially a new
   dependency, a state-machine edge, a design-document amendment or a change to
   the policy kernel. Agreement first saves a rewrite.
2. **Write the failing test, then the fix.** Every bug fix in this repository has
   a regression test next to it; that is how the bugs listed in
   `docs/DECISIONS.md` Part 3 stayed fixed.
3. **Keep the diff scoped.** One concern per pull request; unrelated reformatting
   makes a security-sensitive review impossible.
4. **Say what you did not verify.** The project's own documentation is explicit
   about credential-gated and NOT-VERIFIABLE items; a pull request that touches a
   network path should say whether anything live was contacted.
5. Contributions are accepted under the repository's licence (Apache-2.0, see
   `LICENSE`). There is no CLA to sign — inbound = outbound.

### Pull-request checklist

- [ ] `pnpm verify` is green locally.
- [ ] New behaviour has a test; a bug fix has a regression test.
- [ ] A state-machine change ran `pnpm gen:machines` and committed the result.
- [ ] A design-document change keeps `tests/spec-drift.test.ts` green, with any
      extension declared (`why` + `specAmendment`) and any removal backed by an RFC.
- [ ] A new runtime dependency has a `docs/DECISIONS.md` entry.
- [ ] No `fetch`/XHR/WebSocket outside the transport.
- [ ] New strings are in both dictionaries, with matching placeholders.
- [ ] New Markdown is normalised (`pnpm normalize:docs`).
- [ ] The description states what was **not** verified.

## Where things live

```
src/core/        domain: types, machines, policy, security, engine, store, i18n
src/design/      tokens.css, base.css, ui.css, Icon.tsx, ui.tsx primitives
src/app/         shell: providers, title bar, sidebar, router, desktop bridge
src/features/    one folder per surface
electron/        main.cjs (windows, tray, hotkey, IPC), preload.cjs (bridge)
docs/            CONTRACTS.md, ARCHITECTURE.md, DECISIONS.md, rfc/, spec/
tests/           vitest (node environment; no DOM needed for the core suites)
tools/           QA scripts; development only, not shipped
```

`docs/CONTRACTS.md` is the short version of all of the above — the rules for
working in `src/`, the shared primitives, and the definition of done for a
surface. When this file and `CONTRACTS.md` disagree, `CONTRACTS.md` wins for UI
work and `docs/DECISIONS.md` wins for a recorded decision.
