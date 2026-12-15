/**
 * Automation flow runtime — §6.17 / §2.5.5.
 *
 * V1 triggers are schedule (cron) and condition only; event triggers are
 * explicitly out of scope (§13.0), so there is no webhook handling anywhere in
 * this module.
 */
import type { Flow, FlowStatus } from '../types';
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

export type FireReason = 'schedule' | 'condition';

export function shouldFire(flow: Flow, now: number, metrics: FlowMetrics): FireReason | null {
  if (flow.status !== 'enabled') return null;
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
