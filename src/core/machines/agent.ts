/**
 * Digital employee lifecycle — §2.5.3.
 *
 * The two edges that reviews kept losing are encoded with tests:
 *  暂停 → 值守 (resume keeps the on-duty assignment) and
 *  离线 → 停用 (a disabled employee is not silently re-activated by a restart).
 */
import { createMachine, INITIAL, TERMINAL, t, type Transition } from './engine';
import type { AgentStatus } from '../types';

export interface AgentCtx {
  prePauseState?: 'standby' | 'working' | 'onDuty';
  /** Persisted flag so a restart can restore `disabled` instead of `standby`. */
  wasDisabled?: boolean;
}

export const defaultAgentCtx = (overrides: Partial<AgentCtx> = {}): AgentCtx => ({ ...overrides });

export const agentStatuses: readonly AgentStatus[] = [
  'standby',
  'working',
  'onDuty',
  'paused',
  'error',
  'disabled',
  'offline',
];

const transitions: Transition<AgentCtx>[] = [
  t(INITIAL, 'boot', 'standby', 'app start, employee not disabled'),
  t(INITIAL, 'bootDisabled', 'disabled', 'app start, employee was disabled'),

  t('standby', 'receiveTask', 'working', 'task assigned'),
  t('working', 'taskDone', 'standby', 'task finished'),
  t('working', 'startDuty', 'onDuty', 'scheduled duty pending'),
  t('onDuty', 'trigger', 'working', 'schedule fired'),
  t('working', 'consecutiveFailure', 'error', 'consecutive failures'),
  t('error', 'recover', 'standby', 'recovered / human handled'),

  t('standby', 'pause', 'paused', 'user pause / e-stop'),
  t('working', 'pause', 'paused', 'user pause / e-stop'),
  /** The doc's original bug: e-stop from duty must remember duty. */
  t('onDuty', 'estop', 'paused', 'e-stop while on duty'),

  t('paused', 'resume', 'onDuty', 'resume, was on duty', (c) => c.prePauseState === 'onDuty'),
  t('paused', 'resume', 'standby', 'resume, was standby/working', (c) => c.prePauseState !== 'onDuty'),

  t('standby', 'disable', 'disabled', 'user disables'),
  t('disabled', 'enable', 'standby', 'user enables'),

  t(INITIAL, 'appExit', 'offline', 'app exit persists an offline marker'),
  t('offline', 'appStart', 'standby', 'restart, was not disabled', (c) => !c.wasDisabled),
  t('offline', 'appStart', 'disabled', 'restart, was disabled', (c) => Boolean(c.wasDisabled)),

  t('standby', 'appExit', 'offline', 'app exit from standby'),
  t('working', 'appExit', 'offline', 'app exit while working'),
  t('onDuty', 'appExit', 'offline', 'app exit while on duty'),
  t('paused', 'appExit', 'offline', 'app exit while paused'),
  t('error', 'appExit', 'offline', 'app exit while in error'),
  t('disabled', 'appExit', 'offline', 'app exit while disabled'),
];

export const agentMachine = createMachine<AgentCtx>({
  id: 'agent',
  title: 'Digital employee (§2.5.3)',
  initial: INITIAL,
  terminal: TERMINAL,
  states: [INITIAL, ...agentStatuses],
  transitions,
});

export const agentStatusTone = {
  standby: 'idle',
  working: 'working',
  onDuty: 'duty',
  paused: 'idle',
  error: 'error',
  disabled: 'offline',
  offline: 'offline',
} as const;
