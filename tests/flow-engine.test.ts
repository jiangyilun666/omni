import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { flowMetrics, validateFlowStep } from '../src/core/engine/flows';
import type { FlowStep } from '../src/core/types';
import '../src/features/flows/messages';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });
const HOUR = 60 * 60 * 1000;

function createFlow(store: OmniStore, partial: { name?: string; actions: FlowStep[]; trigger?: Parameters<OmniStore['createFlow']>[0]['trigger']; permissionSnapshot?: string[] }): string {
  const id = store.createFlow({
    name: partial.name ?? 'Test flow',
    trigger: partial.trigger ?? { kind: 'condition', expression: 'unread_notifications > 9999', connector: 'local' },
    actions: partial.actions,
    permissionInherit: 'user',
    permissionSnapshot: partial.permissionSnapshot ?? [],
    retryPolicy: { attempts: 1, intervalMinutes: 5 },
  });
  store.setFlowStatus(id, 'enable');
  return id;
}

describe('flow condition metrics', () => {
  it('derives live metrics from workspace state instead of constants', () => {
    const store = makeStore();
    const snapshot = store.flowMetricSnapshot();
    expect(snapshot.pending_approvals).toBe(
      store.state.approvals.filter((approval) => approval.status === 'pending' || approval.status === 'reviewing').length,
    );
    expect(snapshot.unread_notifications).toBe(store.state.notifications.filter((notification) => !notification.read).length);
    expect(snapshot.enabled_flows).toBe(store.state.flows.filter((flow) => flow.status === 'enabled').length);
    expect(snapshot.active_tasks).toBeGreaterThanOrEqual(
      store.state.tasks.filter((task) => task.status === 'queued' || task.status === 'executing').length,
    );
    // Connector-scoped sample metrics no longer exist as invented constants.
    expect('inbox_unread' in snapshot).toBe(false);
    expect('open_prs' in snapshot).toBe(false);
  });

  it('is a pure function of the slices it is given', () => {
    const metrics = flowMetrics({
      approvals: [{ status: 'pending' }, { status: 'reviewing' }, { status: 'approved' }],
      tasks: [{ status: 'queued' }, { status: 'executing' }, { status: 'failed' }, { status: 'succeeded' }],
      notifications: [{ read: false }, { read: false }, { read: true }],
      flows: [{ status: 'enabled' }, { status: 'paused' }, { status: 'enabled' }],
    });
    expect(metrics).toEqual({
      pending_approvals: 2,
      active_tasks: 2,
      queued_tasks: 1,
      failed_tasks: 1,
      unread_notifications: 2,
      enabled_flows: 2,
    });
  });
});

describe('flow action validation', () => {
  it('rejects incomplete actions and unknown connector operations before dispatch', () => {
    expect(validateFlowStep({ id: 'a', kind: 'dispatchAgent', agentId: 'agent-maya', intentId: 'triageInbox', params: {} })).toEqual({ ok: true });
    expect(validateFlowStep({ id: 'a', kind: 'dispatchAgent', agentId: '', intentId: 'triageInbox', params: {} }).ok).toBe(false);
    expect(validateFlowStep({ id: 'a', kind: 'dispatchAgent', agentId: 'agent-maya', intentId: '', params: {} }).ok).toBe(false);
    expect(validateFlowStep({ id: 'a', kind: 'notify', params: { title: 'Reminder' } })).toEqual({ ok: true });
    expect(validateFlowStep({ id: 'a', kind: 'notify', params: { title: '   ' } }).ok).toBe(false);
    expect(validateFlowStep({ id: 'a', kind: 'notify', params: {} }).ok).toBe(false);
    expect(validateFlowStep({ id: 'a', kind: 'connectorAction', connector: 'github', action: 'issue.close', params: { repo: 'acme/omni-web' } })).toEqual({ ok: true });
    expect(validateFlowStep({ id: 'a', kind: 'connectorAction', connector: 'github', action: 'not.a.real.action', params: {} })).toEqual({ ok: false, errorCode: 'FLOW_UNKNOWN_ACTION' });
    expect(validateFlowStep({ id: 'a', kind: 'connectorAction', connector: 'github', action: '', params: {} }).ok).toBe(false);
  });
});

describe('flow execution', () => {
  it('notify action raises a real notification, records the run, and audits success', () => {
    const store = makeStore();
    const before = store.state.notifications.length;
    const id = createFlow(store, { name: 'Reminder flow', actions: [{ id: 'a1', kind: 'notify', params: { title: 'Check the queue' } }] });
    store.runFlowNow(id);

    const flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.runs[0]).toMatchObject({ result: 'success', reason: 'manual', at: expect.any(Number) });
    expect(flow?.runs[0]?.actions).toEqual([{ stepId: 'a1', kind: 'notify', status: 'done' }]);
    expect(flow?.failureStreak).toBe(0);
    expect(flow?.lastRun).toBeGreaterThan(0);
    expect(store.state.notifications.length).toBe(before + 1);
    expect(store.state.notifications[0]).toMatchObject({
      titleKey: 'notif.flowNotify',
      params: { flow: 'Reminder flow', note: 'Check the queue' },
      sourceRef: { kind: 'flow', id },
    });
    const audit = store.state.audit.at(-1);
    expect(audit).toMatchObject({
      action: 'flow.run',
      resource: id,
      result: 'success',
      actor: 'you',
      paramsMasked: expect.objectContaining({ reason: 'manual' }),
    });
  });

  it('dispatchAgent creates a real pending plan/task with the flow intent and a taskId in the run', () => {
    const store = makeStore();
    const id = createFlow(store, {
      name: 'Morning brief',
      actions: [{ id: 'a1', kind: 'dispatchAgent', agentId: 'agent-maya', intentId: 'triageInbox', params: {} }],
    });
    store.runFlowNow(id);
    const flow = store.state.flows.find((entry) => entry.id === id);
    const taskId = flow?.runs[0]?.taskId;
    expect(flow?.runs[0]?.result).toBe('success');
    expect(flow?.runs[0]?.taskIds).toEqual([taskId]);
    expect(flow?.runs[0]?.actions?.[0]).toMatchObject({ stepId: 'a1', kind: 'dispatchAgent', status: 'done', taskId });
    expect(taskId).toBeTruthy();
    const pending = (store.state.runtime.pending ?? []).find((entry) => entry.taskId === taskId);
    expect(pending).toMatchObject({ intentId: 'triageInbox', flowId: id, agentId: 'agent-maya' });
    expect(pending?.prompt).toContain('Morning brief');

    // The scheduled plan job materialises through the normal planner path on the next tick.
    store.tick(Date.now() + 2000);
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task).toBeTruthy();
    expect(task?.flowId).toBe(id);
    expect(task?.intentId).toBe('triageInbox');
    expect(task?.agentId).toBe('agent-maya');
  });

  it('connectorAction enters the normal policy/approval pipeline as a task and reports its taskId', () => {
    const store = makeStore();
    const id = createFlow(store, {
      name: 'Close stale issue',
      actions: [{ id: 'a1', kind: 'connectorAction', agentId: 'agent-ada', connector: 'github', action: 'issue.close', params: { repo: 'acme/omni-web', number: 74 } }],
    });
    store.runFlowNow(id);
    const flow = store.state.flows.find((entry) => entry.id === id);
    const taskId = flow?.runs[0]?.taskId;
    expect(flow?.runs[0]?.result).toBe('success');
    expect(taskId).toBeTruthy();
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task).toBeTruthy();
    expect(task?.intentId).toBe('flowAction');
    expect(task?.flowId).toBe(id);
    expect(task?.agentId).toBe('agent-ada');
    expect(task?.steps[0]).toMatchObject({ action: 'issue.close', service: 'github', input: { repo: 'acme/omni-web', number: 74 } });
    // issue.close is medium risk → awaiting explicit confirm, never executed silently.
    expect(task?.status).toBe('awaitingConfirm');

    // Confirming moves it into the ordinary step pipeline; execution revalidates policy.
    store.confirmTask(taskId as string);
    store.tick(Date.now() + 2000);
    const after = store.state.tasks.find((entry) => entry.id === taskId);
    expect(['awaitingApproval', 'executing', 'succeeded']).toContain(after?.status);
  });

  it('fails the whole run before dispatching anything when an action is invalid or unknown', () => {
    const store = makeStore();
    const beforeNotifications = store.state.notifications.length;
    const beforeTasks = store.state.tasks.length;
    const id = createFlow(store, {
      actions: [
        { id: 'a1', kind: 'notify', params: { title: 'Would have fired' } },
        { id: 'a2', kind: 'connectorAction', agentId: 'agent-ada', connector: 'github', action: 'nope.nope', params: {} },
      ],
    });
    store.runFlowNow(id);
    const flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.runs[0]).toMatchObject({ result: 'failed', errorCode: 'FLOW_UNKNOWN_ACTION', reason: 'manual' });
    expect(flow?.runs[0]?.actions).toEqual([{ stepId: 'a2', kind: 'connectorAction', status: 'failed', errorCode: 'FLOW_UNKNOWN_ACTION' }]);
    expect(flow?.failureStreak).toBe(1);
    expect(store.state.notifications.length).toBe(beforeNotifications);
    expect(store.state.tasks.length).toBe(beforeTasks);
    expect(store.state.audit.at(-1)).toMatchObject({ action: 'flow.run', result: 'failure', errorCode: 'FLOW_UNKNOWN_ACTION' });
  });

  it('permission drift fails the run and an active e-stop pauses it without running actions', () => {
    const store = makeStore();
    const drifted = createFlow(store, {
      actions: [{ id: 'a1', kind: 'notify', params: { title: 'Nope' } }],
      permissionSnapshot: ['github.this.was.never.granted'],
    });
    store.runFlowNow(drifted);
    const driftFlow = store.state.flows.find((entry) => entry.id === drifted);
    expect(driftFlow?.runs[0]).toMatchObject({ result: 'failed', errorCode: 'FLOW_PERMISSION_REVOKED' });
    expect(driftFlow?.failureStreak).toBe(1);

    const store2 = makeStore();
    const before = store2.state.notifications.length;
    store2.engageEStop();
    const notified = store2.state.notifications.length;
    const id = createFlow(store2, { actions: [{ id: 'a1', kind: 'notify', params: { title: 'Should not fire' } }] });
    store2.runFlowNow(id);
    const flow = store2.state.flows.find((entry) => entry.id === id);
    expect(flow?.runs[0]).toMatchObject({ result: 'paused', errorCode: 'ESTOP_ACTIVE' });
    expect(flow?.runs[0]?.actions).toEqual([]);
    expect(flow?.status).toBe('autoPaused');
    expect(flow?.enabled).toBe(false);
    // The pause notification is raised, but the flow's own notify action never ran.
    expect(store2.state.notifications.length).toBe(notified + 1);
    expect(store2.state.notifications.some((notification) => notification.titleKey === 'notif.flowNotify')).toBe(false);
    expect(store2.state.notifications[0]?.titleKey).toBe('notif.flowPaused');
    expect(notified).toBeGreaterThanOrEqual(before);
    expect(store2.state.audit.at(-1)).toMatchObject({ action: 'flow.run', result: 'blocked', errorCode: 'ESTOP_ACTIVE' });
  });

  it('tick fires due schedule and condition flows through the same engine, with condition cooldown', () => {
    const store = makeStore();
    const now = Date.now();
    const conditionId = createFlow(store, {
      name: 'Always notify',
      trigger: { kind: 'condition', expression: 'unread_notifications >= 0', connector: 'local' },
      actions: [{ id: 'a1', kind: 'notify', params: { title: 'Condition tick' } }],
    });
    const beforeFlowNotices = store.state.notifications.filter((notification) => notification.titleKey === 'notif.flowNotify').length;
    store.tick(now);
    const condition = store.state.flows.find((entry) => entry.id === conditionId);
    expect(condition?.runs[0]).toMatchObject({ result: 'success', reason: 'condition' });
    expect(store.state.notifications.filter((notification) => notification.titleKey === 'notif.flowNotify').length).toBe(beforeFlowNotices + 1);
    expect(condition?.lastRun).toBe(now);

    // Within 30 minutes the condition flow does not fire again.
    store.tick(now + 60_000);
    expect(store.state.flows.find((entry) => entry.id === conditionId)?.runs.length).toBe(condition?.runs.length);

    const scheduleId = createFlow(store, {
      name: 'Due schedule',
      trigger: { kind: 'schedule', cron: '*/15 * * * *' },
      actions: [{ id: 'a1', kind: 'notify', params: { title: 'Scheduled tick' } }],
    });
    store.state.flows = store.state.flows.map((entry) => (entry.id === scheduleId ? { ...entry, nextRun: now - 1 } : entry));
    store.tick(now);
    const scheduled = store.state.flows.find((entry) => entry.id === scheduleId);
    expect(scheduled?.runs[0]).toMatchObject({ result: 'success', reason: 'schedule' });
    expect(scheduled?.nextRun).toBeGreaterThan(now);
    expect(store.state.audit.filter((event) => event.action === 'flow.run').some((event) => event.actor === 'system')).toBe(true);
  });

  it('auto-pauses after repeated failed runs and records a paused notification once', () => {
    const store = makeStore();
    const id = createFlow(store, {
      actions: [{ id: 'a1', kind: 'connectorAction', agentId: 'agent-ada', connector: 'github', action: 'missing.action', params: {} }],
    });
    store.state.flows = store.state.flows.map((entry) => (entry.id === id ? { ...entry, failureStreak: 2 } : entry));
    const before = store.state.notifications.length;
    store.runFlowNow(id);
    const flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.failureStreak).toBe(3);
    expect(flow?.status).toBe('autoPaused');
    expect(flow?.autoPauseReason).toBe('failureStreak');
    expect(flow?.runs[0]?.result).toBe('failed');
    const pauseNotices = store.state.notifications.slice(0, store.state.notifications.length - before);
    expect(pauseNotices.some((notification) => notification.titleKey === 'notif.flowPaused' && notification.params?.flow === 'Test flow')).toBe(true);
    expect(Date.now() - (flow?.lastRun ?? 0)).toBeLessThanOrEqual(HOUR);
  });

  it('runs actions in order and stops at the first failing action, keeping earlier task ids', () => {
    const store = makeStore();
    const id = createFlow(store, {
      name: 'Partial failure',
      actions: [
        { id: 'a1', kind: 'dispatchAgent', agentId: 'agent-maya', intentId: 'triageInbox', params: {} },
        // Leo lacks github.issue.close: statically valid, denied by policy at dispatch time.
        { id: 'a2', kind: 'connectorAction', agentId: 'agent-leo', connector: 'github', action: 'issue.close', params: { repo: 'acme/omni-web' } },
        { id: 'a3', kind: 'notify', params: { title: 'Never reached' } },
      ],
    });
    const before = store.state.notifications.filter((notification) => notification.titleKey === 'notif.flowNotify').length;
    store.runFlowNow(id);
    const flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.runs[0]?.result).toBe('failed');
    expect(flow?.runs[0]?.errorCode).toBe('PERM_DENIED');
    expect(flow?.runs[0]?.taskIds?.length).toBe(2);
    expect(flow?.runs[0]?.actions?.map((action) => [action.stepId, action.status])).toEqual([
      ['a1', 'done'],
      ['a2', 'failed'],
    ]);
    expect(store.state.notifications.filter((notification) => notification.titleKey === 'notif.flowNotify').length).toBe(before);
    // The blocked connector action still produced an observable (cancelled/blocked) task.
    const blockedTask = store.state.tasks.find((task) => task.id === flow?.runs[0]?.taskIds?.[1]);
    expect(blockedTask?.agentId).toBe('agent-leo');
  });
});

describe('flow retry / backoff', () => {
  it('schedules one retry after a failed run and succeeds when the cause clears (clearing the timer)', () => {
    const store = makeStore();
    store.state.agents = store.state.agents.map((agent) => (agent.id === 'agent-maya' ? { ...agent, status: 'offline' } : agent));
    const id = store.createFlow({
      name: 'Retry flow',
      trigger: { kind: 'condition', expression: 'unread_notifications > 9999', connector: 'local' },
      actions: [{ id: 'a1', kind: 'dispatchAgent', agentId: 'agent-maya', intentId: 'triageInbox', params: {} }],
      permissionInherit: 'user',
      permissionSnapshot: [],
      retryPolicy: { attempts: 2, intervalMinutes: 5 },
    });
    store.setFlowStatus(id, 'enable');
    store.runFlowNow(id);
    let flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.status).toBe('enabled');
    expect(flow?.failureStreak).toBe(1);
    expect(flow?.retryAttempt).toBe(1);
    expect(flow?.retryAt).toBeGreaterThan(Date.now());
    expect(flow?.runs[0]).toMatchObject({ result: 'failed', reason: 'manual', errorCode: 'FLOW_INVALID_ACTION', retryAt: flow?.retryAt });
    const due = flow?.retryAt as number;

    // Not due yet: nothing runs.
    store.tick(due - 1000);
    expect(store.state.flows.find((entry) => entry.id === id)?.runs.length).toBe(1);

    // The cause clears before the retry: the scheduled retry now succeeds.
    store.state.agents = store.state.agents.map((agent) => (agent.id === 'agent-maya' ? { ...agent, status: 'standby' } : agent));
    store.tick(due + 10);
    flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.runs[0]).toMatchObject({ result: 'success', reason: 'retry' });
    expect(flow?.runs[0]?.taskId).toBeTruthy();
    expect(flow?.failureStreak).toBe(0);
    expect(flow?.retryAt).toBeUndefined();
    expect(flow?.retryAttempt).toBeUndefined();
  });

  it('exhausts the retry policy, clears the timer, and auto-pauses on the third consecutive failure', () => {
    const store = makeStore();
    const id = createFlow(store, {
      name: 'Always failing',
      actions: [{ id: 'a1', kind: 'connectorAction', agentId: 'agent-leo', connector: 'github', action: 'issue.close', params: { repo: 'acme/omni-web' } }],
    }); // helper retryPolicy: 1 attempt, 5 minutes
    store.runFlowNow(id);
    let flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.failureStreak).toBe(1);
    expect(flow?.retryAttempt).toBe(1);
    expect(flow?.retryAt).toBeDefined();
    const due = flow?.retryAt as number;

    // The one allowed retry fails too: attempts exhausted → timer cleared, still enabled.
    store.tick(due + 1);
    flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.runs[0]).toMatchObject({ result: 'failed', reason: 'retry' });
    expect(flow?.failureStreak).toBe(2);
    expect(flow?.retryAt).toBeUndefined();
    expect(flow?.retryAttempt).toBeUndefined();
    expect(flow?.status).toBe('enabled');

    // No lingering retry fires later.
    store.tick(due + 60_000);
    expect(store.state.flows.find((entry) => entry.id === id)?.runs.length).toBe(2);

    // A third manual failure hits the failure streak threshold; no retry is scheduled.
    store.runFlowNow(id);
    flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.failureStreak).toBe(3);
    expect(flow?.status).toBe('autoPaused');
    expect(flow?.retryAt).toBeUndefined();
    expect(flow?.runs[0]?.retryAt).toBeUndefined();
  });

  it('e-stop pauses a flow without scheduling a retry, and enabling/resuming resets the episode', () => {
    const store = makeStore();
    store.engageEStop();
    const id = createFlow(store, { name: 'E-stop retry', actions: [{ id: 'a1', kind: 'notify', params: { title: 'Nope' } }] });
    store.runFlowNow(id);
    let flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.runs[0]?.result).toBe('paused');
    expect(flow?.retryAt).toBeUndefined();
    expect(flow?.retryAttempt).toBeUndefined();
    expect(flow?.status).toBe('autoPaused');

    // Resuming starts a fresh failure streak.
    store.releaseEStop();
    store.setFlowStatus(id, 'resume');
    flow = store.state.flows.find((entry) => entry.id === id);
    expect(flow?.status).toBe('enabled');
    expect(flow?.failureStreak).toBe(0);
  });
});

describe('flow duplicate and run feedback', () => {
  it('duplicates a flow into a disabled draft with cloned actions and no history or timers', () => {
    const store = makeStore();
    const sourceId = 'flow-morning';
    const before = store.state.flows.find((entry) => entry.id === sourceId);
    expect(before).toBeTruthy();
    store.state.flows = store.state.flows.map((entry) =>
      entry.id === sourceId ? { ...entry, failureStreak: 2, retryAt: Date.now() + 60_000, retryAttempt: 1 } : entry,
    );
    const copyId = store.duplicateFlow(sourceId);
    expect(copyId).toBeTruthy();
    expect(copyId).not.toBe(sourceId);
    const copy = store.state.flows.find((entry) => entry.id === copyId);
    const original = store.state.flows.find((entry) => entry.id === sourceId);
    expect(copy).toMatchObject({ name: `${original?.name} (copy)`, status: 'disabled', enabled: false, failureStreak: 0, runs: [] });
    expect(copy?.lastRun).toBeUndefined();
    expect(copy?.nextRun).toBeUndefined();
    expect(copy?.retryAt).toBeUndefined();
    expect(copy?.retryAttempt).toBeUndefined();
    expect(copy?.autoPauseReason).toBeUndefined();
    expect(copy?.trigger).toEqual(original?.trigger);
    expect(copy?.retryPolicy).toEqual(original?.retryPolicy);
    expect(copy?.permissionSnapshot).toEqual(original?.permissionSnapshot);
    expect(copy?.actions).toHaveLength(original?.actions.length ?? 0);
    copy?.actions.forEach((action, index) => {
      const sourceAction = original?.actions[index];
      expect(action.id).not.toBe(sourceAction?.id);
      expect(action).toMatchObject({ kind: sourceAction?.kind, agentId: sourceAction?.agentId, intentId: sourceAction?.intentId });
      expect(action.params).toEqual(sourceAction?.params);
      expect(action.params).not.toBe(sourceAction?.params);
    });
    // The original keeps its history, failure episode and pending retry.
    expect(original?.failureStreak).toBe(2);
    expect(original?.retryAttempt).toBe(1);
    expect(original?.runs.length).toBeGreaterThan(0);
    expect(original?.status).toBe('enabled');
    expect(store.state.audit.at(-1)).toMatchObject({ action: 'flow.create', resource: copyId, result: 'success' });
    expect(store.duplicateFlow('no-such-flow')).toBeNull();
  });

  it('runFlowNow returns the recorded result (success / failed / paused) or null when not enabled', () => {
    const store = makeStore();
    expect(store.runFlowNow('flow-weekly')).toBeNull(); // seeded flow is disabled
    expect(store.runFlowNow('missing-flow')).toBeNull();

    const okId = createFlow(store, { name: 'OK notify', actions: [{ id: 'a1', kind: 'notify', params: { title: 'ok' } }] });
    expect(store.runFlowNow(okId)).toBe('success');

    const failId = createFlow(store, {
      name: 'Failing send',
      actions: [{ id: 'a1', kind: 'connectorAction', agentId: 'agent-leo', connector: 'github', action: 'issue.close', params: { repo: 'acme/omni-web' } }],
    });
    expect(store.runFlowNow(failId)).toBe('failed');

    // A flow enabled while the emergency stop is active can be triggered manually and
    // must record `paused` instead of running its actions.
    store.engageEStop();
    const pausedId = createFlow(store, { name: 'Paused notify', actions: [{ id: 'a1', kind: 'notify', params: { title: 'paused' } }] });
    expect(store.runFlowNow(pausedId)).toBe('paused');
  });
});
