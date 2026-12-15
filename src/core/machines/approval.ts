/**
 * Approval machine — §2.5.4.
 *
 * Three review findings are structural here and each has a test:
 *  - auto-approval lands directly in `approved` (never passes through `reviewing`)
 *  - `pending` can time out without anyone opening the detail
 *  - freeze remembers where it came from so e-stop recovery does not lose the
 *    reviewer's context
 */
import { createMachine, INITIAL, TERMINAL, t, type Transition } from './engine';
import type { ApprovalStatus } from '../types';

export interface ApprovalCtx {
  frozenFromState?: 'pending' | 'reviewing';
}

export const defaultApprovalCtx = (overrides: Partial<ApprovalCtx> = {}): ApprovalCtx => ({ ...overrides });

export const approvalStatuses: readonly ApprovalStatus[] = [
  'pending',
  'reviewing',
  'approved',
  'rejected',
  'timedOut',
  'redline',
  'frozen',
];

export const isApprovalTerminal = (status: ApprovalStatus): boolean =>
  status === 'approved' || status === 'rejected' || status === 'timedOut' || status === 'redline';

const transitions: Transition<ApprovalCtx>[] = [
  t(INITIAL, 'raise', 'pending', 'approval created'),
  t('pending', 'autoApprove', 'approved', 'auto-approval rule hit (direct)'),
  t('pending', 'open', 'reviewing', 'user opens the detail'),
  t('pending', 'estop', 'frozen', 'e-stop'),
  t('pending', 'deadline', 'timedOut', 'deadline passed without opening the detail'),
  t('reviewing', 'estop', 'frozen', 'e-stop'),
  t('reviewing', 'snapshotExpired', 'pending', 'APPR_SNAPSHOT_EXPIRED, re-run dry-run'),
  t('frozen', 'resume', 'reviewing', 'e-stop cleared, was reviewing', (c) => c.frozenFromState === 'reviewing'),
  t('frozen', 'resume', 'pending', 'e-stop cleared, was pending', (c) => c.frozenFromState !== 'reviewing'),
  t('reviewing', 'approve', 'approved', 'approved'),
  t('reviewing', 'reject', 'rejected', 'rejected, reason required'),
  t('reviewing', 'deadline', 'timedOut', 'deadline passed'),
  t('reviewing', 'redline', 'redline', 'red line hit'),
  t('approved', 'finish', TERMINAL, 'terminal'),
  t('rejected', 'finish', TERMINAL, 'terminal'),
  t('timedOut', 'finish', TERMINAL, 'terminal'),
  t('redline', 'finish', TERMINAL, 'terminal'),
];

export const approvalMachine = createMachine<ApprovalCtx>({
  id: 'approval',
  title: 'Approval (§2.5.4)',
  initial: INITIAL,
  terminal: TERMINAL,
  states: [INITIAL, ...approvalStatuses, TERMINAL],
  transitions,
});

/**
 * §6.4 timeout policy: default 24h, configurable 1h–7d, reminder at
 * min(2h, deadline × 20%) with a 10 minute floor. Pure so the exact numbers are
 * unit-tested instead of living in a setInterval closure.
 */
export const APPROVAL_TIMEOUT_DEFAULT_MS = 24 * 60 * 60 * 1000;
export const APPROVAL_TIMEOUT_MIN_MS = 60 * 60 * 1000;
export const APPROVAL_TIMEOUT_MAX_MS = 7 * 24 * 60 * 60 * 1000;

export function clampApprovalTimeout(ms: number): number {
  return Math.max(APPROVAL_TIMEOUT_MIN_MS, Math.min(APPROVAL_TIMEOUT_MAX_MS, Math.round(ms)));
}

export function reminderDelayMs(totalMs: number): number {
  const twentyPercent = totalMs * 0.2;
  const twoHours = 2 * 60 * 60 * 1000;
  return Math.max(10 * 60 * 1000, Math.min(twoHours, twentyPercent));
}

/** Reminder instant relative to creation. */
export function reminderAt(createdAt: number, deadlineAt: number): number {
  return createdAt + reminderDelayMs(deadlineAt - createdAt);
}
