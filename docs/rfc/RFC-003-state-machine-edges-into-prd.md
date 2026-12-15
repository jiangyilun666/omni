# RFC-003 · Folding the state-machine extensions back into the PRD

| | |
|---|---|
| Status | **Proposed** (implementation already behaves this way; the PRD text is the gap) |
| Date | 2026-12-13 |
| Affects | §2.3, §2.5.1, §2.5.2, §2.5.3, §6.3 |
| Effect | retires **11** declared code extensions → **0**, so the PRD and the transition tables become the same edge set |

## Problem

`src/core/machines/registry.ts` declares eleven transitions that exist in code but are
not drawn in the design document. Each has a written justification, and the drift test
refuses an undeclared edge — so nothing is hidden. But eleven extensions is a signal,
not a detail: it means the diagrams and the implementation describe two slightly
different machines, and every future reviewer will rediscover the difference.

They are not eleven independent disagreements. They are **five** textual gaps in the
document, each repeated over several states:

| Amendment | Gap | Extensions currently carrying it |
|---|---|---|
| A1 | §2.3 level 1 ("manually hidden → minimising must not pop the capsule") has no destination in diagram A | 1 (window) |
| A2 | The summon key's 3-state rule (§2.3) is unreachable from `主窗口隐藏` and `胶囊手动隐藏` | 2 (window) |
| A3 | No `[*] → 停用`: a disabled employee returns to `待命` on a restart | 1 (agent) |
| A4 | Process exit is drawn as one `[*] → 离线` edge, which cannot carry the source state needed to restore `值守`/`停用` | 6 (agent) |
| A5 | §6.3 offers "补偿动作(可补偿)" in the task detail, but §2.5.2 has no compensation edge out of `成功` | 1 (task) |

## Amendments

Each block is written to be pasted into the document. They are deliberately minimal:
they add the missing edges and say why, without restructuring any diagram.

### A1 — §2.5.1 图 A, after `主窗口显示 --> 胶囊显示`

```mermaid
主窗口显示 --> 主窗口隐藏: 最小化(胶囊已手动隐藏,§2.3 一级优先)
```

> 说明：当胶囊处于「手动隐藏」时，最小化**不弹胶囊**（§2.3 一级优先），窗口转入隐藏态；
> 恢复入口仍为托盘/设置。

### A2 — §2.5.1 图 A, add two edges

```mermaid
主窗口隐藏 --> mini显示: 全局键
胶囊手动隐藏 --> mini显示: 全局键
```

> 说明：唤醒键是**一个物理键、三态**（§2.3）。主窗口隐藏或胶囊手动隐藏时按下它必须
> 唤起 mini，否则「未显示→显示并聚焦」分支不可达。

### A3 — §2.5.3, add one initial edge

```mermaid
[*] --> 停用: 启动(上次为停用)
```

> 说明：首次启动或导入配置时没有「离线」标记，停用员工不得被恢复为待命。

### A4 — §2.5.3, replace the isolated `[*] --> 离线` with an exit set

```mermaid
待命 --> 离线: 应用退出
工作中 --> 离线: 应用退出
值守 --> 离线: 应用退出
暂停 --> 离线: 应用退出
错误 --> 离线: 应用退出
停用 --> 离线: 应用退出
```

> 说明：退出必须携带**来源状态**，否则下次启动无法恢复「值守」与「停用」。
> 原图用一个 `[*] → 离线` 表达「所有活动态 → 离线」，mermaid 无法这样画，故逐条展开。

### A5 — §2.5.2, add one edge out of `成功`

```mermaid
成功 --> 补偿中: 用户要求补偿(可补偿)
```

> 说明：§6.3 在任务详情同时提供「撤销(仅可逆)」与「补偿动作(可补偿)」。原图只有
> `成功 → 回滚中`（仅可逆）与 `成功 → 人工处理`（不可逆），可补偿类无可达边。

## Consequence

- The eleven `specAmendment` markers in `registry.ts` point at these five blocks; once
  the PRD is patched, the `extensions` arrays become **empty** and the drift test's
  "no undeclared edges" check covers the whole machine with no exceptions.
- Until then the markers keep the backlog visible: the drift test **fails** if an
  extension does not name an amendment, so a future gap cannot be parked silently.

## Why not just delete the extensions

Because the behaviour is required — each one fixes a real hole that a five-round review
had already tried to close (e.g. A4 is what lets a restart restore 值守). Deleting them
would reintroduce the defects the tests were written to prevent. The document is what
should move.
