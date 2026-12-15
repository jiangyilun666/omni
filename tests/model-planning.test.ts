/**
 * Model-backed planning, end to end through the store.
 *
 * The point of these tests is *not* that a model is clever: it is that a model can
 * only choose from the catalogue, that every failure degrades to the deterministic
 * planner, and that the audit log says which of the two actually decided.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import type { ModelPort, ModelPrompt } from '../src/core/model/port';
import type { ModelPlanPick } from '../src/core/model/types';

function fakePort(handler: (input: ModelPrompt) => Promise<ModelPlanPick | null>): ModelPort {
  return {
    label: () => 'Test provider · local',
    available: () => true,
    plan: handler,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

async function planWith(port: ModelPort, prompt = 'do the thing from the standup notes', agentId = 'agent-ada') {
  const store = new OmniStore({ persist: false, modelPort: port });
  store.sendPrompt(prompt, agentId);
  store.tick(Date.now() + 2000);
  await flush();
  store.tick(Date.now() + 3000);
  const task = store.state.tasks[store.state.tasks.length - 1];
  return { store, task };
}

describe('model-backed planning', () => {
  it('lets the model choose a catalogue intent and uses its prose', async () => {
    const port = fakePort(async () => ({
      intentId: 'reviewPr',
      rationale: 'the user asked for a review',
      prose: 'Three PRs are waiting. I read the diffs and ranked the findings.',
      latencyMs: 42,
      providerId: 'test-provider',
    }));
    const { store, task } = await planWith(port);

    expect(task?.intentId).toBe('reviewPr');
    const plan = store.state.plans[task?.planId ?? ''];
    expect(plan?.chosenBy).toBe('model');
    expect(plan?.prose).toContain('Three PRs');
    const answer = store.state.messages.filter((message) => message.role === 'assistant').pop();
    expect(answer?.content).toContain('Three PRs');

    const audit = store.state.audit.find((event) => event.action === 'model.plan');
    expect(audit?.result).toBe('success');
    expect(audit?.paramsMasked.intentId).toBe('reviewPr');
    expect(String(audit?.resource)).toBe('test-provider');
  });

  it('rejects an intent outside the catalogue and falls back to the scanner', async () => {
    const port = fakePort(async () => ({
      intentId: 'delete_everything',
      rationale: 'hallucinated',
      latencyMs: 10,
      providerId: 'test-provider',
      rejectedReason: 'unknown-intent',
    }));
    const { store, task } = await planWith(port, 'review the pull requests');
    // The catalogue wins: the deterministic scanner still recognises the prompt.
    expect(task?.intentId).toBe('reviewPr');
    const plan = store.state.plans[task?.planId ?? ''];
    expect(plan?.chosenBy).toBe('scanner');
    const audit = store.state.audit.find((event) => event.action === 'model.plan');
    expect(audit?.result).toBe('failure');
    expect(audit?.paramsMasked.rejectedReason).toBe('unknown-intent');
  });

  it('degrades to the deterministic planner when the provider throws', async () => {
    const port = fakePort(async () => {
      throw new Error('NET_TIMEOUT');
    });
    const { store, task } = await planWith(port, 'clean up my inbox', 'agent-maya');
    expect(task?.intentId).toBe('triageInbox');
    expect(store.state.plans[task?.planId ?? '']?.chosenBy).toBe('scanner');
    const fallback = store.state.audit.find((event) => event.action === 'model.plan.fallback');
    expect(fallback?.errorCode).toBe('MODEL_BAD_RESPONSE');
    // The task still exists and is waiting for the user, not stuck.
    expect(['awaitingConfirm', 'awaitingApproval', 'executing']).toContain(task?.status);
  });

  it('never calls the model when no provider is configured', async () => {
    let called = 0;
    const store = new OmniStore({ persist: false });
    store.sendPrompt('review the pull requests', 'agent-ada');
    store.tick(Date.now() + 2000);
    await flush();
    expect(called).toBe(0);
    expect(store.modelAvailable()).toBe(false);
    expect(store.modelLabel()).toContain('deterministic');
    const task = store.state.tasks[store.state.tasks.length - 1];
    expect(store.state.plans[task?.planId ?? '']?.chosenBy).toBe('scanner');
  });

  it('records token usage when the provider reports it', async () => {
    const port = fakePort(async () => ({
      intentId: 'weeklyReport',
      rationale: 'weekly summary',
      latencyMs: 88,
      providerId: 'test-provider',
      usage: { inputTokens: 120, outputTokens: 40 },
    }));
    const { store, task } = await planWith(port, 'write the weekly report');
    const audit = store.state.audit.find((event) => event.action === 'model.plan');
    expect(audit?.paramsMasked.inputTokens).toBe(120);
    expect(audit?.paramsMasked.outputTokens).toBe(40);
    expect(task?.intentId).toBe('weeklyReport');
  });
});
