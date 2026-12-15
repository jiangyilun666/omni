/**
 * Task replay: a chronological, read-only reconstruction of what happened to a task
 * from the stored task, its approvals and its audit events. Nothing is recomputed from
 * prompts or network — every entry points at a persisted timestamp.
 */
import type { Approval, AuditEvent, Task } from '../types';

export type ReplayKind =
  | 'created'
  | 'planned'
  | 'clarified'
  | 'clarifyAnswered'
  | 'approvalRequested'
  | 'approved'
  | 'rejected'
  | 'approvalTimeout'
  | 'blocked'
  | 'stepStarted'
  | 'stepFinished'
  | 'stepFailed'
  | 'cancelled'
  | 'archived'
  | 'event';

export type ReplayTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger';

export interface ReplayEvent {
  id: string;
  at: number;
  kind: ReplayKind;
  tone: ReplayTone;
  source: 'task' | 'audit' | 'step' | 'approval';
  stepIndex?: number;
  stepTitleKey?: string;
  /** Raw action / audit code worth showing verbatim (masked audit data only). */
  detail?: string;
  errorCode?: string;
}

const SKIPPED_AUDIT = new Set(['connector.simulatedFallback']);

const TONES: Record<AuditEvent['result'], ReplayTone> = {
  success: 'ok',
  failure: 'danger',
  blocked: 'danger',
  pending: 'warn',
};

function stepOf(task: Task, stepId: string | undefined): { stepIndex: number; stepTitleKey: string } | null {
  if (!stepId) return null;
  const step = task.steps.find((entry) => entry.id === stepId);
  return step ? { stepIndex: step.index, stepTitleKey: step.titleKey } : null;
}

function mapAudit(event: AuditEvent, task: Task): ReplayEvent | null {
  if (SKIPPED_AUDIT.has(event.action)) return null;
  const step = stepOf(task, event.stepId);
  const base = {
    id: `audit-${event.id}`,
    at: event.ts,
    source: 'audit' as const,
    ...(step ?? {}),
    ...(event.errorCode ? { errorCode: event.errorCode } : {}),
  };
  switch (event.action) {
    case 'task.plan':
      return event.result === 'blocked'
        ? { ...base, kind: 'blocked', tone: 'danger', detail: 'task.plan' }
        : { ...base, kind: 'planned', tone: 'accent', detail: 'task.plan' };
    case 'task.clarify':
      return { ...base, kind: 'clarified', tone: 'warn', detail: 'task.clarify' };
    case 'task.clarify.answer':
      return { ...base, kind: 'clarifyAnswered', tone: 'accent', detail: 'task.clarify.answer' };
    case 'approval.raise':
      return { ...base, kind: 'approvalRequested', tone: 'warn', detail: 'approval.raise' };
    case 'approval.approve':
      return { ...base, kind: 'approved', tone: 'ok', detail: 'approval.approve' };
    case 'approval.reject':
      return { ...base, kind: 'rejected', tone: 'danger', detail: 'approval.reject' };
    case 'approval.timeout':
      return { ...base, kind: 'approvalTimeout', tone: 'warn', detail: 'approval.timeout' };
    case 'task.cancel':
      return { ...base, kind: 'cancelled', tone: 'danger', detail: event.errorCode ?? 'task.cancel' };
    case 'task.archive':
      return { ...base, kind: 'archived', tone: 'neutral', detail: 'task.archive' };
    case 'task.toManual':
      return { ...base, kind: 'event', tone: 'warn', detail: 'task.toManual' };
    case 'approval.open':
      return null;
    default: {
      // Step execution events are recorded with action === step.action and stepId set.
      if (event.stepId || task.steps.some((entry) => entry.action === event.action)) {
        const kind: ReplayKind =
          event.result === 'failure'
            ? 'stepFailed'
            : event.result === 'blocked'
              ? 'blocked'
              : event.result === 'pending'
                ? 'stepStarted'
                : 'stepFinished';
        return {
          ...base,
          kind,
          tone: kind === 'stepFailed' || kind === 'blocked' ? 'danger' : kind === 'stepStarted' ? 'accent' : 'ok',
          detail: event.action,
        };
      }
      return { ...base, kind: 'event', tone: TONES[event.result], detail: event.action };
    }
  }
}

/**
 * Build the replay for one task. Audit events are used as-is (already masked); step
 * start/finish timestamps and approval created/decided times fill in history that was
 * seeded without audit lines (e.g. a demo workspace or an imported backup).
 */
export function buildTaskReplay(task: Task, audit: readonly AuditEvent[], approvals: readonly Approval[] = []): ReplayEvent[] {
  const entries: { event: ReplayEvent; rank: number; seq: number }[] = [];
  const push = (event: ReplayEvent, rank: number, seq: number) => entries.push({ event, rank, seq });

  push({ id: 'created', at: task.createdAt, kind: 'created', tone: 'neutral', source: 'task' }, 0, 0);

  const taskAudit = audit.filter((event) => event.taskId === task.id).sort((a, b) => a.seq - b.seq);
  const coveredSteps = new Set<string>();
  const coveredApprovalIds = new Set<string>();
  for (const event of taskAudit) {
    const mapped = mapAudit(event, task);
    if (!mapped) continue;
    push(mapped, 1, event.seq);
    if (event.stepId && (mapped.kind === 'stepFinished' || mapped.kind === 'stepFailed' || mapped.kind === 'stepStarted' || mapped.kind === 'blocked')) {
      coveredSteps.add(event.stepId);
    }
    if (event.action === 'approval.raise' || event.action === 'approval.approve' || event.action === 'approval.reject' || event.action === 'approval.timeout') {
      coveredApprovalIds.add(event.action.startsWith('approval.raise') ? event.resource : '');
    }
  }

  // Approvals that exist in state but whose audit line is missing from this workspace.
  for (const approval of approvals) {
    if (approval.taskId !== task.id) continue;
    const step = stepOf(task, approval.stepId);
    const hasRaise = taskAudit.some((event) => event.action === 'approval.raise' && event.resource === approval.id);
    if (!hasRaise) {
      push(
        {
          id: `approval-${approval.id}-raised`,
          at: approval.createdAt,
          kind: 'approvalRequested',
          tone: 'warn',
          source: 'approval',
          ...(step ?? {}),
          detail: `approval:${approval.status}`,
        },
        2,
        approval.createdAt,
      );
    }
    if ((approval.status === 'approved' || approval.status === 'rejected') && typeof approval.decidedAt === 'number') {
      const hasDecision = taskAudit.some(
        (event) => (event.action === 'approval.approve' || event.action === 'approval.reject') && event.resource === approval.id,
      );
      if (!hasDecision) {
        push(
          {
            id: `approval-${approval.id}-decided`,
            at: approval.decidedAt,
            kind: approval.status === 'approved' ? 'approved' : 'rejected',
            tone: approval.status === 'approved' ? 'ok' : 'danger',
            source: 'approval',
            ...(step ?? {}),
            detail: `approval.${approval.status}`,
          },
          2,
          approval.decidedAt,
        );
      }
    }
  }

  // Steps with timestamps but no audit line (demo/imported history).
  for (const step of task.steps) {
    if (coveredSteps.has(step.id)) continue;
    const at = step.finishedAt ?? step.startedAt;
    if (typeof at !== 'number') continue;
    const failed = step.status === 'failed';
    push(
      {
        id: `step-${step.id}`,
        at,
        kind: failed ? 'stepFailed' : 'stepFinished',
        tone: failed ? 'danger' : 'ok',
        source: 'step',
        stepIndex: step.index,
        stepTitleKey: step.titleKey,
        detail: step.action,
        ...(step.errorCode ? { errorCode: step.errorCode } : {}),
      },
      2,
      step.index,
    );
  }

  entries.sort((left, right) => left.event.at - right.event.at || left.rank - right.rank || left.seq - right.seq);
  return entries.slice(0, 200).map((entry) => entry.event);
}
