/**
 * Automation flow runtime — §6.17 / §2.5.5.
 *
 * V1 triggers are schedule (cron) and condition only; event triggers are
 * explicitly out of scope (§13.0), so there is no webhook handling anywhere in
 * this module.
 */
import type { Agent, Approval, Flow, FlowStatus, FlowStep, Notification, Task } from '../types';
import { ACTION_CATALOG } from '../policy/risk';
import { nextCronRun } from './cron';

export const FLOW_FAILURE_THRESHOLD = 3;

export interface FlowMetrics {
  [key: string]: number;
}

const CONDITION = /^\s*([a-zA-Z][\w.]*)\s*(>=|<=|==|>|<)\s*(-?\d+(?:\.\d+)?)\s*$/;

export function evaluateCondition(expression: string, metrics: FlowMetrics): { ok: boolean; value?: number; supported: boolean } {
  const match = CONDITION.exec(expression);
  if (!match) return { ok: false, supported: false };
  const [, metric, operator, raw] = match;
  const value = metrics[metric as string];
  if (value === undefined) return { ok: false, supported: true };
  const threshold = Number(raw);
  switch (operator) {
    case '>':
      return { ok: value > threshold, value, supported: true };
    case '>=':
      return { ok: value >= threshold, value, supported: true };
    case '<':
      return { ok: value < threshold, value, supported: true };
    case '<=':
      return { ok: value <= threshold, value, supported: true };
    case '==':
      return { ok: value === threshold, value, supported: true };
    default:
      return { ok: false, value, supported: false };
  }
}

export type FireReason = 'schedule' | 'condition' | 'retry';

export function shouldFire(flow: Flow, now: number, metrics: FlowMetrics): FireReason | null {
  if (flow.status !== 'enabled') return null;
  // A scheduled retry for a failed run takes precedence over the next regular trigger.
  if (flow.retryAt !== undefined && now >= flow.retryAt) return 'retry';
  if (flow.trigger.kind === 'schedule') {
    if (flow.nextRun !== undefined && now >= flow.nextRun) return 'schedule';
    return null;
  }
  const verdict = evaluateCondition(flow.trigger.expression, metrics);
  return verdict.ok ? 'condition' : null;
}

export function computeNextRun(flow: Flow, from: number): number | undefined {
  if (flow.trigger.kind !== 'schedule') return undefined;
  const next = nextCronRun(flow.trigger.cron, new Date(from));
  return next ? next.getTime() : undefined;
}

export interface RunOutcome {
  status: FlowStatus;
  failureStreak: number;
  autoPauseReason?: Flow['autoPauseReason'];
  /** Set when the streak crosses the threshold, so the caller can notify. */
  pausedNow: boolean;
}

export function applyRunResult(
  flow: Flow,
  result: 'success' | 'failed',
  estopActive: boolean,
): RunOutcome {
  if (estopActive) {
    return { status: 'autoPaused', failureStreak: flow.failureStreak, autoPauseReason: 'estop', pausedNow: flow.status !== 'autoPaused' };
  }
  if (result === 'success') {
    return { status: flow.status, failureStreak: 0, pausedNow: false };
  }
  const streak = flow.failureStreak + 1;
  if (streak >= FLOW_FAILURE_THRESHOLD) {
    return { status: 'autoPaused', failureStreak: streak, autoPauseReason: 'failureStreak', pausedNow: true };
  }
  return { status: flow.status, failureStreak: streak, pausedNow: false };
}

/**
 * §6.17: a flow inherits the creator's permissions and stores a snapshot at
 * creation time; anything missing at run time is FLOW_PERMISSION_REVOKED.
 */
export function permissionSnapshotDrift(snapshot: readonly string[], current: readonly string[]): string[] {
  return snapshot.filter((permission) => !current.includes(permission));
}


/**
 * Live condition metrics — the numbers a condition trigger is allowed to read.
 *
 * These are derived from workspace state (never invented): pending approvals,
 * tasks, unread notifications, enabled flows. Connector-scoped numbers such as
 * "unread mail" are deliberately absent — a condition referencing one evaluates
 * to "missing" until a real integration supplies it, rather than a fake constant.
 */
export interface FlowMetricInput {
  approvals: readonly Pick<Approval, 'status'>[];
  tasks: readonly Pick<Task, 'status'>[];
  notifications: readonly Pick<Notification, 'read'>[];
  flows: readonly Pick<Flow, 'status'>[];
}

export function flowMetrics(input: FlowMetricInput): FlowMetrics {
  const count = (items: readonly { status: string }[], allowed: Set<string>): number =>
    items.filter((item) => allowed.has(item.status)).length;
  const statuses = (items: readonly { status: string }[]): readonly { status: string }[] => items;
  return {
    pending_approvals: count(statuses(input.approvals as readonly { status: string }[]), new Set(['pending', 'reviewing'])),
    active_tasks: count(
      statuses(input.tasks as readonly { status: string }[]),
      new Set(['queued', 'planning', 'awaitingInput', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing']),
    ),
    queued_tasks: count(statuses(input.tasks as readonly { status: string }[]), new Set(['queued', 'planning'])),
    failed_tasks: count(statuses(input.tasks as readonly { status: string }[]), new Set(['failed'])),
    unread_notifications: input.notifications.filter((notification) => !notification.read).length,
    enabled_flows: count(statuses(input.flows as readonly { status: string }[]), new Set(['enabled'])),
  };
}

/**
 * Structural validation of a flow action before anything is dispatched. Agent
 * existence/permission is checked by the store (it owns the fleet).
 */
export function validateFlowStep(step: FlowStep): { ok: boolean; errorCode?: 'FLOW_INVALID_ACTION' | 'FLOW_UNKNOWN_ACTION' } {
  if (step.kind === 'dispatchAgent') {
    if (!step.agentId || !step.agentId.trim() || !step.intentId || !step.intentId.trim()) return { ok: false, errorCode: 'FLOW_INVALID_ACTION' };
    return { ok: true };
  }
  if (step.kind === 'notify') {
    const title = step.params.title;
    if (typeof title !== 'string' || title.trim().length === 0 || title.length > 200) return { ok: false, errorCode: 'FLOW_INVALID_ACTION' };
    return { ok: true };
  }
  if (!step.connector || !step.action || !step.action.trim()) return { ok: false, errorCode: 'FLOW_INVALID_ACTION' };
  if (!ACTION_CATALOG[step.action]) return { ok: false, errorCode: 'FLOW_UNKNOWN_ACTION' };
  if (!step.params || typeof step.params !== 'object' || Array.isArray(step.params)) return { ok: false, errorCode: 'FLOW_INVALID_ACTION' };
  return { ok: true };
}
