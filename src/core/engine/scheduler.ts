/**
 * Time-driven duties: approval reminders, approval deadlines and task timeouts.
 *
 * Kept pure (`now` is a parameter) so the exact §6.4 arithmetic can be asserted
 * in tests instead of being discovered in production at 3am.
 */
import type { Approval, Task } from '../types';
import { reminderAt } from '../machines/approval';

export interface TickInput {
  approvals: readonly Approval[];
  tasks: readonly Task[];
  now: number;
}

export interface TickPlan {
  /** Approvals that deserve a reminder (one per approval, ever). */
  reminders: Approval[];
  /** Approvals whose deadline has passed and must transition. */
  expiries: Approval[];
  /** Tasks that exceeded their own deadline. */
  taskTimeouts: Task[];
}

/**
 * Frozen approvals are excluded on purpose: e-stop is a temporary, user-driven
 * state, so the deadline clock pauses with it rather than silently rejecting
 * everything the moment the user stops the world. Documented in DECISIONS.md.
 */
export function planTick({ approvals, tasks, now }: TickInput): TickPlan {
  const reminders: Approval[] = [];
  const expiries: Approval[] = [];

  for (const approval of approvals) {
    if (approval.status !== 'pending' && approval.status !== 'reviewing') continue;
    if (now >= approval.deadlineAt) {
      expiries.push(approval);
      continue;
    }
    if (!approval.remindedAt && now >= reminderAt(approval.createdAt, approval.deadlineAt)) {
      reminders.push(approval);
    }
  }

  const taskTimeouts = tasks.filter(
    (task) =>
      (task.status === 'executing' || task.status === 'awaitingApproval' || task.status === 'inApproval') &&
      task.timeoutAt > 0 &&
      now >= task.timeoutAt,
  );

  return { reminders, expiries, taskTimeouts };
}
