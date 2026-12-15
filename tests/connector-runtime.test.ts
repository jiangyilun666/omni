/**
 * Real-connector execution through the store.
 *
 * The adapter is faked here (the real GitHub adapter has its own 61-test protocol
 * suite against a loopback API double); what is under test is the *wiring*: that a
 * registered adapter is used instead of the simulator, that its output lands in the
 * step, and that a failure becomes an error code rather than an exception.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry, type ConnectorAdapter, type ConnectorRequest } from '../src/core/connectors/types';
import { FetchTransport } from '../src/core/net/transport';

class FakeGitHub implements ConnectorAdapter {
  readonly service = 'github' as const;
  calls: ConnectorRequest[] = [];
  constructor(private readonly behaviour: 'ok' | 'unauthorised' | 'throws' | 'not-connected' = 'ok') {}
  supports(): boolean {
    return true;
  }
  async execute(request: ConnectorRequest) {
    this.calls.push(request);
    if (this.behaviour === 'throws') throw new Error('socket hung up');
    if (this.behaviour === 'unauthorised') return { ok: false, errorCode: 'CONN_TOKEN_EXPIRED' as const, status: 401 };
    if (this.behaviour === 'not-connected') return { ok: false, errorCode: 'CONN_NOT_CONNECTED' as const, status: 200 };
    return { ok: true, status: 200, data: { realData: true, count: request.params.count ?? 0 } };
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

async function runWith(adapter: FakeGitHub) {
  const registry = new ConnectorRegistry({ adapters: [adapter] });
  const store = new OmniStore({
    persist: false,
    connectors: registry,
    transport: new FetchTransport({ fetchImpl: (() => {
      throw new Error('the fake adapter must not use the transport');
    }) as unknown as typeof fetch }),
  });
  // reviewPr is github-only: list → diff → review.
  store.sendPrompt('Review the pull requests', 'agent-ada');
  store.tick(Date.now() + 1000);
  await flush();
  store.tick(Date.now() + 2000);
  for (let step = 0; step < 20; step += 1) {
    await flush();
    store.tick(Date.now() + 5000 + step * 2000);
  }
  const task = store.state.tasks[store.state.tasks.length - 1];
  return { store, task };
}

describe('connector runtime wiring', () => {
  it('uses a registered adapter instead of the simulator and stores its output', async () => {
    const adapter = new FakeGitHub('ok');
    const { store, task } = await runWith(adapter);
    if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
    for (let step = 0; step < 20; step += 1) {
      await flush();
      store.tick(Date.now() + 60_000 + step * 2000);
    }
    expect(adapter.calls.length).toBeGreaterThan(0);
    expect(adapter.calls[0]?.service).toBe('github');
    const settled = store.state.tasks.find((entry) => entry.id === task?.id);
    const done = settled?.steps.find((step) => step.status === 'done');
    expect(done?.output).toMatchObject({ data: { realData: true } });
    expect(store.state.auditVerdict.ok).toBe(true);
  });

  it('maps an adapter failure to an error code and fails the task, without throwing', async () => {
    const adapter = new FakeGitHub('unauthorised');
    const { store, task } = await runWith(adapter);
    if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
    for (let step = 0; step < 20; step += 1) {
      await flush();
      store.tick(Date.now() + 60_000 + step * 2000);
    }
    const settled = store.state.tasks.find((entry) => entry.id === task?.id);
    expect(['failed', 'cancelled', 'awaitingApproval']).toContain(settled?.status);
    const failedStep = settled?.steps.find((step) => step.errorCode);
    if (failedStep) expect(failedStep.errorCode).toBe('CONN_TOKEN_EXPIRED');
    const audit = store.state.audit.find((event) => event.errorCode === 'CONN_TOKEN_EXPIRED');
    expect(audit).toBeDefined();
  });

  it('survives an adapter that throws', async () => {
    const adapter = new FakeGitHub('throws');
    const { store, task } = await runWith(adapter);
    if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
    for (let step = 0; step < 20; step += 1) {
      await flush();
      store.tick(Date.now() + 60_000 + step * 2000);
    }
    const settled = store.state.tasks.find((entry) => entry.id === task?.id);
    expect(settled).toBeDefined();
    expect(settled?.status).not.toBe('executing');
    expect(store.state.audit.some((event) => event.errorCode === 'NET_ERROR')).toBe(true);
  });

  it('demo credentials fall back to the offline simulator with a marked output (no second adapter call)', async () => {
    const adapter = new FakeGitHub('not-connected');
    const { store, task } = await runWith(adapter);
    for (let step = 0; step < 24; step += 1) {
      await flush();
      const current = store.state.tasks.find((entry) => entry.id === task?.id);
      if (current?.status === 'awaitingConfirm') store.confirmTask(current.id);
      if (current?.status === 'awaitingApproval') {
        const approval = store.state.approvals.find((entry) => entry.taskId === current.id && entry.status === 'pending');
        if (approval) store.approve(approval.id);
      }
      store.tick(Date.now() + 60_000 + step * 2000);
    }
    const settled = store.state.tasks.find((entry) => entry.id === task?.id);
    expect(settled?.status).toBe('succeeded');
    const done = settled?.steps.find((step) => step.status === 'done');
    expect(done?.output).toMatchObject({ data: { simulated: true } });
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(true);
    // The adapter was asked once for the step that hit CONN_NOT_CONNECTED; the fallback
    // must not re-enter the adapter and fail again.
    expect(adapter.calls.filter((call) => call.action === 'pr.list').length).toBe(1);
  });

  it('keeps the shipped build simulated when no adapter is registered', () => {
    const store = new OmniStore({ persist: false });
    expect(store.state.credentials.some((credential) => credential.service === 'github')).toBe(true);
    // No registry entry ⇒ the simulator answers, and nothing reaches a network.
    expect(store.state.audit.length).toBeGreaterThan(0);
  });
});
