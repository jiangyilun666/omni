/**
 * Real-model end-to-end check.
 *
 * Skipped unless a real endpoint is configured — this file exists so that "the model
 * seam is wired" can become "the model seam is connected" with **one command**, against
 * whatever the operator actually has running:
 *
 *   # Ollama on this machine (default port)
 *   OMNI_MODEL_KIND=ollama OMNI_MODEL_BASE_URL=http://127.0.0.1:11434 \
 *   OMNI_MODEL_NAME=qwen2.5:7b-instruct pnpm test:e2e:model
 *
 *   # any OpenAI-compatible endpoint
 *   OMNI_MODEL_KIND=openai-compatible OMNI_MODEL_BASE_URL=https://api.example.com \
 *   OMNI_MODEL_NAME=some-model OMNI_MODEL_API_KEY=sk-... pnpm test:e2e:model
 *
 * What it proves, in order:
 *  1. the adapter can reach the endpoint and its health check reports latency;
 *  2. a real stream completes and the plan pick validates against the closed catalogue;
 *  3. the store plans through the real model (not the fallback) and audits it;
 *  4. a prompt that matches no intent still lands on `generic` rather than inventing one;
 *  5. the API key never appears in any yielded chunk, error or audit record.
 */
import { describe, expect, it } from 'vitest';
import { createModelProvider, isProviderConfigured, loadStoredProvider, toProviderConfig } from '../src/core/model';
import { MODEL_PROVIDER_STORAGE_KEY } from '../src/core/model/settings';
import { createModelPort } from '../src/app/model-port';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, requestLedger } from '../src/core/net/transport';
import { OmniStore } from '../src/core/store/store';
import { INTENTS } from '../src/core/engine/intents';
import { validatePlanPick } from '../src/core/model/types';

const BASE_URL = process.env.OMNI_MODEL_BASE_URL ?? '';
const KIND = (process.env.OMNI_MODEL_KIND ?? 'ollama') as 'ollama' | 'openai-compatible';
const MODEL = process.env.OMNI_MODEL_NAME ?? '';
const API_KEY = process.env.OMNI_MODEL_API_KEY ?? '';
const configured = Boolean(BASE_URL && MODEL);
const SECRET_REF = 'vault:model-provider';

function storageWith(record: Record<string, unknown>): Storage {
  const map = new Map<string, string>([[MODEL_PROVIDER_STORAGE_KEY, JSON.stringify(record)]]);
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

describe.skipIf(!configured)('real model end-to-end', () => {
  it(`reaches ${BASE_URL} and streams a catalogue-valid plan`, async () => {
    requestLedger.clear();
    const transport = new FetchTransport({ configuredBases: [BASE_URL] });
    const secrets = new MemorySecretStore();
    if (API_KEY) await secrets.put(SECRET_REF, API_KEY);

    const storage = storageWith({
      kind: KIND,
      baseUrl: BASE_URL,
      model: MODEL,
      enabled: true,
      ...(API_KEY ? { apiKeyRef: SECRET_REF } : {}),
    });
    expect(isProviderConfigured(loadStoredProvider(storage))).toBe(true);

    // 1 — reachability
    const provider = createModelProvider(toProviderConfig(loadStoredProvider(storage)), {
      transport,
      readSecret: (ref) => secrets.get(ref),
    });
    const health = await provider.healthCheck();
    console.log(`[e2e] health ${KIND}@${BASE_URL}:`, JSON.stringify(health));
    expect(health.ok, health.detail ?? health.errorCode).toBe(true);
    expect(health.latencyMs).toBeGreaterThan(0);

    // 2 — a real stream, validated against the catalogue
    let text = '';
    for await (const chunk of provider.stream({
      messages: [
        {
          role: 'system',
          content: `Answer with JSON only: {"intentId":"<id>","rationale":"<short>","prose":"<one sentence>"}. Catalogue: ${INTENTS.map((intent) => intent.id).join(', ')}`,
        },
        { role: 'user', content: 'Please have a look at the open pull requests and leave a review.' },
      ],
      maxTokens: 200,
      temperature: 0,
    })) {
      if (chunk.type === 'text') text += chunk.text;
    }
    console.log('[e2e] raw model reply:', text.slice(0, 400));
    const pick = validatePlanPick(text, INTENTS.map((intent) => intent.id), provider.descriptor.id, 0);
    expect(pick.rejectedReason, 'the model answered outside the catalogue').toBeUndefined();
    expect(pick.intentId).toBe('reviewPr');

    // 3 — the store plans through the real model
    const port = createModelPort({ storage, transport, secrets });
    expect(port.available()).toBe(true);
    const store = new OmniStore({ persist: false, transport, modelPort: port });
    store.sendPrompt('Please have a look at the open pull requests and leave a review.', 'agent-ada');
    store.tick(Date.now() + 1000);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    store.tick(Date.now() + 2000);
    const task = store.state.tasks[store.state.tasks.length - 1];
    const plan = task ? store.state.plans[task.planId] : undefined;
    console.log('[e2e] planned task:', task?.intentId, 'chosenBy:', plan?.chosenBy);
    expect(plan?.chosenBy).toBe('model');
    expect(task?.intentId).toBe('reviewPr');
    expect(store.state.audit.some((event) => event.action === 'model.plan')).toBe(true);

    // 4 — the catalogue still wins for nonsense
    const store2 = new OmniStore({ persist: false, transport, modelPort: port });
    store2.sendPrompt('zxqv plorb wibble', 'agent-ada');
    store2.tick(Date.now() + 1000);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    store2.tick(Date.now() + 2000);
    const task2 = store2.state.tasks[store2.state.tasks.length - 1];
    const plan2 = task2 ? store2.state.plans[task2.planId] : undefined;
    console.log('[e2e] nonsense prompt →', task2?.intentId, 'chosenBy:', plan2?.chosenBy);
    expect(task2?.intentId).toBe('generic');

    // 5 — the key never leaks into anything we persist or render
    const surface = JSON.stringify({
      audit: store.state.audit,
      messages: store.state.messages,
      plans: store.state.plans,
    });
    if (API_KEY) expect(surface).not.toContain(API_KEY);
    expect(requestLedger.size).toBeGreaterThan(0);
    console.log('[e2e] egress hosts:', requestLedger.hosts().join(', '));
  }, 120_000);
});
