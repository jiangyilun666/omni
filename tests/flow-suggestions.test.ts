import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { AUTOMATABLE_INTENT_IDS, suggestAutomations, type FlowSuggestion } from '../src/core/engine/flow-suggestions';
import type { Flow, Task } from '../src/core/types';
import '../src/core/i18n/base';
import '../src/features/chat/strings';
import '../src/app/shell-strings';
import '../src/features/flows/messages';

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

const task = (over: Partial<Task> = {}): Task => ({
  id: `task-${Math.random().toString(36).slice(2, 8)}`,
  sessionId: 'sess-1',
  agentId: 'agent-ada',
  title: 'Review the pull requests',
  prompt: 'review the pull requests',
  status: 'succeeded',
  riskLevel: 'medium',
  reversibility: 'compensable',
  steps: [],
  createdAt: NOW - DAY,
  updatedAt: NOW - DAY,
  timeoutAt: NOW + DAY,
  handoffChain: ['agent-ada'],
  hasReversibleSideEffects: false,
  hasCompensableSideEffects: false,
  intentId: 'reviewPr',
  planId: 'plan-1',
  ...over,
});

const flow = (over: Partial<Flow> = {}): Flow => ({
  id: 'flow-1',
  name: 'Existing flow',
  trigger: { kind: 'schedule', cron: '0 9 * * 1-5' },
  actions: [],
  permissionInherit: 'user',
  permissionSnapshot: [],
  status: 'enabled',
  enabled: true,
  failureStreak: 0,
  retryPolicy: { attempts: 2, intervalMinutes: 10 },
  runs: [],
  ...over,
});

describe('repeated work → automation suggestions', () => {
  it('needs at least three successful human-started runs inside the window', () => {
    expect(suggestAutomations({ tasks: [], flows: [], now: NOW })).toEqual([]);
    expect(suggestAutomations({ tasks: [task(), task()], flows: [], now: NOW })).toEqual([]);
    const three = [task({ id: 't1', updatedAt: NOW - 3 * DAY }), task({ id: 't2', updatedAt: NOW - 2 * DAY }), task({ id: 't3', updatedAt: NOW - DAY })];
    const suggestions = suggestAutomations({ tasks: three, flows: [], now: NOW });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({ id: 'reviewPr:agent-ada', intentId: 'reviewPr', agentId: 'agent-ada', count: 3, lastRunAt: NOW - DAY });
    expect([...(suggestions[0]?.taskIds ?? [])].sort()).toEqual(['t1', 't2', 't3']);
    expect(AUTOMATABLE_INTENT_IDS).toContain('reviewPr');
    expect(AUTOMATABLE_INTENT_IDS).not.toContain('sendQQMessage');
  });

  it('ignores failed/queued tasks, automation-generated tasks, old tasks and non-automatable intents', () => {
    const tasks = [
      task({ id: 'ok1' }),
      task({ id: 'ok2' }),
      task({ id: 'ok3' }),
      task({ id: 'failed', status: 'failed' }),
      task({ id: 'queued', status: 'queued' }),
      task({ id: 'auto', flowId: 'flow-x' }),
      task({ id: 'old1', updatedAt: NOW - 40 * DAY }),
      task({ id: 'old2', updatedAt: NOW - 40 * DAY }),
      task({ id: 'old3', updatedAt: NOW - 40 * DAY }),
      task({ id: 'send1', intentId: 'sendQQMessage' }),
      task({ id: 'send2', intentId: 'sendQQMessage' }),
      task({ id: 'send3', intentId: 'sendQQMessage' }),
    ];
    const suggestions = suggestAutomations({ tasks, flows: [], now: NOW });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]?.taskIds).toEqual(expect.arrayContaining(['ok1', 'ok2', 'ok3']));
    expect(suggestions[0]?.taskIds).not.toEqual(expect.arrayContaining(['failed']));
    expect(suggestions[0]?.count).toBe(3);
  });

  it('never suggests an intent already covered by any flow, and keeps agents separate', () => {
    const covered = flow({ actions: [{ id: 'a1', kind: 'dispatchAgent', agentId: 'agent-ada', intentId: 'reviewPr', params: {} }], status: 'disabled', enabled: false });
    const tasks = [task({ id: 't1' }), task({ id: 't2' }), task({ id: 't3' })];
    expect(suggestAutomations({ tasks, flows: [covered], now: NOW })).toEqual([]);

    const byAgent = [
      ...tasks,
      task({ id: 'm1', agentId: 'agent-nova' }),
      task({ id: 'm2', agentId: 'agent-nova' }),
      task({ id: 'm3', agentId: 'agent-nova' }),
    ];
    const suggestions = suggestAutomations({ tasks: byAgent, flows: [], now: NOW });
    expect(suggestions.map((entry) => entry.id).sort()).toEqual(['reviewPr:agent-ada', 'reviewPr:agent-nova']);
    expect(suggestions.every((entry) => entry.count === 3)).toBe(true);
  });

  it('sorts by count then last run and respects a custom threshold/window', () => {
    const tasks = [
      task({ id: 'a1', intentId: 'reviewPr' }),
      task({ id: 'a2', intentId: 'reviewPr' }),
      task({ id: 'a3', intentId: 'reviewPr' }),
      task({ id: 'a4', intentId: 'reviewPr' }),
      task({ id: 'b1', intentId: 'weeklyReport', updatedAt: NOW - 2 * DAY }),
      task({ id: 'b2', intentId: 'weeklyReport', updatedAt: NOW - 2 * DAY }),
      task({ id: 'b3', intentId: 'weeklyReport', updatedAt: NOW - 2 * DAY }),
    ];
    const suggestions = suggestAutomations({ tasks, flows: [], now: NOW });
    expect(suggestions.map((entry) => entry.intentId)).toEqual(['reviewPr', 'weeklyReport']);
    expect(suggestions[0]?.count).toBe(4);
    const lowered = suggestAutomations({ tasks, flows: [], now: NOW, threshold: 4 });
    expect(lowered.map((entry) => entry.intentId)).toEqual(['reviewPr']);
    const narrow = suggestAutomations({ tasks: [task({ id: 'x1', updatedAt: NOW - 10 * DAY }), task({ id: 'x2', updatedAt: NOW - 9 * DAY }), task({ id: 'x3', updatedAt: NOW - 8 * DAY })], flows: [], now: NOW, windowDays: 5 });
    expect(narrow).toEqual([]);
  });
});

describe('automation suggestions in the store', () => {
  it('turns a repeated workflow into a disabled draft flow and then stops suggesting it', () => {
    const base = Date.now();
    const store = new OmniStore({ persist: false, now: base });
    store.state.tasks = [
      ...store.state.tasks,
      task({ id: 'rep-1', updatedAt: base - 3 * DAY }),
      task({ id: 'rep-2', updatedAt: base - 2 * DAY }),
      task({ id: 'rep-3', updatedAt: base - DAY }),
    ];
    const suggestions = store.flowSuggestions();
    const target = suggestions.find((entry: FlowSuggestion) => entry.intentId === 'reviewPr' && entry.agentId === 'agent-ada');
    expect(target?.count).toBeGreaterThanOrEqual(3);
    expect(target?.taskIds).toEqual(expect.arrayContaining(['rep-1', 'rep-2', 'rep-3']));
    // Seed flow-morning already automates triageInbox → no suggestion for it.
    expect(suggestions.some((entry) => entry.intentId === 'triageInbox')).toBe(false);

    const auditBefore = store.state.audit.length;
    const flowId = store.createFlowFromSuggestion({ intentId: 'reviewPr', agentId: 'agent-ada' });
    expect(flowId).toBeTruthy();
    const created = store.state.flows.find((entry) => entry.id === flowId);
    expect(created).toMatchObject({ status: 'disabled', enabled: false, permissionInherit: 'user', trigger: { kind: 'schedule', cron: '0 9 * * 1-5' } });
    expect(created?.actions).toEqual([expect.objectContaining({ kind: 'dispatchAgent', agentId: 'agent-ada', intentId: 'reviewPr', params: {} })]);
    expect(created?.permissionSnapshot.length).toBeGreaterThan(0);
    expect(created?.permissionSnapshot).toContain('github.pr.list');
    expect(created?.retryPolicy).toEqual({ attempts: 2, intervalMinutes: 10 });
    expect(store.state.audit.length).toBe(auditBefore + 1);
    expect(store.state.audit.at(-1)).toMatchObject({ action: 'flow.create', resource: flowId, result: 'success' });
    // Once a draft exists the suggestion is gone; a second call refuses to duplicate it.
    expect(store.flowSuggestions().some((entry) => entry.intentId === 'reviewPr' && entry.agentId === 'agent-ada')).toBe(false);
    expect(store.createFlowFromSuggestion({ intentId: 'reviewPr', agentId: 'agent-ada' })).toBeNull();
    expect(store.createFlowFromSuggestion({ intentId: 'reviewPr', agentId: 'agent-missing' })).toBeNull();
    expect(store.createFlowFromSuggestion({ intentId: 'not-an-intent', agentId: 'agent-ada' })).toBeNull();
  });
});
