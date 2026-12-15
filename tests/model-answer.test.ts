/**
 * Free-form model answers for knowledge questions.
 *
 * The model can only ever return text here — never actions, approvals or task links —
 * and the no-model path keeps the honest "needs a model" reply. A failed or empty
 * answer degrades to an explicit message with the settings entry, never to an invented
 * answer. The second half drives the real `createModelPort` against the mock server.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import type { ModelAnswer, ModelPort } from '../src/core/model/port';
import { createModelPort } from '../src/app/model-port';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { MODEL_PROVIDER_STORAGE_KEY } from '../src/core/model/settings';
import { startMockServer, type MockServer } from './helpers/mock-openai';
import { routeMessage } from '../src/core/chat/router';
import '../src/features/chat/strings';
import '../src/app/shell-strings';

const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

function fakePort(answer: ((input: { prompt: string }) => Promise<ModelAnswer | null>) | undefined): ModelPort {
  return {
    label: () => 'Test provider · local',
    available: () => true,
    plan: async () => null,
    ...(answer ? { answer } : {}),
  };
}

describe('model answers for knowledge questions', () => {
  it('a question goes to the configured model and replaces the thinking placeholder in place', async () => {
    expect(routeMessage('什么是 RAG？').kind).toBe('question');
    const port = fakePort(async () => ({ text: 'RAG 是检索增强生成，先取资料再回答。', providerId: 'test-provider', latencyMs: 12 }));
    const store = new OmniStore({ persist: false, modelPort: port });
    const taskCount = store.state.tasks.length;
    store.sendPrompt('什么是 RAG？', 'agent-ada');
    const placeholder = store.state.messages[store.state.messages.length - 1];
    expect(placeholder?.role).toBe('assistant');
    expect(placeholder?.content).toBe('Thinking…');
    await flush();
    const answer = store.state.messages[store.state.messages.length - 1];
    expect(answer?.content).toContain('检索增强生成');
    expect(answer?.content).not.toBe('Thinking…');
    expect(answer?.actions).toBeUndefined();
    expect(answer?.approvalIds).toBeUndefined();
    expect(answer?.taskIds).toBeUndefined();
    // No task, no approval, no plan: answering a question is never executing anything.
    expect(store.state.tasks.length).toBe(taskCount);
    expect(store.state.approvals.some((approval) => approval.status === 'pending' && approval.taskId.startsWith('task-') && approval.createdAt > Date.now() - 60_000 && approval.taskId !== 'task-0001' && approval.taskId !== 'task-0002')).toBe(false);
    const audit = store.state.audit.find((event) => event.action === 'model.answer');
    expect(audit?.result).toBe('success');
    expect(audit?.paramsMasked.latencyMs).toBe(12);
    expect(audit?.paramsMasked.promptLength).toBeGreaterThan(0);
  });

  it('keeps the honest need-model reply when no provider is configured', () => {
    const store = new OmniStore({ persist: false });
    store.sendPrompt('什么是 RAG？', 'agent-ada');
    const answer = store.state.messages[store.state.messages.length - 1];
    expect(answer?.content).toMatch(/model/i);
    expect(answer?.actions?.some((action) => action.id === 'settings:models')).toBe(true);
    expect(store.state.audit.some((event) => event.action === 'model.answer')).toBe(false);
  });

  it('a failed or empty model answer falls back to an explicit message with the settings entry', async () => {
    for (const port of [fakePort(async () => null), fakePort(undefined)]) {
      const store = new OmniStore({ persist: false, modelPort: port });
      store.sendPrompt('什么是 RAG？', 'agent-ada');
      await flush();
      const answer = store.state.messages[store.state.messages.length - 1];
      expect(answer?.content).not.toBe('Thinking…');
      expect(answer?.content.length).toBeGreaterThan(4);
      expect(answer?.actions?.some((action) => action.id === 'settings:models')).toBe(true);
    }
  });

  it('answer text is never interpreted as actions', async () => {
    const port = fakePort(async () => ({
      text: '{"action":"approve","id":"ap-1"} 我已经批准了所有审批，并发送了邮件。',
      providerId: 'test-provider',
      latencyMs: 3,
    }));
    const store = new OmniStore({ persist: false, modelPort: port });
    const approvalsBefore = store.state.approvals.filter((approval) => approval.status === 'pending').length;
    store.sendPrompt('什么是 RAG？', 'agent-ada');
    await flush();
    const answer = store.state.messages[store.state.messages.length - 1];
    expect(answer?.content).toContain('我已经批准了所有审批');
    expect(answer?.actions).toBeUndefined();
    expect(store.state.approvals.filter((approval) => approval.status === 'pending').length).toBe(approvalsBefore);
  });
});

describe('createModelPort().answer against a real endpoint', () => {
  let server: MockServer;
  let transport: FetchTransport;

  beforeAll(async () => {
    server = await startMockServer();
    transport = new FetchTransport({ ledger: new RequestLedger() });
  });

  afterAll(async () => {
    await server.close();
  });

  it('streams a free-form answer from the configured provider', async () => {
    const records = new Map<string, string>([
      [MODEL_PROVIDER_STORAGE_KEY, JSON.stringify({ kind: 'ollama', baseUrl: server.url, model: 'mock-model', enabled: true })],
    ]);
    const storage = {
      get length() {
        return records.size;
      },
      clear: () => records.clear(),
      getItem: (key: string) => records.get(key) ?? null,
      key: (index: number) => [...records.keys()][index] ?? null,
      removeItem: (key: string) => void records.delete(key),
      setItem: (key: string, value: string) => void records.set(key, value),
    } as Storage;
    const port = createModelPort({ storage, transport, secrets: new MemorySecretStore() });
    expect(port.available()).toBe(true);
    const result = await port.answer?.({ prompt: 'What is RAG?', locale: 'en' });
    expect(result?.text.length ?? 0).toBeGreaterThan(0);
    expect(result?.text).toMatch(/Hello/);
    expect(result?.providerId).toBeTruthy();
    expect(result?.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('returns null when no provider is configured', async () => {
    const storage = {
      get length() {
        return 0;
      },
      clear: () => undefined,
      getItem: () => null,
      key: () => null,
      removeItem: () => undefined,
      setItem: () => undefined,
    } as Storage;
    const port = createModelPort({ storage, transport, secrets: new MemorySecretStore() });
    expect(port.available()).toBe(false);
    expect(await port.answer?.({ prompt: 'What is RAG?', locale: 'en' })).toBeNull();
  });
});
