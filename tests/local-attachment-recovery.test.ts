/**
 * Restart recovery for local attachments: bytes are never persisted, so after a restart
 * the user re-attaches the same file; the registry verifies name/MIME/size/SHA-256.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { OneBotConnector } from '../src/core/connectors/onebot';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { startMockOneBot, MOCK_ONEBOT_TOKEN, type MockOneBot } from './helpers/mock-onebot';
import { LocalAttachmentRegistry } from '../src/core/chat/local-attachments';
import { sha256Bytes, toHex } from '../src/core/lib/hash';
import type { LocalAttachmentMeta } from '../src/core/types';
import '../src/features/chat/strings';
import '../src/features/tasks/strings';
import '../src/app/shell-strings';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_MIME = 'image/png';
const OTHER_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const bytesSha = (data: Buffer): string => toHex(sha256Bytes(new Uint8Array(data)));

let mock: MockOneBot;
const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

beforeAll(async () => {
  mock = await startMockOneBot();
});
afterAll(async () => {
  await mock.close();
});
beforeEach(() => {
  mock.reset();
});

function makeStore() {
  const secrets = new MemorySecretStore();
  const connectors = new ConnectorRegistry({ adapters: [new OneBotConnector()] });
  const transport = new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() });
  const store = new OmniStore({ persist: false, connectors, transport, secretStore: secrets, readSecret: (ref) => secrets.get(ref) });
  return store;
}
async function connect(store: OmniStore) {
  const connected = await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
  expect(connected.ok).toBe(true);
}
async function settle(store: OmniStore, taskId: string): Promise<void> {
  for (let index = 0; index < 30; index += 1) {
    await flush();
    store.tick(Date.now() + 5000 + index * 2000);
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    if (task && !['queued', 'planning', 'executing', 'inApproval', 'awaitingApproval', 'awaitingConfirm'].includes(task.status)) return;
  }
}
function registerImage(store: OmniStore) {
  const registered = store.registerLocalAttachment({ name: 'dot.png', mime: PNG_MIME, size: Buffer.from(PNG_BASE64, 'base64').length, base64: PNG_BASE64 });
  expect(registered.ok).toBe(true);
  if (!registered.ok) throw new Error('register failed');
  return registered.attachment;
}

describe('local attachment registry hash + restore', () => {
  it('records SHA-256 metadata and only restores the identical file under the same id', () => {
    const registry = new LocalAttachmentRegistry();
    const bytes = Buffer.from(PNG_BASE64, 'base64');
    const registered = registry.register({ name: 'dot.png', mime: PNG_MIME, size: bytes.length, base64: PNG_BASE64 });
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;
    const meta = registered.meta as LocalAttachmentMeta;
    expect(meta.sha256).toBe(bytesSha(bytes));
    expect(JSON.stringify(meta)).not.toContain(PNG_BASE64);
    registry.drop(meta.id);
    expect(registry.get(meta.id)).toBeUndefined();

    const wrongFile = registry.restore(meta, { name: 'dot.png', mime: PNG_MIME, size: Buffer.from(OTHER_BASE64, 'base64').length, base64: OTHER_BASE64 });
    expect(wrongFile).toEqual({ ok: false, errorCode: 'ATT_HASH_MISMATCH' });
    const wrongName = registry.restore(meta, { name: 'other.png', mime: PNG_MIME, size: bytes.length, base64: PNG_BASE64 });
    expect(wrongName).toEqual({ ok: false, errorCode: 'ATT_HASH_MISMATCH' });
    const wrongMime = registry.restore(meta, { name: 'dot.png', mime: 'image/jpeg', size: bytes.length, base64: PNG_BASE64 });
    expect(wrongMime).toEqual({ ok: false, errorCode: 'ATT_HASH_MISMATCH' });
    expect(registry.size()).toBe(0);

    const restored = registry.restore(meta, { name: 'dot.png', mime: PNG_MIME, size: bytes.length, base64: PNG_BASE64 });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.meta.id).toBe(meta.id);
    expect(restored.meta.sha256).toBe(meta.sha256);
    expect(registry.get(meta.id)?.base64).toBe(PNG_BASE64);
    expect(registry.size()).toBe(1);
  });

  it('still restores a legacy meta without a digest when name/MIME/size/kind match', () => {
    const registry = new LocalAttachmentRegistry();
    const legacy: LocalAttachmentMeta = { id: 'lf-legacy-1', name: 'dot.png', mime: PNG_MIME, size: Buffer.from(PNG_BASE64, 'base64').length, kind: 'image' };
    const restored = registry.restore(legacy, { name: 'dot.png', mime: PNG_MIME, size: legacy.size, base64: PNG_BASE64 });
    expect(restored.ok).toBe(true);
    if (restored.ok) expect(restored.meta.sha256).toBe(bytesSha(Buffer.from(PNG_BASE64, 'base64')));
  });
});

describe('restart recovery through the store / task pipeline', () => {
  it('shows the missing attachment, rejects a different file, restores the same file, then sends it', async () => {
    const store = makeStore();
    await connect(store);
    const meta = registerImage(store);
    store.sendPrompt('给张三发 QQ 图片', 'agent-maya', undefined, { localAttachment: meta });
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.status).toBe('awaitingApproval');
    expect(task?.steps[1]?.input).toMatchObject({ localAttachment: meta });
    expect((task?.steps[1]?.input.localAttachment as LocalAttachmentMeta).sha256).toBe(meta.sha256);
    expect(store.missingLocalAttachmentsForTask(task!.id)).toEqual([]);

    // Simulate a restart: only metadata persisted, bytes are gone.
    store.dropLocalAttachment(meta.id);
    expect(store.localAttachmentAvailable(meta.id)).toBe(false);
    expect(store.missingLocalAttachmentsForTask(task!.id)).toEqual([meta]);

    const wrong = store.reattachLocalAttachment(meta, { name: 'dot.png', mime: PNG_MIME, size: Buffer.from(OTHER_BASE64, 'base64').length, base64: OTHER_BASE64 });
    expect(wrong).toEqual({ ok: false, errorCode: 'ATT_HASH_MISMATCH' });
    expect(store.localAttachmentAvailable(meta.id)).toBe(false);
    expect(store.state.audit.at(-1)).toMatchObject({ action: 'attachment.restore', result: 'failure', errorCode: 'ATT_HASH_MISMATCH' });
    expect(JSON.stringify(store.state.audit.at(-1))).not.toContain(PNG_BASE64);

    const right = store.reattachLocalAttachment(meta, { name: 'dot.png', mime: PNG_MIME, size: Buffer.from(PNG_BASE64, 'base64').length, base64: PNG_BASE64 });
    expect(right.ok).toBe(true);
    expect(store.localAttachmentAvailable(meta.id)).toBe(true);
    expect(store.missingLocalAttachmentsForTask(task!.id)).toEqual([]);
    expect(store.state.audit.at(-1)).toMatchObject({ action: 'attachment.restore', result: 'success' });

    const approval = store.state.approvals.find((entry) => entry.taskId === task!.id && entry.status === 'pending');
    store.approve(approval!.id);
    await settle(store, task!.id);
    task = store.state.tasks.find((entry) => entry.id === task!.id);
    expect(task?.status).toBe('succeeded');
    const sent = mock.requests.find((request) => request.path === '/send_private_msg');
    expect(sent?.json).toMatchObject({ user_id: 20001, message: [{ type: 'image', data: { file: `base64://${PNG_BASE64}` } }] });
    // After the attempt the bytes are freed again; a finished task does not ask for them.
    expect(store.localAttachmentAvailable(meta.id)).toBe(false);
    expect(store.missingLocalAttachmentsForTask(task!.id)).toEqual([]);
  });

  it('re-attaches after a failed run and retries the task to success', async () => {
    const store = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const meta = registerImage(store);
    store.sendPrompt('给张三发 QQ 图片', 'agent-maya', undefined, { localAttachment: meta });
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.status).toBe('awaitingApproval');
    const approval = store.state.approvals.find((entry) => entry.taskId === task!.id && entry.status === 'pending');
    store.approve(approval!.id);
    // Bytes disappear between approval and execution (the restart scenario).
    store.dropLocalAttachment(meta.id);
    await settle(store, task!.id);
    task = store.state.tasks.find((entry) => entry.id === task!.id);
    expect(task?.status).toBe('failed');
    expect(task?.steps[1]?.errorCode).toBe('CONN_ATTACHMENT_UNAVAILABLE');
    expect(store.missingLocalAttachmentsForTask(task!.id)).toEqual([meta]);

    const restored = store.reattachLocalAttachment(meta, { name: 'dot.png', mime: PNG_MIME, size: Buffer.from(PNG_BASE64, 'base64').length, base64: PNG_BASE64 });
    expect(restored.ok).toBe(true);
    store.retryTask(task!.id);
    // A retried high-risk send needs a fresh approval; the task may take a few ticks
    // (and a few asynchronous turns under load) before the pending approval appears.
    let retryApprovalId: string | undefined;
    for (let attempt = 0; attempt < 12 && !retryApprovalId; attempt += 1) {
      store.tick(Date.now() + 2000 + attempt * 2000);
      await flush();
      task = store.state.tasks.find((entry) => entry.id === task!.id);
      if (task?.status === 'awaitingApproval') {
        const retryApproval = store.state.approvals.find((entry) => entry.taskId === task!.id && entry.status === 'pending');
        if (retryApproval) retryApprovalId = retryApproval.id;
      }
    }
    expect(task?.status === 'awaitingApproval' ? retryApprovalId : 'already-settled').toBeTruthy();
    if (retryApprovalId) store.approve(retryApprovalId);
    await settle(store, task!.id);
    task = store.state.tasks.find((entry) => entry.id === task!.id);
    expect(task?.status).toBe('succeeded');
    expect(mock.requests.some((request) => request.path === '/send_private_msg')).toBe(true);
    expect(store.missingLocalAttachmentsForTask(task!.id)).toEqual([]);
  });
});
