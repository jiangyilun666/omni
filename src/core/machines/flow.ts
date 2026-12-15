/**
 * Automation flow machine — §2.5.5 (the sixth diagram).
 *
 * "Consecutive failure auto-pause" is a transition, not a flag flip, so the
 * status is the source of truth and `enabled` is only a derived convenience
 * (§8.1 / §2.5.5 note).
 */
import { createMachine, INITIAL, TERMINAL, t, type Transition } from './engine';
import type { FlowStatus } from '../types';

export type FlowCtx = Record<string, never>;

export const flowStatuses: readonly FlowStatus[] = ['disabled', 'enabled', 'paused', 'autoPaused'];

const transitions: Transition<FlowCtx>[] = [
  t(INITIAL, 'create', 'disabled', 'flow created, dry-run not yet passed'),
  t('disabled', 'enable', 'enabled', 'enabled after dry-run passed'),
  t('enabled', 'manualPause', 'paused', 'user pauses'),
  t('enabled', 'failureStreak', 'autoPaused', 'consecutive failures reached threshold'),
  t('enabled', 'permissionRevoked', 'autoPaused', 'FLOW_PERMISSION_REVOKED'),
  t('enabled', 'estop', 'autoPaused', 'e-stop'),
  t('paused', 'resume', 'enabled', 'user resumes'),
  t('autoPaused', 'resume', 'enabled', 'user confirms the cause and resumes'),
  t('autoPaused', 'disable', 'disabled', 'user disables'),
  t('paused', 'disable', 'disabled', 'user disables'),
  t('enabled', 'disable', 'disabled', 'user disables'),
];

export const flowMachine = createMachine<FlowCtx>({
  id: 'flow',
  title: 'Automation flow (§2.5.5)',
  initial: INITIAL,
  terminal: TERMINAL,
  states: [INITIAL, ...flowStatuses],
  transitions,
});

/** `enabled` is a read-only projection of status (§8.1). */
export const flowEnabled = (status: FlowStatus): boolean => status === 'enabled';
