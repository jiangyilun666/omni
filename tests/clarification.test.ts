/**
 * RFC-005 clarification + executor assignment.
 *
 * Clarification: a task parked in `awaitingInput` shows the planner's questions, never
 * executes a step and never raises an approval; e-stop freezes it with the questions
 * intact and resume returns to the question; answering re-plans with the answer appended.
 * Executor: the session remembers a pinned employee; automatic selection picks the
 * employee whose own permissions cover the request; a missing grant is answerable with a
 * one-click alternative.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import type { ModelPort } from '../src/core/model/port';
import type { ModelPlanPick } from '../src/core/model/types';
import '../src/features/chat/strings';
import '../src/app/shell-strings';

const makeStore = () => new OmniStore({ persist: false, now: Date.now() });
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const clarifyStore = () => {
  const store = makeStore();
  const taskId = store.sendPrompt('帮我看看', 'agent-ada') ?? '';
  store.tick(Date.now() + 2000);
  return { store, taskId };
};

describe('clarification (RFC-005)', () => {
  it('a vague request parks the task in awaitingInput with a question and runs nothing', () => {
    const { store, taskId } = clarifyStore();
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task, 'the clarification task should exist').toBeTruthy();
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.length).toBe(1);
    expect(task?.questions?.[0]?.options?.length).toBeGreaterThan(1);
    // Nothing ran, nothing was approved, the employee is occupied.
    expect(task?.steps).toEqual([]);
    expect(store.state.runtime.jobs.some((job) => job.taskId === taskId)).toBe(false);
    expect(store.state.audit.some((event) => event.action === 'task.clarify' && event.taskId === taskId)).toBe(true);
    expect(store.state.approvals.some((approval) => approval.taskId === taskId)).toBe(false);
    expect(store.runningTasks.some((entry) => entry.id === taskId)).toBe(true);
    // The transcript shows the intro and the answer is awaited visibly.
    const last = store.state.messages[store.state.messages.length - 1];
    expect(last?.role).toBe('assistant');
    expect(last?.content.length).toBeGreaterThan(4);
  });

  it('answering writes the Q&A to the transcript and plans again with the answer', () => {
    const { store, taskId } = clarifyStore();
    const before = store.state.messages.length;
    const ok = store.answerClarification(taskId, ['Review the pull requests in acme/omni-web']);
    expect(ok).toBe(true);
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task).toBeTruthy();
    expect(task?.questions).toBeUndefined();
    expect(task?.status).not.toBe('awaitingInput');
    expect(task?.steps.length).toBeGreaterThan(0);
    expect(task?.prompt).toContain('Review the pull requests in acme/omni-web');
    // Plan step ran, but the clarification itself never decided an approval: any approval
    // for this task would have to come from the normal high-risk path of the new plan.
    const newMessages = store.state.messages.slice(before);
    expect(newMessages.some((message) => message.role === 'user' && message.content.includes('Review the pull requests'))).toBe(true);
    expect(newMessages.some((message) => message.role === 'assistant' && message.planId)).toBe(true);
    expect(store.state.audit.some((event) => event.action === 'task.clarify.answer' && event.taskId === taskId)).toBe(true);
  });

  it('rejects empty answers and tasks that are not waiting', () => {
    const { store, taskId } = clarifyStore();
    expect(store.answerClarification(taskId, ['   '])).toBe(false);
    expect(store.answerClarification(taskId, [])).toBe(false);
    expect(store.answerClarification('task-0001', ['x'])).toBe(false);
  });

  it('e-stop freezes a waiting question and resume returns to it with the questions intact', () => {
    const { store, taskId } = clarifyStore();
    const before = store.state.tasks.find((entry) => entry.id === taskId)?.questions?.map((q) => q.text);
    store.pauseTask(taskId);
    const paused = store.state.tasks.find((entry) => entry.id === taskId);
    expect(paused?.status).toBe('paused');
    expect(paused?.prePauseState).toBe('awaitingInput');
    expect(paused?.questions?.map((q) => q.text)).toEqual(before);
    store.resumeTask(taskId);
    const resumed = store.state.tasks.find((entry) => entry.id === taskId);
    expect(resumed?.status).toBe('awaitingInput');
    expect(resumed?.questions?.map((q) => q.text)).toEqual(before);
  });

  it('cancelling from awaitingInput settles the task and closes the question', () => {
    const { store, taskId } = clarifyStore();
    store.cancelTask(taskId, 'user.cancelled');
    expect(store.state.tasks.find((entry) => entry.id === taskId)?.status).toBe('cancelled');
    expect(store.answerClarification(taskId, ['anything'])).toBe(false);
  });

  it('model planner questions are shown the same way, never as a plan', async () => {
    const port: ModelPort = {
      label: () => 'Test provider · local',
      available: () => true,
      plan: async () =>
        ({
          intentId: 'generic',
          rationale: 'needs a repository',
          latencyMs: 5,
          providerId: 'test-provider',
          questions: ['Which repository should I inspect?'],
        }) satisfies ModelPlanPick,
    };
    const store = new OmniStore({ persist: false, modelPort: port });
    const taskId = store.sendPrompt('帮我审查 PR', 'agent-ada') ?? '';
    store.tick(Date.now() + 2000);
    await flush();
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.[0]?.text).toBe('Which repository should I inspect?');
    expect(task?.steps).toEqual([]);
  });

  it('normal work orders do not ask questions', () => {
    const store = makeStore();
    const taskId = store.sendPrompt('Review the pull requests in acme/omni-web', 'agent-ada');
    store.tick(Date.now() + 2000);
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).not.toBe('awaitingInput');
    expect(task?.steps.length).toBeGreaterThan(0);
  });
});

describe('executor assignment', () => {
  it('automatic selection picks an employee whose own grants cover the request', () => {
    const store = makeStore();
    const chosen = store.autoAgentFor('整理收件箱');
    const chosenAgent = store.agent(chosen);
    expect(chosenAgent).toBeTruthy();
    const access = store.agentAccessFor('整理收件箱', chosen);
    expect(access.ok).toBe(true);
    // Ada's grants do not cover the inbox, so the pre-check offers the alternative.
    const adaAccess = store.agentAccessFor('整理收件箱', 'agent-ada');
    expect(adaAccess.ok).toBe(false);
    expect(adaAccess.missing.length).toBeGreaterThan(0);
    expect(adaAccess.alternative?.id).toBe(chosen);
  });

  it('a pinned session executor wins over automatic selection and can be cleared', () => {
    const store = makeStore();
    store.setSessionAgent('agent-ada');
    expect(store.sessionAgent()).toBe('agent-ada');
    expect(store.resolveAgentFor('整理收件箱')).toBe('agent-ada');
    store.setSessionAgent('auto');
    expect(store.sessionAgent()).toBe('auto');
    expect(store.resolveAgentFor('整理收件箱')).toBe(store.autoAgentFor('整理收件箱'));
  });

  it('the executor is per session and defaults to automatic in a new chat', () => {
    const store = makeStore();
    store.setSessionAgent('agent-ada');
    const pinnedSession = store.state.ui.selectedSessionId;
    store.newSession();
    expect(store.sessionAgent()).toBe('auto');
    expect(store.sessionAgent(pinnedSession)).toBe('agent-ada');
  });

  it('sending with no explicit agent uses the resolved executor', () => {
    const store = makeStore();
    store.sendPrompt('整理收件箱');
    const pending = store.state.runtime.pending ?? [];
    const expected = store.autoAgentFor('整理收件箱');
    expect(pending[pending.length - 1]?.agentId).toBe(expected);
  });

  it('a pinned executor is what a chat task uses', () => {
    const store = makeStore();
    store.setSessionAgent('agent-ada');
    store.sendPrompt('整理收件箱');
    const pending = store.state.runtime.pending ?? [];
    expect(pending[pending.length - 1]?.agentId).toBe('agent-ada');
  });
});
