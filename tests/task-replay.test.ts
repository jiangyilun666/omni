/**
 * Task replay: a read-only chronological reconstruction from stored data. Audit lines
 * are used as-is; step timestamps and approval records fill gaps for seeded/imported
 * history, and noisy simulated-fallback notes are skipped.
 */
import { describe, expect, it } from 'vitest';
import { buildTaskReplay } from '../src/core/tasks/timeline';
import type { Approval, AuditEvent, Step, Task } from '../src/core/types';
import { OmniStore } from '../src/core/store/store';
import '../src/core/i18n/base';

const step = (index: number, id: string, action: string, extra: Partial<Step> = {}): Step => ({
  id,
  taskId: 't1',
  index,
  intentId: 'closeIssue',
  titleKey: index === 0 ? 'step.closeIssue.repo' : 'step.closeIssue.close',
  type: 'write',
  tool: `github.${action}`,
  service: 'github',
  action,
  input: { repo: 'acme/omni-web', number: 71 },
  status: 'pending',
  riskLevel: index === 0 ? 'low' : 'medium',
  reversibility: 'reversible',
  ...extra,
});

const baseTask: Task = {
  id: 't1',
  sessionId: 's1',
  agentId: 'agent-ada',
  title: 'Close issue',
  prompt: '关闭 acme/omni-web 的 issue 71',
  status: 'awaitingApproval',
  riskLevel: 'medium',
  reversibility: 'reversible',
  steps: [step(0, 'st0', 'repo.read', { status: 'done' }), step(1, 'st1', 'issue.close')],
  createdAt: 1000,
  updatedAt: 1500,
  timeoutAt: 999999,
  handoffChain: ['agent-ada'],
  intentId: 'closeIssue',
  hasReversibleSideEffects: false,
  hasCompensableSideEffects: false,
  planId: 'plan-1',
};

let seq = 0;
const ev = (action: string, ts: number, extra: Partial<AuditEvent> = {}): AuditEvent => ({
  id: `a${++seq}`,
  seq,
  prevHash: 'p',
  hash: 'h',
  actor: 'you',
  agent: 'agent-ada',
  action,
  resource: extra.resource ?? 'r',
  paramsMasked: {},
  result: 'success',
  ts,
  taskId: 't1',
  ...extra,
});

describe('buildTaskReplay', () => {
  it('starts with creation and orders audit events chronologically with mapped kinds/tones', () => {
    const events = buildTaskReplay(baseTask, [
      ev('task.plan', 1000, { resource: 'intent.closeIssue', result: 'success' }),
      ev('approval.raise', 1200, { resource: 'appr-1', stepId: 'st1', result: 'pending' }),
      ev('approval.approve', 1400, { resource: 'appr-1', stepId: 'st1' }),
      ev('issue.close', 1500, { stepId: 'st1' }),
    ]);
    expect(events.map((entry) => entry.kind)).toEqual(['created', 'planned', 'approvalRequested', 'approved', 'stepFinished']);
    expect(events[0]?.at).toBe(1000);
    expect(events[2]).toMatchObject({ stepIndex: 1, stepTitleKey: 'step.closeIssue.close', tone: 'warn' });
    expect(events[3]).toMatchObject({ tone: 'ok', stepIndex: 1 });
    expect(events[4]).toMatchObject({ tone: 'ok', detail: 'issue.close', stepIndex: 1 });
    expect(events.every((entry) => !entry.id.startsWith('audit-') || entry.kind !== 'event')).toBe(true);
  });

  it('maps blocked plans, failed steps, clarifications, cancellation and unknown events', () => {
    const events = buildTaskReplay(baseTask, [
      ev('task.clarify', 1010, { result: 'success' }),
      ev('task.clarify.answer', 1020),
      ev('task.plan', 1030, { result: 'blocked', errorCode: 'PERM_DENIED' }),
      ev('issue.close', 1040, { result: 'failure', stepId: 'st1', errorCode: 'CONN_FORBIDDEN' }),
      ev('task.cancel', 1050, { errorCode: 'PERM_DENIED' }),
      ev('connector.simulatedFallback', 1060, { stepId: 'st0' }),
      ev('task.toManual', 1070, { result: 'pending' }),
      ev('custom.thing', 1080, { result: 'failure', errorCode: 'NET_ERROR' }),
    ]);
    const kinds = events.map((entry) => entry.kind);
    expect(kinds).toContain('clarified');
    expect(kinds).toContain('clarifyAnswered');
    expect(events.find((entry) => entry.kind === 'blocked')).toMatchObject({ tone: 'danger', errorCode: 'PERM_DENIED' });
    expect(events.find((entry) => entry.kind === 'stepFailed')).toMatchObject({
      tone: 'danger',
      errorCode: 'CONN_FORBIDDEN',
      detail: 'issue.close',
    });
    expect(events.find((entry) => entry.kind === 'cancelled')).toMatchObject({ tone: 'danger' });
    expect(events.some((entry) => entry.id.startsWith('audit-') && entry.source === 'audit')).toBe(true);
    // simulated fallback notes are skipped; unknown actions become generic events.
    expect(events.filter((entry) => entry.detail === 'connector.simulatedFallback')).toEqual([]);
    expect(events.some((entry) => entry.kind === 'event' && entry.detail === 'custom.thing' && entry.tone === 'danger')).toBe(true);
  });

  it('fills gaps from step timestamps and approval records, without duplicating audit lines', () => {
    const approval: Approval = {
      id: 'appr-1',
      taskId: 't1',
      stepId: 'st1',
      agentId: 'agent-ada',
      riskLevel: 'medium',
      reversibility: 'reversible',
      status: 'approved',
      deadlineAt: 2000,
      snapshotId: 'snap1',
      createdAt: 1200,
      decidedAt: 1400,
    };
    const task: Task = { ...baseTask, steps: [step(0, 'st0', 'repo.read', { status: 'done', startedAt: 1000, finishedAt: 1100 }), step(1, 'st1', 'issue.close', { status: 'failed', startedAt: 1450, finishedAt: 1500, errorCode: 'CONN_NOT_FOUND' })] };
    const withoutAudit = buildTaskReplay(task, [], [approval]);
    expect(withoutAudit.map((entry) => entry.kind)).toEqual(['created', 'stepFinished', 'approvalRequested', 'approved', 'stepFailed']);
    expect(withoutAudit[1]).toMatchObject({ source: 'step', stepIndex: 0, detail: 'repo.read', tone: 'ok' });
    expect(withoutAudit[3]).toMatchObject({ source: 'approval', kind: 'approved', tone: 'ok', stepIndex: 1 });
    expect(withoutAudit[4]).toMatchObject({ kind: 'stepFailed', errorCode: 'CONN_NOT_FOUND', tone: 'danger' });

    const withAudit = buildTaskReplay(
      task,
      [
        ev('approval.raise', 1200, { resource: 'appr-1', stepId: 'st1', result: 'pending' }),
        ev('approval.approve', 1400, { resource: 'appr-1', stepId: 'st1' }),
        ev('issue.close', 1500, { stepId: 'st1', result: 'failure', errorCode: 'CONN_NOT_FOUND' }),
      ],
      [approval],
    );
    expect(withAudit.filter((entry) => entry.kind === 'approvalRequested')).toHaveLength(1);
    expect(withAudit.filter((entry) => entry.kind === 'approved')).toHaveLength(1);
    expect(withAudit.filter((entry) => entry.kind === 'stepFailed')).toHaveLength(1);
  });

  it('replays the seeded awaiting-approval task with its approval and steps', () => {
    const store = new OmniStore({ persist: false });
    const task = store.state.tasks.find((entry) => entry.id === 'task-0002');
    expect(task).toBeTruthy();
    const events = buildTaskReplay(task!, store.state.audit, store.state.approvals);
    expect(events[0]?.kind).toBe('created');
    expect(events.some((entry) => entry.kind === 'approvalRequested')).toBe(true);
    expect(events.every((entry, index, all) => index === 0 || entry.at >= all[index - 1]!.at)).toBe(true);
  });
});
