# Security policy

Omni is a self-hosted desktop application: it runs on your machine, stores your
workspace on your machine, and makes **no network request at all** until you
explicitly configure a model provider or connect a service. The trust model is
the product, so a security report is never treated as noise here.

- **Version covered:** `1.0.0-alpha.1` (see [Supported versions](#supported-versions)).
- **Reporting channel:** private, not public — GitHub **Security → Advisories → Report a vulnerability** on this repository; if that button is unavailable, open a minimal public issue asking the maintainer to enable a private channel and keep details out of it.
- **Disclosure window:** 90 days, coordinated (see [Disclosure window](#disclosure-window)).

## Supported versions

| Version | Status | Supported |
| --- | --- | --- |
| `1.0.x` (alpha series, currently `1.0.0-alpha.1`) | pre-release, single branch `main` | **yes** |
| Anything earlier (pre-release snapshots) | superseded | no — upgrade to the latest `1.0.x` first |

There is one maintained line. Fixes land on `main` and in the next `1.0.x`
pre-release; there are no backports to older pre-releases. Because this is an
alpha, the honest expectation is: reports are read and answered, but there is no
security team, no on-call rotation and no bug bounty.

## Reporting a vulnerability

**Do not open a public issue for a security problem.** Use a private channel:

> Use GitHub **Security → Advisories → Report a vulnerability** on this repository
> (private vulnerability reporting). If the button is not available, open a minimal
> public issue asking the maintainer to enable a private channel — without details.
> Do not put exploit details in a public issue.
>
> Fallback email (if the private report button is unavailable): **3688079239@qq.com**.

Please include:

- the affected version (`1.0.0-alpha.1`) and platform (OS, Electron version if
  the desktop shell is involved);
- the smallest reproduction you can manage — a prompt, a connector response, a
  crafted workspace export, or a test case;
- the impact you believe it has: what an attacker gains, and what they must
  already control to get it;
- optionally, a suggested fix or the commit you would expect to see.

What you can expect:

| Step | Target |
| --- | --- |
| Acknowledgement that the report was received | 5 business days |
| Initial assessment (in scope / severity / next step) | 10 business days |
| Status update | at least every 14 days while the report is open |
| Fix and coordinated disclosure | within the 90-day window below |

Credit is given in the advisory and the release notes unless you ask to stay
anonymous. Please give us the 90 days before publishing details; if a fix is
ready earlier we will coordinate an earlier disclosure with you.

### Safe harbour

Good-faith research on your own installation is welcome: no legal action and no
report to your provider for testing that stays within the scope below and does
not violate privacy, degrade service for others, or exfiltrate real user data.
Do not test against infrastructure you do not own — Omni has no project-run
server to test against.

## In scope

These are the mechanisms the product's claims rest on. A bypass is a
vulnerability, not a bug report.

| Area | What a finding looks like | Code |
| --- | --- | --- |
| Policy kernel | an action executes without passing `authorize()`, or the verdict order (e-stop → red line → connection → egress → permission → rule → risk) can be reordered by input | `src/core/policy/kernel.ts` |
| Red lines | a blocked class of action (self-modification of the policy, credential exfiltration, destructive shell) can be expressed in a way the red-line check misses | `src/core/policy/redline.ts` |
| Vault | plaintext secret recovery without the key, a sealed blob that decrypts under the wrong key, a token rendered or logged in cleartext, a rotation that leaves the old secret readable | `src/core/security/vault.ts` |
| Connector token handling | the bearer token appears in a URL, a redirect target, a log line, a step output, an audit entry or an error string; a forged `Link` header can steer the token to another host | `src/core/connectors/github.ts`, `src/core/connectors/oauth-pkce.ts` |
| Audit chain | a record can be edited, reordered, inserted or deleted without breaking `verifyAuditChain()`; a secret survives masking and lands in the record | `src/core/security/audit.ts` |
| SSRF, the two URL classes | a user-configured base URL is validated as strongly as an untrusted one (breaking self-hosting), or an untrusted URL reaches a private/metadata address, or DNS rebinding defeats the check | `src/core/policy/ssrf.ts` |
| Prompt injection | injected text can make the model produce an action outside the closed intent catalogue, or can widen a permission, skip an approval, or leak a secret — the *containment* claim, not a missing classifier | `src/core/model/types.ts` (`validatePlanPick`), `src/core/engine/intents.ts`, `src/core/policy/kernel.ts` |
| Egress | a request leaves the machine while the shipped default is unconfigured, or a configured exit reaches a host other than the one the user named | `src/core/net/transport.ts` (`FetchTransport`, `RequestLedger`) |
| Attachment handling | a crafted filename or archive escapes its directory, a zip bomb is accepted, a blocked type is executed | `src/core/policy/attachments.ts`, `src/core/policy/paths.ts` |

## Out of scope

- **Local malware running with your privileges.** If an attacker can already read
  your files, inject into your processes or debug the app, Omni's guarantees do
  not apply — the vault protects secrets from *other users of the workspace* and
  from accidental disclosure, not from code you chose to run as yourself.
- Anything that requires the user to run a modified build, disable the
  `safeStorage` encryption flag, or hand over their vault passphrase.
- Missing hardening that is not a bypass (no CSP header, no ASLR, no
  binary-signing enforcement) unless it defeats a claimed control.
- Denial of service from a large workspace or a hostile *model/connector* server
  the user deliberately configured — that server is the user's choice.
- Dependency vulnerabilities with no reachable path in Omni (report them anyway;
  they are handled as maintenance, not as advisories).
- Social engineering, spam, and reports about the `example`/fixture secrets in
  `tests/**` (those are deliberate, allowlisted test data).

## Disclosure window

**90 days** from acknowledgement, or earlier by agreement:

1. We reproduce and assess, then write a minimal fix with a regression test.
2. A `CHANGELOG.md` entry and a GitHub Security Advisory are prepared.
3. On the coordinated date, the advisory, the fix and the credit are published
   together. The release notes link the advisory.
4. If the issue is being exploited in the wild, we shorten the window and tell
   you first. If we cannot fix it in 90 days, we will say so, publish the
   mitigation we do have, and ask for an extension rather than silently blow the
   deadline — with an explicit second date.

## How to verify our claims

None of the above is a promise you have to take on trust. Every claim has code
and a test in this repository; `pnpm verify` runs the tests and the build.

| Claim | Where the code is | Test that proves it |
| --- | --- | --- |
| Every action passes the policy kernel, in the documented order | `src/core/policy/kernel.ts` — `authorize()` | `tests/policy.test.ts` — *policy kernel order (§8.2)* |
| Auto-approval rules can never cover high-risk, irreversible, external-send or red-line actions | `src/core/policy/kernel.ts` — `ruleForbiddenReason()` | `tests/policy.test.ts` — *auto-approval rules (§6.4)* |
| Red lines block the dangerous classes regardless of permission or rules | `src/core/policy/redline.ts` | `tests/policy.test.ts` — *red lines (§7.3)* |
| The audit log is a SHA-256 hash chain; tampering is detectable; secrets are masked **before** the write | `src/core/security/audit.ts` | `tests/security.test.ts` — *hashing (§7.7 / §8.3)*, *audit chain (§7.7)* |
| The vault is AES-256-GCM and plaintext never reaches storage | `src/core/security/vault.ts` | `tests/security.test.ts` — *vault (§6.10 / §7.13)* |
| The SSRF rule really has two classes, and a configured intranet base still works | `src/core/policy/ssrf.ts` | `tests/security.test.ts` — *SSRF — two URL classes (§7.11 / §13.0)* |
| A connector token is only ever a header: never a URL, body, summary or error | `src/core/connectors/github.ts`, `src/core/connectors/oauth-pkce.ts` | `tests/connector-github.test.ts`, `tests/oauth-pkce.test.ts` |
| A model can only choose from the closed intent catalogue; anything else falls back | `src/core/model/types.ts` — `validatePlanPick()`, `src/app/model-port.ts` | `tests/model-planning.test.ts`, `tests/model.test.ts` — *the closed catalogue still wins* |
| A model API key never appears in a chunk, error, detail or audit record — even if the server echoes it | `src/core/model/errors.ts` — `scrubSecret()`, `src/core/model/openai-compatible.ts` | `tests/model.test.ts` — *the API key never leaks*, *redacts an echoed credential* |
| The shipped default makes **zero** network requests; a full task lifecycle is driven by the shared request ledger staying empty | `src/core/net/transport.ts` — `OfflineTransport`, `RequestLedger` | `tests/offline.test.ts` — *mode A*, `tests/architecture.test.ts` — *no `fetch` outside the transport* |
| Every user-visible string exists in English and Chinese, with matching placeholders | `src/core/i18n/base.ts` + feature tables | `tests/ui.test.tsx` — *localisation completeness* |
| The state machines match the design document edge for edge | `src/core/machines/*`, `src/core/machines/registry.ts` | `tests/spec-drift.test.ts`, `tests/machines.test.ts` |

What is **not** proven by a test, stated so the table stays honest:

- prompt-injection **detection** does not exist; the claim is containment (a
  model cannot invent an action, and nothing bypasses the kernel). There is no
  classifier and no test that claims one;
- no live model endpoint and no live GitHub call has been made in CI — those
  paths are tested against protocol-accurate loopback doubles
  (`tests/model.test.ts`, `tests/connector-github.test.ts`) and by
  credential-gated files (`tests/e2e-model.test.ts`, `tests/e2e-github.test.ts`)
  that skip when no credentials are present;
- Electron behaviour is verified on a real binary by hand, not in CI; the
  mock-Electron branch tests are `tests/electron-main.test.ts`.

## Hardening notes for operators

- Keep `vault.mode` on `device` (OS keychain via `safeStorage`) rather than a
  passphrase you will forget; a lost passphrase cannot be recovered.
- Leave every network exit off until you need it; the per-service switches in
  **Settings → Network** are the egress gate the kernel checks.
- Treat `docs/ELECTRON-VERIFICATION.md` as the honest status of the desktop
  layer: it records what was executed on a real binary and what remains
  NOT-VERIFIABLE here.
