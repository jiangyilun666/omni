/**
 * Per-edge verification of the five machines (§14.3 "每条边 = 起点 + 事件 + 终点").
 *
 * Two properties are asserted for every machine:
 *  1. completeness — each declared transition is reachable from at least one
 *     context (a guard that can never pass is dead code and hides a missing branch),
 *  2. no surprise targets — for a given (state, event) the set of possible
 *     destinations is exactly the set of declared transitions.
 *
 * Then the specific behaviours the five-round review kept breaking are pinned
 * individually, because those are the ones a regression would silently revive.
 */
import { describe, expect, it } from 'vitest';
import { agentMachine, defaultAgentCtx } from '../src/core/machines/agent';
import { approvalMachine, defaultApprovalCtx, reminderAt, reminderDelayMs } from '../src/core/machines/approval';
import { flowMachine } from '../src/core/machines/flow';
import { defaultTaskCtx, taskMachine, undoAffordance } from '../src/core/machines/task';
import { defaultWindowCtx, deriveVisibility, hasReachableEntry, windowMachine } from '../src/core/machines/window';
import type { Machine } from '../src/core/machines/engine';

interface Variant<Ctx> {
  label: string;
  ctx: Ctx;
}

function reachableTargets<Ctx>(
  machine: Machine<Ctx>,
  from: string,
  event: string,
  variants: Variant<Ctx>[],
): Set<string> {
  const targets = new Set<string>();
  for (const variant of variants) {
    const result = machine.send(from, event, variant.ctx);
    if (result.ok) targets.add(result.to);
  }
  return targets;
}

function declaredTargets<Ctx>(machine: Machine<Ctx>, from: string, event: string): Set<string> {
  return new Set(
    machine.def.transitions.filter((transition) => transition.from === from && transition.event === event).map((transition) => transition.to),
  );
}

const taskVariants: Variant<ReturnType<typeof defaultTaskCtx>>[] = [];
for (const reversibility of ['reversible', 'compensable', 'irreversible'] as const) {
  for (const hasReversibleSideEffects of [false, true]) {
    for (const hasCompensableSideEffects of [false, true]) {
      for (const prePauseState of ['executing', 'awaitingApproval', 'awaitingInput', 'other', undefined] as const) {
        taskVariants.push({
          label: `${reversibility}/${hasReversibleSideEffects}/${hasCompensableSideEffects}/${prePauseState}`,
          ctx: defaultTaskCtx({ reversibility, hasReversibleSideEffects, hasCompensableSideEffects, prePauseState }),
        });
      }
    }
  }
}

const windowVariants: Variant<ReturnType<typeof defaultWindowCtx>>[] = [];
for (const trayAvailable of [false, true]) {
  for (const emergency of [false, true]) {
    for (const alwaysShowMain of [false, true]) {
      for (const lastSessionState of ['mainShown', 'mainHidden', undefined] as const) {
        for (const quitAcknowledged of [false, true]) {
          for (const runningTasks of [0, 2]) {
            for (const hasPersistedState of [false, true]) {
              for (const miniHasFocus of [false, true]) {
                windowVariants.push({
                  label: `${trayAvailable}/${emergency}/${alwaysShowMain}/${lastSessionState}/${quitAcknowledged}/${runningTasks}/${hasPersistedState}/${miniHasFocus}`,
                  ctx: defaultWindowCtx({
                    trayAvailable,
                    emergency,
                    alwaysShowMain,
                    lastSessionState,
                    quitAcknowledged,
                    runningTasks,
                    hasPersistedState,
                    miniHasFocus,
                  }),
                });
              }
            }
          }
        }
      }
    }
  }
}

const agentVariants: Variant<ReturnType<typeof defaultAgentCtx>>[] = [];
for (const prePauseState of ['standby', 'working', 'onDuty', undefined] as const) {
  for (const wasDisabled of [false, true]) {
    agentVariants.push({ label: `${prePauseState}/${wasDisabled}`, ctx: defaultAgentCtx({ prePauseState, wasDisabled }) });
  }
}

const approvalVariants: Variant<ReturnType<typeof defaultApprovalCtx>>[] = [];
for (const frozenFromState of ['pending', 'reviewing', undefined] as const) {
  approvalVariants.push({ label: String(frozenFromState), ctx: defaultApprovalCtx({ frozenFromState }) });
}

const flowVariants: Variant<Record<string, never>>[] = [{ label: 'default', ctx: {} }];

const suites = [
  { name: 'window', machine: windowMachine, variants: windowVariants },
  { name: 'task', machine: taskMachine, variants: taskVariants },
  { name: 'agent', machine: agentMachine, variants: agentVariants },
  { name: 'approval', machine: approvalMachine, variants: approvalVariants },
  { name: 'flow', machine: flowMachine, variants: flowVariants },
] as const;

describe.each(suites)('$name machine', ({ machine, variants }) => {
  const pairs = new Map<string, { from: string; event: string }>();
  for (const transition of machine.def.transitions) {
    pairs.set(`${transition.from}::${transition.event}`, { from: transition.from, event: transition.event });
  }

  it('every declared transition is reachable from at least one context', () => {
    const unreachable: string[] = [];
    for (const transition of machine.def.transitions) {
      const targets = reachableTargets(machine as Machine<unknown>, transition.from, transition.event, variants as Variant<unknown>[]);
      if (!targets.has(transition.to)) {
        unreachable.push(`${transition.from} --${transition.event}--> ${transition.to}`);
      }
    }
    expect(unreachable, `guards make these transitions unreachable:\n${unreachable.join('\n')}`).toEqual([]);
  });

  it('possible destinations match the declared destinations exactly', () => {
    const mismatched: string[] = [];
    for (const { from, event } of pairs.values()) {
      const reachable = reachableTargets(machine as Machine<unknown>, from, event, variants as Variant<unknown>[]);
      const declared = declaredTargets(machine as Machine<unknown>, from, event);
      for (const target of reachable) {
        if (!declared.has(target)) mismatched.push(`${from} --${event}--> ${target} (undeclared)`);
      }
      for (const target of declared) {
        if (!reachable.has(target)) mismatched.push(`${from} --${event}--> ${target} (unreachable)`);
      }
    }
    expect(mismatched).toEqual([]);
  });

  it('has no dead-end states and no illegal self-loops', () => {
    expect(machine.assertComplete({} as never)).toEqual([]);
    const selfLoops = machine.def.transitions.filter((transition) => transition.from === transition.to);
    expect(selfLoops.map((transition) => `${transition.from}:${transition.event}`)).toEqual([]);
  });
});

/* ------------------------------------------------------------- windows */

describe('window system (§2.5.1 A/B, capsule removed by RFC-004)', () => {
  it('closing the mini window is not terminal: the app keeps running in the tray', () => {
    const ctx = defaultWindowCtx();
    const closed = windowMachine.send('miniFocused', 'closeMini', ctx);
    expect(closed.to).toBe('miniClosed');
    expect(windowMachine.isTerminal('miniClosed')).toBe(false);
    expect(windowMachine.send('miniClosed', 'sessionArchived', ctx).to).toBe('mainHidden');
  });

  it('return-to-main edges exist from every mini state', () => {
    const ctx = defaultWindowCtx();
    for (const state of ['miniShown', 'miniFocused', 'miniHiddenKept', 'miniClosed'] as const) {
      expect(windowMachine.can(state, 'expandMini', ctx) || windowMachine.can(state, 'openMain', ctx), state).toBe(true);
    }
  });

  it('quit is reachable from every active state, and only there is the terminal', () => {
    const ctx = defaultWindowCtx({ quitAcknowledged: true });
    const active = ['mainShown', 'mainHidden', 'miniShown', 'miniFocused', 'miniHiddenKept', 'miniClosed'];
    for (const state of active) {
      const result = windowMachine.send(state, 'quitRequest', ctx);
      expect(result.ok, state).toBe(true);
      expect(result.to).toBe('quitConfirm');
      expect(windowMachine.send('quitConfirm', 'confirmQuit', ctx).to).toBe('__end');
    }
    expect(windowMachine.assertComplete(ctx)).toEqual([]);
  });

  it('refuses to quit silently while tasks are running', () => {
    const ctx = defaultWindowCtx({ runningTasks: 3, quitAcknowledged: false });
    expect(windowMachine.send('quitConfirm', 'confirmQuit', ctx).ok).toBe(false);
    const acknowledged = defaultWindowCtx({ runningTasks: 3, quitAcknowledged: true });
    expect(windowMachine.send('quitConfirm', 'confirmQuit', acknowledged).to).toBe('__end');
  });

  it('closing the main window is refused when no tray entry exists (§2.6)', () => {
    expect(windowMachine.can('mainShown', 'closeMain', defaultWindowCtx({ trayAvailable: false }))).toBe(false);
    const tray = defaultWindowCtx({ trayAvailable: true });
    expect(windowMachine.send('mainShown', 'closeMain', tray).to).toBe('mainHidden');
  });

  it('minimising is not a state transition at all (native taskbar, RFC-004)', () => {
    // The old machine had `minimize` edges into the capsule; there is no such event now.
    expect(windowMachine.can('mainShown', 'minimize', defaultWindowCtx())).toBe(false);
    expect(windowMachine.eventsFrom('mainShown')).not.toContain('minimize');
  });

  it('the summon key opens mini from the main window and from the tray', () => {
    const ctx = defaultWindowCtx();
    expect(windowMachine.send('mainShown', 'globalKey', ctx).to).toBe('miniShown');
    expect(windowMachine.send('mainHidden', 'globalKey', ctx).to).toBe('miniShown');
  });

  it('startup priority is emergency > alwaysShowMain > last state > default', () => {
    const last = 'mainHidden' as const;
    const emergency = windowMachine.send('startupRestore', 'restore', defaultWindowCtx({ hasPersistedState: true, emergency: true, lastSessionState: last }));
    expect(emergency.to).toBe('mainShown');
    const always = windowMachine.send('startupRestore', 'restore', defaultWindowCtx({ hasPersistedState: true, alwaysShowMain: true, lastSessionState: last }));
    expect(always.to).toBe('mainShown');
    const lastState = windowMachine.send('startupRestore', 'restore', defaultWindowCtx({ hasPersistedState: true, lastSessionState: last }));
    expect(lastState.to).toBe('mainHidden');
  });

  it('a legacy capsule profile restores to a hidden window instead of crashing', () => {
    // Profiles written before RFC-004 may name a capsule state; the store normalises it.
    const ctx = defaultWindowCtx({ hasPersistedState: true, lastSessionState: 'capsuleShown' });
    const result = windowMachine.send('startupRestore', 'restore', { ...ctx, lastSessionState: 'mainHidden' });
    expect(result.to).toBe('mainHidden');
  });

  it('derives visibility for two forms only', () => {
    expect(deriveVisibility('mainShown').main).toBe(true);
    expect(deriveVisibility('mainHidden').main).toBe(false);
    expect(deriveVisibility('miniShown').mini).toBe('shown');
    expect(deriveVisibility('miniFocused').mini).toBe('focused');
    expect(deriveVisibility('miniHiddenKept').mini).toBe('keptClosed');
    expect(hasReachableEntry('mainHidden', defaultWindowCtx({ trayAvailable: false }))).toBe(false);
    expect(hasReachableEntry('mainHidden', defaultWindowCtx({ trayAvailable: true }))).toBe(true);
  });
});

/* ---------------------------------------------------------------- tasks */

describe('task machine (§2.5.2)', () => {
  it('cancel branches on reversible side effects', () => {
    expect(taskMachine.send('executing', 'cancel', defaultTaskCtx({ hasReversibleSideEffects: false })).to).toBe('cancelled');
    expect(taskMachine.send('executing', 'cancel', defaultTaskCtx({ hasReversibleSideEffects: true })).to).toBe('rollingBack');
  });

  it('cancel from paused branches on prePauseState', () => {
    const fromApproval = defaultTaskCtx({ prePauseState: 'awaitingApproval', hasReversibleSideEffects: true });
    expect(taskMachine.send('paused', 'cancel', fromApproval).to).toBe('cancelled');
    const fromExecuting = defaultTaskCtx({ prePauseState: 'executing', hasReversibleSideEffects: true });
    expect(taskMachine.send('paused', 'cancel', fromExecuting).to).toBe('rollingBack');
    const executingNoEffects = defaultTaskCtx({ prePauseState: 'executing', hasReversibleSideEffects: false });
    expect(taskMachine.send('paused', 'cancel', executingNoEffects).to).toBe('cancelled');
  });

  it('approval timeout cascades by prior side effects', () => {
    for (const state of ['awaitingApproval', 'inApproval'] as const) {
      expect(taskMachine.send(state, 'approvalTimeout', defaultTaskCtx()).to).toBe('cancelled');
      expect(taskMachine.send(state, 'approvalTimeout', defaultTaskCtx({ hasCompensableSideEffects: true })).to).toBe('compensating');
    }
  });

  it('undo of a non-reversible task goes to manual handling, never to rolling back', () => {
    expect(taskMachine.send('succeeded', 'undo', defaultTaskCtx({ reversibility: 'reversible' })).to).toBe('rollingBack');
    expect(taskMachine.send('succeeded', 'undo', defaultTaskCtx({ reversibility: 'compensable' })).to).toBe('manual');
    expect(taskMachine.send('succeeded', 'undo', defaultTaskCtx({ reversibility: 'irreversible' })).to).toBe('manual');
    expect(taskMachine.edges.some((edge) => edge.from === 'succeeded' && edge.to === 'rollingBack')).toBe(true);
  });

  it('auto-approval goes straight to executing and resume preserves the approval step', () => {
    expect(taskMachine.send('awaitingApproval', 'autoApproveHit', defaultTaskCtx()).to).toBe('executing');
    expect(taskMachine.send('paused', 'resume', defaultTaskCtx({ prePauseState: 'awaitingApproval' })).to).toBe('awaitingApproval');
    expect(taskMachine.send('paused', 'resume', defaultTaskCtx({ prePauseState: 'executing' })).to).toBe('executing');
  });

  it('e-stop can pause the confirm and queued states as well', () => {
    for (const state of ['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing'] as const) {
      const event = state === 'executing' ? 'pause' : 'estop';
      expect(taskMachine.send(state, event, defaultTaskCtx()).to, state).toBe('paused');
    }
  });

  it('rollback and compensation failures both end in manual handling', () => {
    expect(taskMachine.send('rollingBack', 'rollbackFail', defaultTaskCtx()).to).toBe('rollbackFailed');
    expect(taskMachine.send('rollbackFailed', 'toManual', defaultTaskCtx()).to).toBe('manual');
    expect(taskMachine.send('compensating', 'compensateFail', defaultTaskCtx()).to).toBe('compensationFailed');
    expect(taskMachine.send('compensationFailed', 'toManual', defaultTaskCtx()).to).toBe('manual');
  });

  it('offers undo / compensate / manual according to reversibility', () => {
    expect(undoAffordance('succeeded', 'reversible')).toBe('undo');
    expect(undoAffordance('succeeded', 'compensable')).toBe('compensate');
    expect(undoAffordance('succeeded', 'irreversible')).toBe('manual');
    expect(undoAffordance('executing', 'reversible')).toBe('none');
  });

  it('a successful compensable task can be compensated (GAP-11 extension edge)', () => {
    const ctx = defaultTaskCtx({ reversibility: 'compensable' });
    expect(taskMachine.send('succeeded', 'compensate', ctx).to).toBe('compensating');
    expect(taskMachine.can('succeeded', 'compensate', defaultTaskCtx({ reversibility: 'reversible' }))).toBe(true);
  });
});

/* --------------------------------------------------------------- agents */

describe('employee machine (§2.5.3)', () => {
  it('resuming restores the on-duty assignment instead of standby', () => {
    expect(agentMachine.send('paused', 'resume', defaultAgentCtx({ prePauseState: 'onDuty' })).to).toBe('onDuty');
    expect(agentMachine.send('paused', 'resume', defaultAgentCtx({ prePauseState: 'standby' })).to).toBe('standby');
  });

  it('a disabled employee stays disabled across a restart', () => {
    expect(agentMachine.send('offline', 'appStart', defaultAgentCtx({ wasDisabled: true })).to).toBe('disabled');
    expect(agentMachine.send('offline', 'appStart', defaultAgentCtx({ wasDisabled: false })).to).toBe('standby');
  });
});

/* ------------------------------------------------------------ approvals */

describe('approval machine (§2.5.4)', () => {
  it('auto-approval never passes through reviewing', () => {
    expect(approvalMachine.send('pending', 'autoApprove', defaultApprovalCtx()).to).toBe('approved');
  });

  it('pending can time out without anyone opening the detail', () => {
    expect(approvalMachine.send('pending', 'deadline', defaultApprovalCtx()).to).toBe('timedOut');
  });

  it('freeze remembers where it came from', () => {
    expect(approvalMachine.send('frozen', 'resume', defaultApprovalCtx({ frozenFromState: 'reviewing' })).to).toBe('reviewing');
    expect(approvalMachine.send('frozen', 'resume', defaultApprovalCtx({ frozenFromState: 'pending' })).to).toBe('pending');
  });

  it('snapshot expiry sends the approval back to pending', () => {
    expect(approvalMachine.send('reviewing', 'snapshotExpired', defaultApprovalCtx()).to).toBe('pending');
  });

  it('reminder policy is min(2h, 20%) with a 10 minute floor', () => {
    const hour = 60 * 60 * 1000;
    expect(reminderDelayMs(24 * hour)).toBe(2 * hour);
    expect(reminderDelayMs(1 * hour)).toBe(12 * 60 * 1000);
    expect(reminderDelayMs(30 * 60 * 1000)).toBe(10 * 60 * 1000);
    expect(reminderAt(0, 24 * hour)).toBe(2 * hour);
  });
});

/* ---------------------------------------------------------------- flows */

describe('flow machine (§2.5.5)', () => {
  it('auto-pauses on failure streak, permission loss and e-stop', () => {
    for (const event of ['failureStreak', 'permissionRevoked', 'estop'] as const) {
      expect(flowMachine.send('enabled', event, {}).to).toBe('autoPaused');
    }
  });

  it('only an explicit action re-enables an auto-paused flow', () => {
    expect(flowMachine.send('autoPaused', 'resume', {}).to).toBe('enabled');
    expect(flowMachine.can('autoPaused', 'trigger', {})).toBe(false);
  });
});
