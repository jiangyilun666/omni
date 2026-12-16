/**
 * "Work review / 工作复盘": a grounded local answer over the last 7 days of real state.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore, type AppState } from '../src/core/store/store';
import { buildWeeklyReview } from '../src/core/chat/review';
import { localAssistantOf, routeMessage } from '../src/core/chat/router';
import { translate } from '../src/core/i18n';
import type { Agent, Approval, Backup, Flow, Task } from '../src/core/types';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const DAY = 86_400_000;
const en = (key: string, params?: Record<string, string | number>) => translate('en', key, params);

const task = (id: string, patch: Partial<Task> & { status: Task['status']; agentId: string; title: string }): Task =>
  ({
    id,
    sessionId: 'session-1',
    prompt: patch.title,
    riskLevel: 'medium',
    reversibility: 'compensable',
    steps: [],
    createdAt: NOW - DAY,
    updatedAt: NOW - DAY,
    timeoutAt: NOW + DAY,
    handoffChain: [patch.agentId],
    hasReversibleSideEffects: false,
    hasCompensableSideEffects: false,
    ...patch,
  }) as unknown as Task;

const approval = (id: string, patch: Partial<Approval> & { status: Approval['status']; taskId: string }): Approval =>
  ({
    id,
    stepId: 'step-1',
    snapshotId: 'snap-1',
    riskLevel: 'high',
    reversibility: 'irreversible',
    createdAt: NOW - 2 * DAY,
    expiresAt: NOW + DAY,
    ...patch,
  }) as unknown as Approval;

const flow = (id: string, patch: Partial<Flow> & { status: Flow['status'] }): Flow =>
  ({
    id,
    name: id,
    trigger: { kind: 'schedule', cron: '0 9 * * 1-5' },
    actions: [],
    permissionInherit: 'creator',
    permissionSnapshot: [],
    enabled: patch.status === 'enabled',
    failureStreak: 0,
    retryPolicy: { attempts: 2, intervalMinutes: 10 },
    runs: [],
    ...patch,
  }) as unknown as Flow;

function makeState(store: OmniStore, override: Partial<AppState>): AppState {
  return {
    ...store.state,
    tasks: [],
    approvals: [],
    flows: [],
    backups: [],
    agents: [
      { id: 'agent-ada', name: 'Ada', role: 'Research analyst' } as unknown as Agent,
      { id: 'agent-maya', name: 'Maya', role: 'Executive assistant' } as unknown as Agent,
    ],
    ...override,
  };
}

describe('work review routing', () => {
  it('routes review phrases without hijacking real work orders', () => {
    expect(localAssistantOf('本周复盘')).toEqual({ kind: 'review' });
    expect(localAssistantOf('这周做了什么')).toEqual({ kind: 'review' });
    expect(localAssistantOf('工作总结')).toEqual({ kind: 'review' });
    expect(localAssistantOf('weekly review')).toEqual({ kind: 'review' });
    expect(localAssistantOf('what did I do this week?')).toEqual({ kind: 'review' });
    expect(routeMessage('本周复盘')).toEqual({ kind: 'review' });
    // Real work orders and existing local answers keep their meaning.
    expect(localAssistantOf('写一份本周总结')).toBeNull();
    expect(localAssistantOf('帮我生成本周复盘')).toBeNull();
    expect(localAssistantOf('本周周报发我一份')).toBeNull();
    expect(localAssistantOf('今日简报')).toEqual({ kind: 'briefing' });
    expect(localAssistantOf('下一步该做什么')).toEqual({ kind: 'nextStep' });
  });

  it('answers in chat with a notice, grounded content and action chips', () => {
    const store = new OmniStore({ persist: false });
    store.sendPrompt('本周复盘', 'agent-ada');
    const reply = [...store.state.messages].reverse().find((message) => message.role === 'assistant');
    expect(reply?.meta).toBe('notice');
    expect(reply?.content).toContain('Work review · last 7 days');
    expect(reply?.content).toContain('Repeat-work check');
    expect(reply?.actions?.some((action) => action.labelKey === 'chat.action.openTasks')).toBe(true);
  });
});

describe('buildWeeklyReview', () => {
  it('counts only the last 7 days and summarises tasks, employees, approvals, automations and repeat work', () => {
    const store = new OmniStore({ persist: false });
    const state = makeState(store, {
      tasks: [
        task('r1', { status: 'succeeded', agentId: 'agent-ada', title: 'Review open pull requests', intentId: 'reviewPr', createdAt: NOW - DAY, updatedAt: NOW - DAY }),
        task('r2', { status: 'succeeded', agentId: 'agent-ada', title: 'Review open pull requests', intentId: 'reviewPr', createdAt: NOW - 2 * DAY, updatedAt: NOW - 2 * DAY }),
        task('r3', { status: 'succeeded', agentId: 'agent-ada', title: 'Review open pull requests', intentId: 'reviewPr', createdAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY }),
        task('f1', { status: 'failed', agentId: 'agent-maya', title: 'Send the report', createdAt: NOW - DAY, updatedAt: NOW - DAY }),
        task('c1', { status: 'cancelled', agentId: 'agent-maya', title: 'Old ask', createdAt: NOW - 2 * DAY, updatedAt: NOW - 2 * DAY }),
        task('open-1', { status: 'executing', agentId: 'agent-ada', title: 'Long task', createdAt: NOW - 3 * DAY, updatedAt: NOW - 1 * DAY }),
        task('in-1', { status: 'awaitingInput', agentId: 'agent-maya', title: 'Needs detail', createdAt: NOW - 1 * DAY, updatedAt: NOW - 1 * DAY }),
        task('old-1', { status: 'succeeded', agentId: 'agent-ada', title: 'Old done', intentId: 'reviewPr', createdAt: NOW - 20 * DAY, updatedAt: NOW - 20 * DAY }),
      ],
      approvals: [
        approval('ap1', { status: 'approved', taskId: 'open-1', decidedAt: NOW - DAY }),
        approval('ap2', { status: 'rejected', taskId: 'f1', decidedAt: NOW - 2 * DAY }),
        approval('ap3', { status: 'pending', taskId: 'open-1', riskLevel: 'high', createdAt: NOW - 3600_000 }),
        approval('old-ap', { status: 'approved', taskId: 'old-1', decidedAt: NOW - 20 * DAY }),
      ],
      flows: [
        flow('f-enabled', {
          status: 'enabled',
          runs: [
            { at: NOW - DAY, result: 'success' },
            { at: NOW - 2 * DAY, result: 'failed' },
            { at: NOW - 20 * DAY, result: 'success' },
          ],
        }),
        flow('f-paused', { status: 'autoPaused', runs: [{ at: NOW - DAY, result: 'failed' }] }),
      ],
    });
    const review = buildWeeklyReview(state, en, NOW);
    expect(review.stats).toMatchObject({
      done: 3,
      failed: 1,
      cancelled: 1,
      active: 1,
      awaitingInput: 1,
      approvalApproved: 1,
      approvalRejected: 1,
      approvalPending: 1,
      flowRuns: 3,
      flowOk: 1,
      flowFailed: 2,
      enabledFlows: 1,
      autoPausedFlows: 1,
    });
    expect(review.stats.suggestions).toBeGreaterThanOrEqual(1);
    expect(review.title).toContain('Work review · last 7 days');
    expect(review.plain).toContain('Completed 3 task(s) in the last 7 days; 1 failed, 1 cancelled; 1 still open, 1 waiting for your answer.');
    expect(review.plain).toContain('Employee output: Ada (3 done / 0 failed)');
    expect(review.plain).toContain('Maya (0 done / 1 failed)');
    expect(review.plain).toContain('Approvals: 1 approved, 1 rejected in 7 days; 1 waiting now.');
    expect(review.plain).toContain('Automations: 3 run(s) in 7 days (1 succeeded, 2 failed); 1 enabled, 1 auto-paused.');
    expect(review.plain).toContain('Repeat work detected:');
    expect(review.plain).toContain('3 times in 7 days');
    expect(review.plain).toContain('Suggested next step: 1 approval(s) waiting');
    expect(review.actions.map((action) => `${action.kind}:${action.id}`)).toEqual([
      'panel:approvals',
      'panel:tasks',
      'route:flows',
      'panel:settings:backup',
    ]);
    expect(review.approvalIds).toEqual(['ap3']);
    expect(review.taskIds).toEqual(['f1', 'open-1']);
  });

  it('handles an empty week without inventing activity', () => {
    const store = new OmniStore({ persist: false });
    const state = makeState(store, { backups: [{ id: 'b1' } as unknown as Backup] });
    const review = buildWeeklyReview(state, en, NOW);
    expect(review.stats).toMatchObject({ done: 0, failed: 0, flowRuns: 0, suggestions: 0, approvalPending: 0 });
    expect(review.plain).toContain('No task activity in the last 7 days');
    expect(review.plain).toContain('Repeat-work check: no eligible intent reached 3 successful runs in the last 7 days.');
    expect(review.plain).toContain('Suggested next step: No blockers found');
    expect(review.plain).not.toContain('Employee output');
    expect(review.actions).toEqual([]);
    expect(review.approvalIds).toEqual([]);
    expect(review.taskIds).toEqual([]);
  });
});
