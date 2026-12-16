import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { shouldFire } from '../src/core/engine/flows';
import type { Flow, FlowStep } from '../src/core/types';
import '../src/features/flows/messages';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });

interface FlowOverrides {
  name?: string;
  trigger?: Flow['trigger'];
  actions?: FlowStep[];
  permissionSnapshot?: string[];
  descriptionKey?: string;
}

function makeFlow(store: OmniStore, overrides: FlowOverrides = {}): string {
  return store.createFlow({
    name: overrides.name ?? 'Editable flow',
    trigger: overrides.trigger ?? { kind: 'schedule', cron: '0 9 * * 1-5' },
    actions: overrides.actions ?? [{ id: 'a1', kind: 'notify', params: { title: 'Hello' } }],
    permissionInherit: 'user',
    permissionSnapshot: overrides.permissionSnapshot ?? ['github.pr.list'],
    retryPolicy: { attempts: 2, intervalMinutes: 10 },
    ...(overrides.descriptionKey ? { descriptionKey: overrides.descriptionKey } : {}),
  });
}

const flowById = (store: OmniStore, id: string): Flow => {
  const flow = store.state.flows.find((entry) => entry.id === id);
  if (!flow) throw new Error(`flow ${id} not found`);
  return flow;
};

describe('store updateFlow', () => {
  it('rejects unknown flows and invalid edits without touching state or audit', () => {
    const store = makeStore();
    const id = makeFlow(store);
    const original = flowById(store, id);
    const beforeAudit = store.state.audit.length;
    const validTrigger: Flow['trigger'] = { kind: 'condition', expression: 'failed_tasks >= 1', connector: 'local' };
    const validActions: FlowStep[] = [{ id: 'a1', kind: 'notify', params: { title: 'Edited' } }];

    expect(store.updateFlow('missing-flow', { name: 'X', trigger: validTrigger, actions: validActions })).toBe(false);
    expect(store.updateFlow(id, { name: '   ', trigger: validTrigger, actions: validActions })).toBe(false);
    expect(store.updateFlow(id, { name: '', trigger: validTrigger, actions: validActions })).toBe(false);
    expect(store.updateFlow(id, { name: 'X', trigger: validTrigger, actions: [] })).toBe(false);

    // Invalid trigger shapes: bad cron, blank/violating expression, unknown connector, unknown kind.
    expect(store.updateFlow(id, { name: 'X', trigger: { kind: 'schedule', cron: '' }, actions: validActions })).toBe(false);
    expect(store.updateFlow(id, { name: 'X', trigger: { kind: 'schedule', cron: 'not a cron' }, actions: validActions })).toBe(false);
    expect(
      store.updateFlow(id, { name: 'X', trigger: { kind: 'condition', expression: '  ', connector: 'local' }, actions: validActions }),
    ).toBe(false);
    expect(
      store.updateFlow(id, {
        name: 'X',
        trigger: { kind: 'condition', expression: 'x >= 1', connector: 'nope' as unknown as 'local' },
        actions: validActions,
      }),
    ).toBe(false);
    expect(
      store.updateFlow(id, { name: 'X', trigger: { kind: 'event', expression: 'x' } as unknown as Flow['trigger'], actions: validActions }),
    ).toBe(false);

    // Invalid action shapes: blank id, unknown kind, blank notify title, missing agent target, malformed params.
    expect(
      store.updateFlow(id, { name: 'X', trigger: validTrigger, actions: [{ id: ' ', kind: 'notify', params: { title: 'x' } }] }),
    ).toBe(false);
    expect(
      store.updateFlow(id, {
        name: 'X',
        trigger: validTrigger,
        actions: [{ id: 'a1', kind: 'bogus', params: {} } as unknown as FlowStep],
      }),
    ).toBe(false);
    expect(store.updateFlow(id, { name: 'X', trigger: validTrigger, actions: [{ id: 'a1', kind: 'notify', params: {} }] })).toBe(false);
    expect(
      store.updateFlow(id, {
        name: 'X',
        trigger: validTrigger,
        actions: [{ id: 'a1', kind: 'dispatchAgent', intentId: 'triageInbox', params: {} }],
      }),
    ).toBe(false);
    expect(
      store.updateFlow(id, {
        name: 'X',
        trigger: validTrigger,
        actions: [{ id: 'a1', kind: 'notify', params: [] as unknown as Record<string, unknown> }],
      }),
    ).toBe(false);
    expect(
      store.updateFlow(id, {
        name: 'X',
        trigger: validTrigger,
        actions: validActions,
        permissionSnapshot: 'github.pr.list' as unknown as string[],
      }),
    ).toBe(false);
    expect(
      store.updateFlow(id, {
        name: 'X',
        trigger: validTrigger,
        actions: validActions,
        permissionSnapshot: ['github.pr.list', 42 as unknown as string],
      }),
    ).toBe(false);

    expect(flowById(store, id)).toBe(original);
    expect(store.state.audit.length).toBe(beforeAudit);
  });

  it('updates name, trigger, actions and permission snapshot with fresh cloned params', () => {
    const store = makeStore();
    const id = makeFlow(store, { descriptionKey: 'flow.weekly.desc' });
    store.setFlowStatus(id, 'enable');
    const before = flowById(store, id);
    expect(before.status).toBe('enabled');

    const nested = { repo: 'acme/omni-web', filters: { labels: ['bug'] } };
    const nextActions: FlowStep[] = [
      {
        id: 'a1',
        kind: 'connectorAction',
        agentId: 'agent-leo',
        connector: 'github',
        action: 'pr.list',
        params: { ...nested },
      },
      { id: 'a2', kind: 'notify', params: { title: 'Edited notification' } },
    ];
    const snapshot = ['github.pr.list', 'notion.notion.create'];

    const ok = store.updateFlow(id, {
      name: '  Edited flow  ',
      trigger: { kind: 'condition', expression: '  failed_tasks >= 2  ', connector: 'gitea' },
      actions: nextActions,
      permissionSnapshot: snapshot,
    });
    expect(ok).toBe(true);

    const updated = flowById(store, id);
    expect(updated).not.toBe(before);
    expect(updated.name).toBe('Edited flow');
    expect(updated.trigger).toEqual({ kind: 'condition', expression: 'failed_tasks >= 2', connector: 'gitea' });
    expect(updated.actions).toEqual(nextActions);
    expect(updated.actions).not.toBe(nextActions);
    expect(updated.actions[0]).not.toBe(nextActions[0]);
    expect(updated.actions[0]?.params).not.toBe(nextActions[0]?.params);
    expect(updated.actions[0]?.params.filters).not.toBe(nested.filters);

    // Caller-side mutations after the call must not leak into stored state.
    (nextActions[0]!.params as Record<string, unknown>).repo = 'mutated/repo';
    nested.filters.labels.push('mutated');
    expect(updated.actions[0]?.params.repo).toBe('acme/omni-web');
    expect(updated.actions[0]?.params.filters).toEqual({ labels: ['bug'] });

    expect(updated.permissionSnapshot).toEqual(snapshot);
    expect(updated.permissionSnapshot).not.toBe(snapshot);
    expect(updated.permissionInherit).toBe('user');
    expect(updated.retryPolicy).toEqual({ attempts: 2, intervalMinutes: 10 });
    expect(updated.descriptionKey).toBe('flow.weekly.desc');
    expect(store.state.flows.filter((entry) => entry.id === id)).toHaveLength(1);

    // Safety/review rule: always saved as a disabled draft.
    expect(updated.status).toBe('disabled');
    expect(updated.enabled).toBe(false);
    expect(updated.nextRun).toBeUndefined();
    expect(updated.failureStreak).toBe(0);
    expect(updated.autoPauseReason).toBeUndefined();
    expect(updated.retryAt).toBeUndefined();
    expect(updated.retryAttempt).toBeUndefined();

    const audit = store.state.audit.at(-1);
    expect(audit).toMatchObject({
      actor: 'you',
      agent: 'user',
      action: 'flow.update',
      resource: id,
      paramsMasked: { name: 'Edited flow', actions: 2 },
      result: 'success',
    });
    // Action params (which may hold sensitive values) are not copied into the audit.
    expect(audit?.paramsMasked).toEqual({ name: 'Edited flow', actions: 2 });
    expect(JSON.stringify(audit?.paramsMasked)).not.toContain('acme/omni-web');
  });

  it('keeps the existing permission snapshot when the patch omits it', () => {
    const store = makeStore();
    const id = makeFlow(store, { permissionSnapshot: ['github.pr.list'] });
    const before = flowById(store, id);
    const ok = store.updateFlow(id, {
      name: 'Renamed',
      trigger: { kind: 'condition', expression: 'pending_approvals >= 2', connector: 'local' },
      actions: [{ id: 'a1', kind: 'notify', params: { title: 'Hi' } }],
    });
    expect(ok).toBe(true);
    const updated = flowById(store, id);
    expect(updated.name).toBe('Renamed');
    expect(updated.permissionSnapshot).toEqual(['github.pr.list']);
    expect(updated.permissionSnapshot).toBe(before.permissionSnapshot);
  });

  it('forces an enabled schedule flow into a disabled draft and clears timers while keeping history', () => {
    const store = makeStore();
    const id = makeFlow(store, { trigger: { kind: 'schedule', cron: '*/5 * * * *' } });
    store.setFlowStatus(id, 'enable');
    // Run once so there is real history, then simulate a failure/retry episode.
    expect(store.runFlowNow(id)).toBe('success');
    store.state.flows = store.state.flows.map((entry) =>
      entry.id === id
        ? { ...entry, failureStreak: 2, retryAt: Date.now() + 60_000, retryAttempt: 1, autoPauseReason: 'failureStreak' }
        : entry,
    );

    const before = flowById(store, id);
    expect(before.status).toBe('enabled');
    expect(typeof before.nextRun).toBe('number');
    expect(before.runs.length).toBe(1);
    expect(typeof before.lastRun).toBe('number');

    const ok = store.updateFlow(id, {
      name: 'Schedule edited',
      trigger: { kind: 'schedule', cron: '0 6 * * *' },
      actions: [{ id: 'a1', kind: 'notify', params: { title: 'Edited' } }],
    });
    expect(ok).toBe(true);

    const updated = flowById(store, id);
    expect(updated.status).toBe('disabled');
    expect(updated.enabled).toBe(false);
    expect(updated.nextRun).toBeUndefined();
    expect(updated.retryAt).toBeUndefined();
    expect(updated.retryAttempt).toBeUndefined();
    expect(updated.failureStreak).toBe(0);
    expect(updated.autoPauseReason).toBeUndefined();
    // History is kept, not reset.
    expect(updated.runs).toBe(before.runs);
    expect(updated.runs.length).toBe(1);
    expect(updated.lastRun).toBe(before.lastRun);
    expect(updated.trigger).toEqual({ kind: 'schedule', cron: '0 6 * * *' });

    // The draft becomes runnable only after the user reviews and enables it.
    expect(store.runFlowNow(id)).toBeNull();
    expect(shouldFire(updated, Date.now() + 10 * 24 * 60 * 60 * 1000, store.flowMetricSnapshot())).toBeNull();
    store.setFlowStatus(id, 'enable');
    expect(flowById(store, id).status).toBe('enabled');
    expect(typeof flowById(store, id).nextRun).toBe('number');
  });

  it('editing an auto-paused flow clears auto-pause but keeps its run history and lastRun', () => {
    const store = makeStore();
    const id = 'flow-inbox-condition';
    const before = flowById(store, id);
    expect(before.status).toBe('autoPaused');
    expect(before.autoPauseReason).toBe('failureStreak');
    expect(before.runs.length).toBeGreaterThan(0);

    const ok = store.updateFlow(id, {
      name: 'Edited reminder',
      trigger: { kind: 'condition', expression: 'pending_approvals >= 2', connector: 'local' },
      actions: [{ id: 'a1', kind: 'notify', params: { title: 'Review pending approvals' } }],
    });
    expect(ok).toBe(true);

    const updated = flowById(store, id);
    expect(updated.name).toBe('Edited reminder');
    expect(updated.status).toBe('disabled');
    expect(updated.enabled).toBe(false);
    expect(updated.autoPauseReason).toBeUndefined();
    expect(updated.failureStreak).toBe(0);
    expect(updated.retryAt).toBeUndefined();
    expect(updated.retryAttempt).toBeUndefined();
    expect(updated.nextRun).toBeUndefined();
    expect(updated.runs.length).toBe(before.runs.length);
    expect(updated.lastRun).toBe(before.lastRun);
    expect(updated.permissionInherit).toBe(before.permissionInherit);
    expect(updated.retryPolicy).toEqual(before.retryPolicy);
    expect(updated.permissionSnapshot).toEqual(before.permissionSnapshot);
  });

  it('keeps duplicateFlow working alongside the edit API', () => {
    const store = makeStore();
    const id = makeFlow(store, {
      name: 'Source flow',
      actions: [{ id: 'a1', kind: 'notify', params: { title: 'Source' } }],
    });
    store.setFlowStatus(id, 'enable');
    const sourceBefore = flowById(store, id);

    const copyId = store.duplicateFlow(id);
    expect(copyId).toBeTruthy();
    expect(copyId).not.toBe(id);
    const copy = flowById(store, copyId as string);
    const source = flowById(store, id);
    expect(copy).toMatchObject({
      name: `${sourceBefore.name} (copy)`,
      status: 'disabled',
      enabled: false,
      failureStreak: 0,
      runs: [],
    });
    expect(copy.lastRun).toBeUndefined();
    expect(copy.nextRun).toBeUndefined();
    expect(copy.retryAt).toBeUndefined();
    expect(copy.retryAttempt).toBeUndefined();
    expect(copy.actions).toHaveLength(source.actions.length);
    expect(copy.actions[0]?.id).not.toBe(source.actions[0]?.id);
    expect(copy.actions[0]?.params).toEqual(source.actions[0]?.params);
    expect(copy.actions[0]?.params).not.toBe(source.actions[0]?.params);
    expect(copy.trigger).toEqual(source.trigger);
    expect(copy.permissionSnapshot).toEqual(source.permissionSnapshot);
    // Duplicating must not disturb the original.
    expect(source).toEqual(sourceBefore);
    expect(store.duplicateFlow('no-such-flow')).toBeNull();
  });
});
