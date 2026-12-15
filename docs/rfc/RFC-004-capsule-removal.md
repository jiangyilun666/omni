# RFC-004 · Remove the capsule form

| | |
|---|---|
| Status | **Accepted and implemented** (code, tests, shell and generated reference are all on this model) |
| Date | 2026-12-13 |
| Supersedes | §2.2 rule 1, §2.3 priority level table (partially), §2.5.1 diagrams A + B (partially) |
| Effect | removes the `胶囊显示` / `胶囊手动隐藏` state pair and 12 drawn edges; the window machine drops from 10 states to 8 and from 34 edges to 24 |

## Why

The capsule was a 236×44 floating window pinned to the top of the screen that appeared
when the main window was minimised, and was the only anchor from which the mini window
could be opened. It cost far more than it returned:

1. **It was the most defect-prone surface in the product.** Of the twelve defects the
   real-Electron runs found, five were about window identity or the capsule: a window
   that did not know which form it was (F1), three renderers fighting over one persisted
   window record, a hidden capsule resurrected by close/minimize (F2), hiding a capsule
   with no tray entry (F7), and a dedicated mini window rendering at the wrong offset.
2. **It fights the platform.** On Windows a "minimise" that produces a floating overlay
   instead of a taskbar entry is not what anyone expects; on macOS the same gesture is
   the Dock. The product is a desktop app, not a widget runner.
3. **It duplicated a capability the tray already has.** Every capsule action (open main,
   open mini, pause, settings, quit) already exists in the tray menu, and the summon key
   already provides the "one key from anywhere" affordance the capsule was standing in
   for.
4. **It required priority arbitration nobody can see.** §2.3's level-1 rule ("a manually
   hidden capsule must not be re-shown by a minimise") exists only because two
   independent window-lifecycle signals had to be reconciled. Remove one of them and the
   rule has nothing to arbitrate.

The product owner's decision was to delete it rather than keep paying for it.

## What the window model is now

Three forms, one anchor, no floating overlay:

| Form | How it appears | How it goes away |
|---|---|---|
| main window | launch, tray "Open Omni", `openMain`, mini expand | close → hidden to tray; minimise → native taskbar minimise |
| tray entry | always, while the process runs | quit |
| mini window | summon key, tray "Open mini window" | Esc / X / expand |

**Minimising is no longer a state.** It is `BrowserWindow.minimize()` — the OS owns it,
the renderer tracks nothing, and there is no transition that can get it wrong. This is
the single biggest simplification: half of the old machine's edges existed to model a
gesture the platform already models correctly.

New machine (`src/core/machines/window.ts`):

```
__init ─start→ startupRestore ─restore→ mainShown | mainHidden
mainShown ─closeMain(tray)→ mainHidden ─openMain→ mainShown
mainShown | mainHidden ─globalKey→ miniShown | miniFocused | miniHiddenKept
mini* ─closeMini→ miniClosed ─sessionArchived→ mainHidden
mini* / main* ─quitRequest→ quitConfirm ─confirmQuit→ __end
```

## What changed in the document (paste-ready)

### B1 — §2.2 rule 1

**Was:** 最小化后主窗口消失，出现「胶囊」；关闭主窗口不退出。

**Now:**

> 最小化 = 系统任务栏最小化（原生行为，应用不改变窗口形态）。关闭主窗口 = 收进托盘，
> 进程继续运行，托盘菜单是唯一恢复入口。没有常驻浮层。

### B2 — §2.5.1 图 A + B

Delete every transition whose source or target is `胶囊显示` / `胶囊手动隐藏`, and add
the three edges that replace them:

```mermaid
主窗口显示 --> mini显示: 全局键
主窗口隐藏 --> mini显示: 全局键
mini关闭 --> 主窗口隐藏: 会话入历史，应用继续运行(托盘)
启动恢复 --> 主窗口隐藏: 上次收在托盘
```

`src/core/machines/registry.ts` lists all twelve removed edges with the reason and this
RFC number, and the drift test accepts a drawn edge only if it exists in code **or** is
declared removed — so the document and the code stay reconcilable while this RFC is
merged.

### B3 — §2.3 priority table

Level 1 (「胶囊已手动隐藏时，最小化不得弹胶囊」) is deleted: there is no capsule.
Levels 2–5 (tray availability, mini focus, quit confirmation) are unchanged.

### B4 — §6.x / §7.x copy

Any string that promises a capsule must go. The i18n keys
`tray.showCapsule` / `tray.hideCapsule` / `window.capsuleHint` were removed;
`window.minimize` is now just "Minimize"; `window.closeKeepsRunning` says the app keeps
running **in the tray**.

## Migration

Profiles written before this change may persist `lastSessionState: capsuleShown` or
`capsuleManuallyHidden`. `load()` normalises both to `mainHidden`, so an upgrade keeps the
app in the background instead of opening a window the user did not ask for. There is no
data loss: sessions, tasks and audit records are untouched.

## Verification

- State machine: 43 machine assertions including a reachability walk over the new edge
  set; the drift test now also fails if any removal lacks a reason or an RFC reference.
- Shell: 36 mock-Electron tests; the real binary drives launch → tray → summon key →
  mini → expand → close-to-tray → safeStorage on this host.
- The old capsule checks in the real-binary harness are gone; "no capsule window exists"
  is now an assertion rather than an absence of coverage.

## What we gave up

A user who minimises now has to reach for the taskbar or the tray instead of the top of
the screen. That is the accepted cost: the summon key (Ctrl+Alt+O) is the product's
answer to "get me there without hunting", and it works from every state.
