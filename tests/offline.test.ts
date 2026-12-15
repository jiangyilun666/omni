/**
 * Network egress: two modes, one ledger.
 *
 * The old test asserted "zero requests for the whole lifecycle", which is only true
 * of the shipped default. Once a model provider or a real connector is configured,
 * requests *are* expected — so the property that actually has to hold is:
 *
 *   mode A (default, nothing configured)  → zero requests, ever.
 *   mode B (something configured)         → requests only to the registered exits,
 *                                           and never to anything else.
 *
 * Both modes assert against the same `RequestLedger`, which every transport writes to,
 * so this is a property of the code rather than of the test's assumptions.
 */
import { describe, expect, it } from 'vitest';
import { FetchTransport, OfflineTransport, requestLedger, TransportError } from '../src/core/net/transport';
import { OmniStore } from '../src/core/store/store';
import { createModelPort } from '../src/app/model-port';
import { MemorySecretStore } from '../src/core/model/secrets';
import { MODEL_PROVIDER_STORAGE_KEY } from '../src/core/model/settings';

/** A Storage that only remembers the model-provider record. */
function providerStorage(kind: 'openai-compatible' | 'ollama', baseUrl: string, model: string): Storage {
  const map = new Map<string, string>();
  map.set(
    MODEL_PROVIDER_STORAGE_KEY,
    JSON.stringify({ kind, baseUrl, model, enabled: true, apiKeyRef: 'vault:model-provider' }),
  );
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  } as Storage;
}

/** Minimal SSE body: one text delta with a JSON plan pick, then [DONE]. */
function sseResponse(pick: unknown): Response {
  const payload = JSON.stringify(pick);
  const frames = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: payload } }] })}\n\n`,
    'data: [DONE]\n\n',
  ].join('');
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(frames));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('mode A — nothing configured: zero egress (the shipped default)', () => {
  it('a full lifecycle makes no outbound request', async () => {
    requestLedger.clear();
    const store = new OmniStore({ persist: false });
    store.sendPrompt('Back up the workspace', 'agent-nova');
    for (let step = 0; step < 40; step += 1) store.tick(Date.now() + step * 1500);
    const task = store.state.tasks[store.state.tasks.length - 1];
    if (task?.status === 'awaitingConfirm') store.confirmTask(task.id);
    const pending = store.state.approvals.find((approval) => approval.status === 'pending');
    if (pending) store.approve(pending.id);
    for (let step = 0; step < 40; step += 1) store.tick(Date.now() + 100_000 + step * 1500);
    store.engageEStop();
    store.releaseEStop();
    const created = await store.createBackup('offline-test-passphrase');
    expect(created.ok).toBe(true);

    expect(store.state.auditVerdict.ok).toBe(true);
    expect(requestLedger.size).toBe(0);
  });

  it('the offline transport refuses and records instead of silently succeeding', async () => {
    const ledger = new (requestLedger.constructor as typeof import('../src/core/net/transport').RequestLedger)();
    const transport = new OfflineTransport(ledger);
    await expect(
      transport.request({ method: 'GET', url: 'https://api.github.com/repos/acme/web' }),
    ).rejects.toMatchObject({ code: 'NET_OFFLINE' });
    expect(ledger.size).toBe(1);
  });
});

describe('mode B — a model provider is configured: only its exit is used', () => {
  it('plans through the configured endpoint and touches no other host', async () => {
    requestLedger.clear();
    const ledger = new (requestLedger.constructor as typeof import('../src/core/net/transport').RequestLedger)();
    const baseUrl = 'http://127.0.0.1:4799';
    const requested: string[] = [];
    const transport = new FetchTransport({
      ledger,
      // The endpoint is a loopback *configured base*, so class-1 rules apply.
      configuredBases: [baseUrl],
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        requested.push(url);
        return sseResponse({ intentId: 'reviewPr', rationale: 'asked for a review', prose: 'Here is what I found.' });
      }) as unknown as typeof fetch,
    });

    // The adapter resolves the key through the vault; a real sealed key keeps this
    // test on the same path a configured build takes.
    const secrets = new MemorySecretStore();
    await secrets.put('vault:model-provider', 'test-key');
    const store = new OmniStore({
      persist: false,
      transport,
      modelPort: createModelPort({
        storage: providerStorage('openai-compatible', baseUrl, 'test-model'),
        transport,
        secrets,
      }),
    });

    store.sendPrompt('please look at the pull requests', 'agent-ada');
    store.tick(Date.now() + 1000);
    await flush();
    await flush();

    // The request happened, but only to the registered base.
    expect(requested.length).toBeGreaterThan(0);
    for (const url of requested) expect(url.startsWith(baseUrl)).toBe(true);
    expect(ledger.hosts()).toEqual([new URL(baseUrl).host]);

    const plan = Object.values(store.state.plans).find((entry) => entry.chosenBy === 'model');
    expect(plan?.intentId).toBe('reviewPr');
    expect(store.state.audit.some((event) => event.action === 'model.plan')).toBe(true);
  });

  it('a model URL pointing at another host is refused before any socket opens', async () => {
    const ledger = new (requestLedger.constructor as typeof import('../src/core/net/transport').RequestLedger)();
    let attempted: string | null = null;
    const transport = new FetchTransport({
      ledger,
      configuredBases: ['http://127.0.0.1:4799'],
      fetchImpl: (async (input: RequestInfo | URL) => {
        attempted = String(input);
        return sseResponse({});
      }) as unknown as typeof fetch,
    });
    await expect(
      transport.request({ method: 'POST', url: 'http://169.254.169.254/v1/chat/completions', body: '{}' }),
    ).rejects.toBeInstanceOf(TransportError);
    expect(attempted).toBeNull();
    expect(ledger.all()[0]?.errorCode).toBe('SSRF_BLOCKED');
  });
});
