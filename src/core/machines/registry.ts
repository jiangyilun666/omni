/**
 * Machine ↔ design-document registry.
 *
 * `tests/spec-drift.test.ts` parses the mermaid blocks out of the authoritative
 * document and compares them to the transition tables here. Consequences:
 *  - an edge deleted from code fails CI (the UI can no longer do something the
 *    spec promises),
 *  - an edge added in code without being declared as an extension also fails CI,
 *  - the six diagrams and the implementation cannot silently diverge again.
 */
import { agentMachine } from './agent';
import { approvalMachine } from './approval';
import { flowMachine } from './flow';
import { taskMachine } from './task';
import { windowMachine, type WindowCtx } from './window';
import { INITIAL, TERMINAL, type Machine } from './engine';

export interface EdgeDecl {
  from: string;
  to: string;
  /** Mandatory justification, printed by the drift test and shown in DECISIONS.md. */
  why: string;
  /**
   * Which PRD amendment retires this extension. An extension is a documented gap
   * waiting to be folded into the design document (§2.5 / §6.3); naming the amendment
   * keeps that backlog visible instead of letting extensions accumulate silently.
   * See docs/rfc/RFC-003-state-machine-edges-into-prd.md.
   */
  specAmendment: string;
}

/** A PRD edge the implementation deliberately no longer has (RFC-004). */
export interface RemovedEdge {
  from: string;
  to: string;
  /** The edge as drawn in the document, for the reader's benefit. */
  prdEdge: string;
  why: string;
  rfc: string;
}

export interface MachineSpecEntry {
  /** Section marker in the design doc, e.g. `2.5.2`. */
  section: string;
  machine: Machine<any>;
  /** Chinese state label in the spec → machine state id. */
  aliases: Record<string, string>;
  /** Edges present in code but absent from the diagrams, each justified. */
  extensions: EdgeDecl[];
  /**
   * Edges the document draws that the code intentionally does not have. Declared so
   * the drift test keeps its teeth: an edge may be missing only with a reason and an
   * RFC, never by accident.
   */
  removals?: RemovedEdge[];
}

const spec = (m: Machine<any>) => m;

/** Window: two diagrams in §2.5.1 share one table. */
const windowAliases: Record<string, string> = {
  主窗口显示: 'mainShown',
  主窗口隐藏: 'mainHidden',
  // 胶囊显示 / 胶囊手动隐藏 are intentionally unmapped: RFC-004 removed the capsule.
  mini显示: 'miniShown',
  mini聚焦: 'miniFocused',
  mini隐藏保留: 'miniHiddenKept',
  mini关闭: 'miniClosed',
  启动恢复: 'startupRestore',
  退出确认: 'quitConfirm',
};

const windowExtensions: EdgeDecl[] = [
  {
    from: 'mainShown',
    to: 'miniShown',
    specAmendment: 'RFC-004 §B2',
    why: 'With the capsule gone, the summon key is the only fast entry, so it must work from the main window too (the PRD only draws it from 胶囊显示). RFC-004 B2 folds this into §2.3.',
  },
  {
    from: 'startupRestore',
    to: 'mainHidden',
    specAmendment: 'RFC-004 §B2',
    why: 'A session that ended in the tray restores hidden instead of opening a window the user did not ask for. The PRD only offers 主窗口显示/胶囊显示 at start; with the capsule gone, "hidden" is the third legitimate outcome. RFC-004 B2 folds this into §2.5.1 diagram B.',
  },
  {
    from: 'miniClosed',
    to: 'mainHidden',
    specAmendment: 'RFC-004 §B2',
    why: 'The PRD sends a just-closed mini window to the capsule. With no capsule the same promise — the app keeps running, the session is in history — is expressed by returning to the tray state instead. RFC-004 B2 folds this into §2.5.1.',
  },
  {
    from: 'mainHidden',
    to: 'miniShown',
    specAmendment: 'RFC-003 §A2',
    why: 'The global key is one physical key with 3-state logic (§2.3). With the main window hidden to the tray the key must still summon mini, otherwise "未显示→显示并聚焦" is unreachable. (GAP-2)',
  },
];

/** Every edge the document draws for the capsule, declared removed (RFC-004). */
const windowRemovals: RemovedEdge[] = [
  {
    from: 'mainShown',
    to: 'capsuleShown',
    prdEdge: '主窗口显示 --> 胶囊显示: 最小化(优先级允许)',
    why: 'Minimising is now a normal OS minimise to the taskbar. The capsule was the most defect-prone surface (window identity, a hidden capsule resurrected by close/minimize, hiding with no tray) and is not what a desktop user expects.',
    rfc: 'RFC-004 §B1',
  },
  {
    from: 'mainHidden',
    to: 'capsuleShown',
    prdEdge: '主窗口隐藏 --> 胶囊显示: 有胶囊显示记录',
    why: 'No capsule form exists; a hidden main window lives in the tray.',
    rfc: 'RFC-004 §B1',
  },
  {
    from: 'mainHidden',
    to: 'capsuleManuallyHidden',
    prdEdge: '主窗口隐藏 --> 胶囊手动隐藏: 仅托盘可用且先前已手动隐藏',
    why: 'The "capsule manually hidden" preference disappeared with the capsule.',
    rfc: 'RFC-004 §B1',
  },
  {
    from: 'capsuleShown',
    to: 'miniShown',
    prdEdge: '胶囊显示 --> mini显示: 点击胶囊/全局键/托盘左键',
    why: 'The capsule click no longer exists; the summon key and the tray now open mini directly (declared as extensions from mainShown/mainHidden).',
    rfc: 'RFC-004 §B2',
  },
  {
    from: 'capsuleShown',
    to: 'mainShown',
    prdEdge: '胶囊显示 --> 主窗口显示: 托盘/菜单打开主窗口',
    why: 'There is no capsule state to leave: the tray opens the main window or the mini window, and the capsule itself no longer exists.',
    rfc: 'RFC-004 §B1',
  },
  {
    from: 'capsuleShown',
    to: 'capsuleManuallyHidden',
    prdEdge: '胶囊显示 --> 胶囊手动隐藏: 拖到边缘/托盘隐藏(不可达时禁止)',
    why: 'There is no floating anchor to drag or hide: the main window is hidden through close or the tray menu, and the mini window through its own controls.',
    rfc: 'RFC-004 §B1',
  },
  {
    from: 'capsuleManuallyHidden',
    to: 'capsuleShown',
    prdEdge: '胶囊手动隐藏 --> 胶囊显示: 仅托盘显示/设置开启',
    why: 'The preference is gone; the tray only shows the main window or mini.',
    rfc: 'RFC-004 §B1',
  },
  {
    from: 'capsuleManuallyHidden',
    to: 'mainShown',
    prdEdge: '胶囊手动隐藏 --> 主窗口显示: 托盘/菜单打开主窗口',
    why: 'There is no capsule state to leave: the tray opens the main window or the mini window, and the capsule itself no longer exists.',
    rfc: 'RFC-004 §B1',
  },
  {
    from: 'miniClosed',
    to: 'capsuleShown',
    prdEdge: 'mini关闭 --> 胶囊显示: 会话入历史,应用继续运行',
    why: 'Closing mini now returns to the tray (`mini关闭 --> 主窗口隐藏`), which is the same promise — the app keeps running — without a floating anchor.',
    rfc: 'RFC-004 §B2',
  },
  {
    from: 'startupRestore',
    to: 'capsuleShown',
    prdEdge: '启动恢复 --> 胶囊显示',
    why: 'Nothing to restore to; a previous tray-hidden session restores hidden.',
    rfc: 'RFC-004 §B1',
  },
  {
    from: 'capsuleShown',
    to: 'quitConfirm',
    prdEdge: '胶囊显示 --> 退出确认: 托盘退出/设置内退出',
    why: 'No capsule state exists, so there is no quit edge out of it.',
    rfc: 'RFC-004 §B1',
  },
  {
    from: 'capsuleManuallyHidden',
    to: 'quitConfirm',
    prdEdge: '胶囊手动隐藏 --> 退出确认: 托盘退出/设置内退出',
    why: 'No capsule state exists, so there is no quit edge out of it.',
    rfc: 'RFC-004 §B1',
  },
];

const taskAliases: Record<string, string> = {
  排队: 'queued',
  规划中: 'planning',
  待确认: 'awaitingConfirm',
  等待审批: 'awaitingApproval',
  审批中: 'inApproval',
  执行中: 'executing',
  暂停: 'paused',
  成功: 'succeeded',
  失败: 'failed',
  超时: 'timedOut',
  回滚中: 'rollingBack',
  已回滚: 'rolledBack',
  回滚失败: 'rollbackFailed',
  补偿中: 'compensating',
  已补偿: 'compensated',
  补偿失败: 'compensationFailed',
  人工处理: 'manual',
  已取消: 'cancelled',
};

const agentAliases: Record<string, string> = {
  待命: 'standby',
  工作中: 'working',
  值守: 'onDuty',
  暂停: 'paused',
  错误: 'error',
  停用: 'disabled',
  离线: 'offline',
};

const agentExtensions: EdgeDecl[] = [
  {
    from: INITIAL,
    to: 'disabled',
    specAmendment: 'RFC-003 §A3',
    why: 'Cold start with a disabled employee. The spec only routes this through 离线 → 停用, which is unreachable on a first boot or after importing a profile; booting straight into 待命 would silently resurrect a disabled employee. (GAP-5)',
  },
  ...(['standby', 'working', 'onDuty', 'paused', 'error', 'disabled'] as const).map((state) => ({
    from: state,
    to: 'offline',
    specAmendment: 'RFC-003 §A4',
    why: 'App exit from an active state. Diagram §2.5.3 encodes this as the isolated [*] → 离线 initial edge because mermaid cannot draw "all states → offline"; the concrete source state is required to restore 值守/停用 correctly on the next boot. (GAP-6)',
  })),
];

const approvalAliases: Record<string, string> = {
  待批: 'pending',
  审批中: 'reviewing',
  已批准: 'approved',
  已拒绝: 'rejected',
  超时拒绝: 'timedOut',
  红线终止: 'redline',
  冻结: 'frozen',
};

const flowAliases: Record<string, string> = {
  禁用: 'disabled',
  启用: 'enabled',
  暂停: 'paused',
  自动暂停: 'autoPaused',
};

export const machineRegistry: MachineSpecEntry[] = [
  {
    section: '2.5.1',
    machine: windowMachine as Machine<WindowCtx>,
    aliases: windowAliases,
    extensions: windowExtensions,
    removals: windowRemovals,
  },
  {
    section: '2.5.2',
    machine: taskMachine,
    aliases: taskAliases,
    extensions: [
      {
        from: 'succeeded',
        to: 'compensating',
        specAmendment: 'RFC-003 §A5',
        why: '§6.3 places "补偿动作(可补偿)" next to "撤销(仅可逆)" in the task detail, but §2.5.2 has no compensation edge out of 成功 — only 撤销→回滚中 and 不可逆→人工处理. Without this edge a successful compensable task cannot be compensated from the UI at all. (GAP-11)',
      },
      {
        from: 'planning',
        to: 'awaitingInput',
        specAmendment: 'RFC-005 §A1',
        why: 'The planner may need an answer before a plan is safe (a vague request, or a question from the model planner). The PRD has no waiting-for-input state, so §2.5.2 gains one: planning → 等待回答. Clarification never executes a step and never raises an approval.',
      },
      {
        from: 'awaitingInput',
        to: 'planning',
        specAmendment: 'RFC-005 §A1',
        why: 'When the user answers, the task goes back to planning with the answer appended to the prompt; this is the only way out of 等待回答 other than cancellation or e-stop.',
      },
      {
        from: 'awaitingInput',
        to: 'cancelled',
        specAmendment: 'RFC-005 §A1',
        why: 'The user may give up while answering a question; a task in 等待回答 must be cancellable, otherwise it would occupy the employee forever.',
      },
      {
        from: 'awaitingInput',
        to: 'paused',
        specAmendment: 'RFC-005 §A1',
        why: 'Emergency stop freezes every active task, including one waiting for an answer; the question is preserved for resume.',
      },
      {
        from: 'paused',
        to: 'awaitingInput',
        specAmendment: 'RFC-005 §A1',
        why: 'Resuming a task that was paused while waiting for an answer must return to the question with its questions intact, not to executing; prePauseState remembers the origin.',
      },
    ],
  },
  { section: '2.5.3', machine: agentMachine, aliases: agentAliases, extensions: agentExtensions },
  { section: '2.5.4', machine: approvalMachine, aliases: approvalAliases, extensions: [] },
  { section: '2.5.5', machine: flowMachine, aliases: flowAliases, extensions: [] },
];

export { INITIAL, TERMINAL };
