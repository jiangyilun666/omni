/**
 * Small helpers shared by the task and observability surfaces.
 *
 * Everything here is derived from `src/core` — no rule is re-implemented in the
 * UI. `taskCtx` only transposes the persisted task onto the machine's context
 * shape, and the tone maps are presentation, not policy.
 */
import { useEffect, useState } from 'react';
import type { Approval, AuditEvent, Step, Task, TaskStatus } from '../../core/types';
import type { TaskCtx } from '../../core/machines/task';
import { defaultTaskCtx } from '../../core/machines/task';
import { TERMINAL } from '../../core/machines/engine';
import type { BadgeTone } from '../../design/ui';

/** The exact context the task machine expects, derived from a persisted task. */
export function taskCtx(task: Task): TaskCtx {
  return defaultTaskCtx({
    reversibility: task.reversibility,
    hasReversibleSideEffects: task.hasReversibleSideEffects,
    hasCompensableSideEffects: task.hasCompensableSideEffects,
    prePauseState: task.prePauseState,
  });
}

/**
 * The task machine closes an archived task at its terminal sentinel (§2.5.2).
 * The record is kept (never deleted) so audit history stays inspectable; the
 * lists just stop showing it.
 */
export function isArchived(task: Task): boolean {
  return (task.status as string) === TERMINAL;
}

/** Status → badge tone, straight from the design contract §5. */
export function taskStatusTone(status: TaskStatus | string): BadgeTone {
  switch (status) {
    case 'succeeded':
    case 'rolledBack':
    case 'compensated':
      return 'success';
    case 'failed':
    case 'timedOut':
    case 'rollbackFailed':
    case 'compensationFailed':
    case 'manual':
      return 'danger';
    case 'awaitingApproval':
    case 'inApproval':
    case 'awaitingConfirm':
    case 'paused':
      return 'warn';
    case 'executing':
    case 'rollingBack':
    case 'compensating':
      return 'accent';
    default:
      return 'neutral';
  }
}

export function stepStatusTone(status: Step['status']): BadgeTone {
  switch (status) {
    case 'done':
      return 'success';
    case 'failed':
      return 'danger';
    case 'awaitingApproval':
      return 'warn';
    case 'running':
      return 'accent';
    default:
      return 'neutral';
  }
}

export function resultTone(result: AuditEvent['result']): BadgeTone {
  switch (result) {
    case 'success':
      return 'success';
    case 'failure':
    case 'blocked':
      return 'danger';
    case 'pending':
      return 'warn';
    default:
      return 'neutral';
  }
}

/** An approval is per step; frozen/pending ones are the interesting ones. */
export function findApprovalForStep(
  approvals: readonly Approval[],
  taskId: string,
  stepId: string,
): Approval | undefined {
  const matching = approvals.filter((entry) => entry.taskId === taskId && entry.stepId === stepId);
  return (
    matching.find((entry) => entry.status === 'pending' || entry.status === 'reviewing' || entry.status === 'frozen') ??
    matching[0]
  );
}

/** Elapsed time of a step, when both ends exist. */
export function stepDuration(step: Step): number | undefined {
  if (typeof step.startedAt !== 'number') return undefined;
  const end = typeof step.finishedAt === 'number' ? step.finishedAt : undefined;
  if (end === undefined) return undefined;
  return Math.max(0, end - step.startedAt);
}

/**
 * Audit events carry no duration of their own; the step they describe does.
 * Match by stepId first, then by the same action inside the same task, and
 * never invent a number when neither matches.
 */
export function eventDurationMs(event: AuditEvent, task: Task | undefined): number | undefined {
  if (!task) return undefined;
  const byId = event.stepId ? task.steps.find((step) => step.id === event.stepId) : undefined;
  const step = byId ?? task.steps.find((entry) => entry.action === event.action && entry.status === 'done');
  return step ? stepDuration(step) : undefined;
}

/** Blob + object URL download. No network, no server route. */
export function downloadJson(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The store hydrates synchronously, but the surface still owes the user a
 * skeleton instead of a flash of "empty" before the first paint settles.
 */
export function useInitialLoading(delayMs = 320): boolean {
  // In a server render there is no first frame to protect, and effects never
  // run, so start settled. In the browser the skeleton still covers the mount.
  const [loading, setLoading] = useState(() => typeof window !== 'undefined');
  useEffect(() => {
    const handle = window.setTimeout(() => setLoading(false), delayMs);
    return () => window.clearTimeout(handle);
  }, [delayMs]);
  return loading;
}

/** A masked request is a description, not a secret: show it as JSON. */
export function maskedJson(params: Record<string, unknown>): string {
  return JSON.stringify(params, null, 2);
}
