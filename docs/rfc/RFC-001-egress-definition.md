# RFC-001 · Narrowing the definition of "egress" (外发)

| | |
|---|---|
| Status | **Accepted** (implementation already ships this behaviour) |
| Date | 2026-12-13 |
| Author | Engineering, during V1 build |
| Affects | §7.2 rule ④, §6.4 auto-approval exclusions, `src/core/policy/risk.ts`, `src/core/policy/kernel.ts` |
| Requires PRD edit | §7.2, §6.4 (one sentence each) |

## Problem

§7.2 rule ④ says *"任何数据外发（邮件/HTTP POST/上传）无论风险级别，执行前 Dry-run+确认"*
and §6.4 says an auto-approval rule *"不得覆盖：高风险、不可逆、**外发**、红线"*.

Read literally, **every** call to a remote API is an "HTTP POST" and therefore 外发.
`issue.label`, `mail.label`, `mail.archive` — all of them — would become ineligible
for auto-approval. But auto-approval exists precisely to absorb repetitive,
low-risk, high-volume work; `§6.4` even ships a four-dimensional rule wizard and a
rule list in the UI. If every write is disqualified, the feature can only ever
cover read-only actions, which never need approval. **The feature would be dead
code on arrival, and the document's own §6.4 UI spec would be unimplementable.**

There is a second-order problem: the risk table treats "leaves the machine" as one
axis, but two different things are being conflated:

1. *user content leaves the machine* (a comment body, an uploaded file, a mail) —
   the user's data is now outside their control and cannot be recalled;
2. *a remote system's state changes* (add a label, archive a thread, close an
   issue) — a remote write with **no payload of the user's data**.

Both are remote writes. Only the first is plausibly "数据外发".

## Decision

Define `egress` on an action as:

> **the action transmits user content or an artifact off the machine.**

and keep two separate consequences:

| | `egress = true` | `egress = false` (even if it writes remotely) |
|---|---|---|
| Dry-run before execution | **always** (§7.2 ④) | only if risk ≥ medium |
| Confirmation before execution | **always** | per risk level |
| Eligible for an auto-approval rule | **never** | yes, if risk is low/medium and reversible |
| Risk level | unchanged by this flag | unchanged |

Concretely, the catalogue now classifies:

- `egress: true` — `pr.review`, `pr.comment`, `issue.comment`, `notion.create`,
  `notion.update`, `mail.send`, `deploy.run`, `calendar.create`.
- `egress: false` — `issue.label`, `issue.close`, `mail.label`, `mail.archive`,
  `mail.draft`, `file.*`, `pr.merge` (already high risk), `repo.read`, `pr.list`.

`mail.draft` is deliberately *not* egress: a draft is stored in the user's own
mailbox and is not transmitted to a third party. `mail.send` is.

Belt and braces, independent of the flag: the kernel still refuses to auto-approve
anything that is `high` risk, `irreversible`, `type === 'send'`, `destructive`, or
red-lined (`ruleForbiddenReason()`), and the red-line `credential-egress` rule scans
every outgoing payload for token-shaped material regardless of this flag.

## Consequences

- **Positive**: auto-approval becomes usable for its stated purpose (label, archive,
  close, draft) while never covering anything that moves user content out.
- **Positive**: the two axes stay independent, so risk grading is not distorted.
- **Negative**: "外发" now needs a one-line definition in the PRD, and §6.4's
  exclusion list should read "外发（携带用户内容出本机）" to avoid re-litigating.
- **Risk**: a future connector author may mark a content-bearing action
  `egress: false` by mistake. Mitigation: the catalogue is code-reviewed, every
  action must declare the flag explicitly (there is no default), and the
  `credential-egress` red line catches the dangerous class independently.

## PRD edit (proposed)

> §7.2 ④ 修改为：「任何**携带用户内容离开本机**的操作（邮件、评论、上传、部署），无论风险级别，执行前 Dry-run+确认。仅改变远端系统状态而无内容出机的操作（打标签、归档、关闭、保存草稿）按风险级别处理。」
>
> §6.4 自动批准禁止项中的「外发」后加注：「指携带用户内容的动作，见 §7.2 ④」。

## Implementation

- `src/core/policy/risk.ts` — `ActionDef.egress` with the definition above in a comment.
- `src/core/policy/kernel.ts` — `requiresDryRun = def.egress || def.type === 'send'`; `ruleForbiddenReason()` unchanged.
- Tests: `tests/policy.test.ts` ("a rule can never auto-approve high risk, irreversible, egress or red-line actions") and the seeded rules (`issue.label`, `mail.label`) exercise both sides.
