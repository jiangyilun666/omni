import { describe, expect, it } from 'vitest';
import { buildTaskExport } from '../src/core/tasks/task-export';
import type { Approval, AuditEvent, Task } from '../src/core/types';

const task = {
  id: 'task-export-1',
  sessionId: 'session-1',
  agentId: 'agent-ada',
  title: 'Send the weekly report',
  prompt: 'send weekly report',
  status: 'succeeded',
  riskLevel: 'medium',
  reversibility: 'compensable',
  steps: [],
  createdAt: 1,
  updatedAt: 2,
  timeoutAt: 3,
  handoffChain: ['agent-ada'],
  hasReversibleSideEffects: false,
  hasCompensableSideEffects: false,
  intentId: 'weeklyReport',
  planId: 'plan-1',
} as unknown as Task;

const approval = (id: string, taskId: string) =>
  ({ id, taskId, stepId: 'step-1', status: 'approved', createdAt: 1, expiresAt: 2 } as unknown as Approval);

const audit = [{ id: 'audit-1', action: 'task.start', result: 'success', ts: 1, taskId: task.id } as unknown as AuditEvent];

describe('task export document', () => {
  it('filters approvals to the exported task and keeps the schema/task/audit', () => {
    const doc = buildTaskExport({
      task,
      approvals: [approval('a1', task.id), approval('a2', 'another-task'), approval('a3', task.id)],
      audit,
      exportedAt: '2026-12-16T12:00:00.000Z',
    });
    expect(doc.schema).toBe('omni.task.v1');
    expect(doc.exportedAt).toBe('2026-12-16T12:00:00.000Z');
    expect(doc.task).toBe(task);
    expect(doc.audit).toEqual(audit);
    expect(doc.approvals.map((entry) => entry.id)).toEqual(['a1', 'a3']);
    expect(doc.approvals.every((entry) => entry.taskId === task.id)).toBe(true);
  });

  it('includes an empty approvals list when none belong to the task and defaults exportedAt to an ISO timestamp', () => {
    const doc = buildTaskExport({ task, approvals: [approval('other', 'elsewhere')], audit: [] });
    expect(doc.approvals).toEqual([]);
    expect(Number.isFinite(Date.parse(doc.exportedAt))).toBe(true);
  });
});
