/**
 * Build the portable `omni.task.v1` export document shown by Task detail → Export.
 *
 * It intentionally includes only the approvals that belong to this task so the file
 * can be handed to an auditor or fed to an external receipt issuer (`omni-receipt
 * from-omni-task`) without leaking unrelated approvals or secrets. Audit entries are
 * the task-scoped subset already computed by the page; raw step inputs and outputs
 * stay in the task exactly as shown in the task detail.
 */
import type { Approval, AuditEvent, Task } from '../types';

export interface TaskExportDocument {
  schema: 'omni.task.v1';
  exportedAt: string;
  task: Task;
  approvals: Approval[];
  audit: AuditEvent[];
}

export function buildTaskExport(input: {
  task: Task;
  approvals: readonly Approval[];
  audit: readonly AuditEvent[];
  exportedAt?: string;
}): TaskExportDocument {
  return {
    schema: 'omni.task.v1',
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    task: input.task,
    approvals: input.approvals.filter((approval) => approval.taskId === input.task.id),
    audit: [...input.audit],
  };
}
