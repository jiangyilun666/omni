/**
 * Task lifecycle machine — §2.5.2, all 54 edges.
 *
 * Guard policy: callers dispatch *semantic* events (`cancel`, `approvalTimeout`,
 * `undo`) and the machine picks the branch from the recorded side-effect facts.
 * That is what keeps "取消→已取消 / 取消→回滚中" from being decided in a React
 * component, and what makes the §14.3 matrix testable edge by edge.
 */
import { createMachine, INITIAL, TERMINAL, t, type Transition } from './engine';
import type { Reversibility, TaskPrePauseState, TaskStatus } from '../types';

export interface TaskCtx {
  reversibility: Reversibility;
  /** Any executed step left a side effect a reverse action can undo. */
  hasReversibleSideEffects: boolean;
  /** Any executed step left a side effect that needs a compensating action. */
  hasCompensableSideEffects: boolean;
  prePauseState?: TaskPrePauseState;
}

/**
 * §2.5.2 note: "拒绝→补偿中" 的副作用来自前序已执行步骤。Any executed side effect
 * counts here — reversible ones are unwound by the compensation run as well — so the
 * branch is "did anything already run", not "is it strictly irreversible".
 */
export const hasPriorSideEffects = (c: TaskCtx): boolean => c.hasReversibleSideEffects || c.hasCompensableSideEffects;

export function defaultTaskCtx(overrides: Partial<TaskCtx> = {}): TaskCtx {
  return {
    reversibility: 'reversible',
    hasReversibleSideEffects: false,
    hasCompensableSideEffects: false,
    ...overrides,
  };
}

export const taskStatuses: readonly TaskStatus[] = [
  'queued',
  'planning',
  'awaitingInput',
  'awaitingConfirm',
  'awaitingApproval',
  'inApproval',
  'executing',
  'paused',
  'succeeded',
  'failed',
  'timedOut',
  'rollingBack',
  'rolledBack',
  'rollbackFailed',
  'compensating',
  'compensated',
  'compensationFailed',
  'manual',
  'cancelled',
];

/** Statuses that still occupy an agent / count as "running" for quit prompts. */
export const activeTaskStatuses: readonly TaskStatus[] = [
  'queued',
  'planning',
  'awaitingInput',
  'awaitingConfirm',
  'awaitingApproval',
  'inApproval',
  'executing',
  'paused',
];

export const terminalTaskStatuses: readonly TaskStatus[] = ['rolledBack', 'compensated', 'cancelled', 'manual'];

const transitions: Transition<TaskCtx>[] = [
  t(INITIAL, 'dispatch', 'queued', 'task created'),

  t('queued', 'schedule', 'planning', 'scheduler picks it up'),
  // RFC-005: a planner that needs an answer before it can plan safely asks, waits, and
  // plans again with the answer. Clarification never executes a step or raises an approval.
  t('planning', 'clarify', 'awaitingInput', 'planner asked the user a question'),
  t('awaitingInput', 'answer', 'planning', 'user answered — plan again with the answer'),
  t('awaitingInput', 'cancel', 'cancelled', 'user cancels while answering'),
  t('awaitingInput', 'estop', 'paused', 'e-stop while waiting for an answer'),

  t('planning', 'planMediumRisk', 'awaitingConfirm', 'plan contains medium risk'),
  t('planning', 'planHighRisk', 'awaitingApproval', 'plan contains high risk'),
  t('planning', 'planLowRisk', 'executing', 'low risk / already authorised'),

  t('awaitingConfirm', 'confirm', 'executing', 'user approves the plan'),
  t('awaitingConfirm', 'reject', 'cancelled', 'user rejects the plan'),
  t('awaitingConfirm', 'estop', 'paused', 'e-stop'),

  t('awaitingApproval', 'openApproval', 'inApproval', 'user opens the approval detail'),
  t('awaitingApproval', 'autoApproveHit', 'executing', 'auto-approval rule hit (direct, only current step)'),
  t('awaitingApproval', 'estop', 'paused', 'e-stop, approval frozen'),
  t('awaitingApproval', 'approvalTimeout', 'cancelled', 'timeout rejection, no prior side effect', (c) => !hasPriorSideEffects(c)),
  t('awaitingApproval', 'approvalTimeout', 'compensating', 'timeout rejection, prior steps had side effects', (c) => hasPriorSideEffects(c)),

  t('inApproval', 'approveStep', 'executing', 'approved, resume from current step'),
  t('inApproval', 'reject', 'cancelled', 'rejected', (c) => !hasPriorSideEffects(c)),
  t('inApproval', 'reject', 'compensating', 'rejected, side effects came from earlier steps', (c) => hasPriorSideEffects(c)),
  t('inApproval', 'estop', 'paused', 'e-stop, approval frozen'),
  t('inApproval', 'approvalTimeout', 'cancelled', 'timeout, no prior side effect', (c) => !hasPriorSideEffects(c)),
  t('inApproval', 'approvalTimeout', 'compensating', 'timeout, prior side effects', (c) => hasPriorSideEffects(c)),

  t('executing', 'stepRisk', 'awaitingApproval', 'a step hits medium/high risk'),
  t('executing', 'pause', 'paused', 'user pause / e-stop'),
  t('executing', 'complete', 'succeeded', 'all steps finished'),
  t('executing', 'fail', 'failed', 'a step errored'),
  t('executing', 'timeout', 'timedOut', 'deadline exceeded'),

  t('paused', 'resume', 'awaitingApproval', 'resume back to awaiting approval', (c) => c.prePauseState === 'awaitingApproval'),
  // RFC-005: resuming a task paused while it was waiting for an answer returns to the
  // question, with the questions intact.
  t('paused', 'resume', 'awaitingInput', 'resume back to waiting for an answer', (c) => c.prePauseState === 'awaitingInput'),
  t('paused', 'resume', 'executing', 'resume back to executing', (c) => c.prePauseState !== 'awaitingApproval' && c.prePauseState !== 'awaitingInput'),

  t('failed', 'retry', 'queued', 'retry'),
  t('timedOut', 'retry', 'queued', 'retry'),

  t('succeeded', 'undo', 'rollingBack', 'user undo, reversible only', (c) => c.reversibility === 'reversible'),
  t('succeeded', 'undo', 'manual', 'irreversible undo request -> manual handling', (c) => c.reversibility !== 'reversible'),
  // GAP-11: §6.3 offers "撤销(仅可逆)" and "补偿动作(可补偿)" side by side in the task
  // detail, but §2.5.2 draws no compensation edge out of 成功. Without it a successful
  // compensable task has no compensable path at all.
  t('succeeded', 'compensate', 'compensating', 'ext: compensate a successful compensable task'),
  t('failed', 'undo', 'rollingBack', 'undo the part already done', (c) => c.reversibility === 'reversible'),
  t('failed', 'compensate', 'compensating', 'compensating action'),
  t('failed', 'manualHandoff', 'manual', 'irreversible with no compensation'),
  t('timedOut', 'undo', 'rollingBack', 'side effects before the timeout', (c) => c.reversibility === 'reversible'),
  t('timedOut', 'compensate', 'compensating', 'compensation needed'),

  t('rollingBack', 'rollbackDone', 'rolledBack', 'reverse actions completed'),
  t('rollingBack', 'rollbackFail', 'rollbackFailed', 'irreversible or reverse action failed'),
  t('compensating', 'compensateDone', 'compensated', 'compensation completed'),
  t('compensating', 'compensateFail', 'compensationFailed', 'compensation failed'),
  t('rollbackFailed', 'toManual', 'manual', 'hand to a human'),
  t('compensationFailed', 'toManual', 'manual', 'hand to a human'),

  t('queued', 'cancel', 'cancelled', 'user cancels'),
  t('planning', 'cancel', 'cancelled', 'user cancels'),
  t('executing', 'cancel', 'cancelled', 'cancel, no reversible side effect', (c) => !c.hasReversibleSideEffects),
  t('executing', 'cancel', 'rollingBack', 'cancel, reversible side effects exist', (c) => c.hasReversibleSideEffects),
  // §2.5.2 note: branch on prePauseState. Anything paused before approval has
  // nothing to roll back, so it cancels immediately.
  t('paused', 'cancel', 'cancelled', 'cancel from paused, awaiting-approval origin or nothing to undo', (c) => c.prePauseState !== 'executing' || !c.hasReversibleSideEffects),
  t('paused', 'cancel', 'rollingBack', 'cancel from paused, was executing with reversible effects', (c) => c.prePauseState === 'executing' && c.hasReversibleSideEffects),

  t('queued', 'estop', 'paused', 'e-stop'),
  t('planning', 'estop', 'paused', 'e-stop'),

  t('succeeded', 'archive', TERMINAL, 'closed'),
  t('cancelled', 'archive', TERMINAL, 'closed'),
  t('rolledBack', 'archive', TERMINAL, 'closed'),
  t('compensated', 'archive', TERMINAL, 'closed'),
  t('manual', 'archive', TERMINAL, 'closed'),
];

export const taskMachine = createMachine<TaskCtx>({
  id: 'task',
  title: 'Task (§2.5.2)',
  initial: INITIAL,
  terminal: TERMINAL,
  states: [INITIAL, ...taskStatuses, TERMINAL],
  transitions,
});

/** Everything the UI may offer for a task, derived — never hand-maintained. */
export const taskActions = [
  'pause',
  'resume',
  'cancel',
  'retry',
  'undo',
  'compensate',
  'toManual',
  'archive',
  'confirm',
  'reject',
] as const;

export type TaskAction = (typeof taskActions)[number];

export function availableTaskActions(status: TaskStatus, ctx: TaskCtx): TaskAction[] {
  return taskActions.filter((action) => taskMachine.can(status, action, ctx));
}

/** Reversibility label drives the "undo vs compensate vs manual" affordance (§6.3). */
export function undoAffordance(
  status: TaskStatus,
  reversibility: Reversibility,
): 'undo' | 'compensate' | 'manual' | 'none' {
  if (status !== 'succeeded' && status !== 'failed' && status !== 'timedOut') return 'none';
  if (reversibility === 'reversible') return 'undo';
  if (reversibility === 'compensable') return 'compensate';
  return 'manual';
}

/** Which of the two §6.3 entries ("撤销" / "补偿动作") the detail page should offer. */
export function compensationEntry(status: TaskStatus, reversibility: Reversibility): 'undo' | 'compensate' | 'manual' | 'none' {
  if (status === 'succeeded') {
    if (reversibility === 'reversible') return 'undo';
    if (reversibility === 'compensable') return 'compensate';
    return 'manual';
  }
  return undoAffordance(status, reversibility);
}
