/**
 * QQ local image / local file through OneBot 11:
 * registry limits, intent parsing, planner params, ClarifyCard, approval → send,
 * base64 never persisted / audited, and a missing attachment after restart fails honestly.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { OneBotConnector } from '../src/core/connectors/onebot';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { startMockOneBot, MOCK_ONEBOT_TOKEN, type MockOneBot } from './helpers/mock-onebot';
import { detectIntent, parseQQFileCommand, parseQQImageCommand, resolveStepParams } from '../src/core/engine/intents';
import {
  MAX_LOCAL_IMAGE_BYTES,
  LocalAttachmentRegistry,
  type LocalAttachmentErrorCode,
} from '../src/core/chat/local-attachments';
import type { LocalAttachmentMeta } from '../src/core/types';
import '../src/features/chat/strings';
import '../src/app/shell-strings';

// 1×1 transparent PNG.
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_MIME = 'image/png';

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
  return { store, secrets };
}

async function connect(store: OmniStore) {
  const connected = await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
  expect(connected.ok).toBe(true);
}

/** Advance the scheduler until the task settles (or a cap is reached). */
async function settle(store: OmniStore, taskId: string): Promise<void> {
  for (let index = 0; index < 30; index += 1) {
    await flush();
    store.tick(Date.now() + 5000 + index * 2000);
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    if (task && !['queued', 'planning', 'executing', 'inApproval', 'awaitingApproval', 'awaitingConfirm'].includes(task.status)) return;
  }
}

function approvePending(store: OmniStore, taskId: string): string {
  const approval = store.state.approvals.find((entry) => entry.taskId === taskId && entry.status === 'pending');
  expect(approval).toBeTruthy();
  store.approve(approval!.id);
  return approval!.id;
}

describe('local attachment registry', () => {
  it('accepts valid images/files and returns metadata without the bytes', () => {
    const registry = new LocalAttachmentRegistry();
    const image = registry.register({ name: 'dot.png', mime: PNG_MIME, size: Buffer.from(PNG_BASE64, 'base64').length, base64: PNG_BASE64 });
    expect(image.ok).toBe(true);
    if (!image.ok) return;
    expect(image.meta).toMatchObject({ name: 'dot.png', mime: PNG_MIME, kind: 'image' });
    expect(JSON.stringify(image.meta)).not.toContain(PNG_BASE64);
    expect(registry.get(image.meta.id)?.base64).toBe(PNG_BASE64);
    expect(registry.size()).toBe(1);
    registry.drop(image.meta.id);
    expect(registry.size()).toBe(0);

    const file = registry.register({ name: 'notes.txt', mime: 'text/plain', size: 2, base64: 'aGk=' });
    expect(file.ok).toBe(true);
    if (file.ok) expect(file.meta).toMatchObject({ name: 'notes.txt', mime: 'text/plain', size: 2, kind: 'file' });
  });

  it('rejects blocked types, bad names, invalid base64, size mismatch and oversize payloads', () => {
    const registry = new LocalAttachmentRegistry();
    const errorOf = (result: ReturnType<LocalAttachmentRegistry['register']>): LocalAttachmentErrorCode | 'OK' =>
      result.ok ? 'OK' : result.errorCode;
    expect(errorOf(registry.register({ name: 'x.exe', mime: 'application/x-msdownload', size: 1, base64: 'aGk=' }))).toBe('ATT_TYPE_BLOCKED');
    expect(errorOf(registry.register({ name: '../x.txt', mime: 'text/plain', size: 2, base64: 'aGk=' }))).toBe('ATT_NAME_INVALID');
    expect(errorOf(registry.register({ name: 'x.txt', mime: 'text/plain', size: 2, base64: 'not base64!' }))).toBe('ATT_FILE_INVALID');
    expect(errorOf(registry.register({ name: 'x.txt', mime: 'text/plain', size: 99, base64: 'aGk=' }))).toBe('ATT_FILE_INVALID');
    const huge = Buffer.alloc(MAX_LOCAL_IMAGE_BYTES + 8, 1).toString('base64');
    expect(errorOf(registry.register({ name: 'big.png', mime: PNG_MIME, size: MAX_LOCAL_IMAGE_BYTES + 8, base64: huge }))).toBe('ATT_TOO_LARGE');
    expect(registry.size()).toBe(0);
  });
});

describe('QQ file / local image parsing and planning', () => {
  const meta = (kind: 'image' | 'file'): LocalAttachmentMeta => ({ id: 'lf-test-1', name: kind === 'image' ? 'dot.png' : 'notes.txt', mime: kind === 'image' ? PNG_MIME : 'text/plain', size: 10, kind });

  it('routes QQ file phrases and parses recipient/group/caption', () => {
    expect(detectIntent('给张三发 QQ 文件').intent.id).toBe('sendQQFile');
    expect(detectIntent('在 QQ 群 摸鱼群 发文件').intent.id).toBe('sendQQFile');
    expect(detectIntent('send ZhangSan a QQ file').intent.id).toBe('sendQQFile');
    expect(parseQQFileCommand('给张三发 QQ 文件')).toEqual({ target: '张三' });
    expect(parseQQFileCommand('给张三发 QQ 文件 并说：看看这个')).toEqual({ target: '张三', message: '看看这个' });
    expect(parseQQFileCommand('在 QQ 群 摸鱼群 发文件')).toEqual({ target: '摸鱼群', group: true });
    expect(parseQQFileCommand('发 QQ 文件')).toEqual({});
    expect(parseQQImageCommand('给张三发 QQ 图片')).toEqual({ target: '张三' });
  });

  it('resolves local attachment metadata into the send step and never keeps the template example URL', () => {
    const imageParams = resolveStepParams('sendQQImage', '给张三发 QQ 图片 并说：看', { target: '张三', imageUrl: 'https://example.com/image.png', dryRun: true }, { localAttachment: meta('image') });
    expect(imageParams).toEqual({ target: '张三', dryRun: true, localAttachment: meta('image'), message: '看' });
    expect('imageUrl' in imageParams).toBe(false);

    const fileParams = resolveStepParams('sendQQFile', '给张三发 QQ 文件', { target: '张三', dryRun: true }, { localAttachment: meta('file') });
    expect(fileParams).toEqual({ target: '张三', dryRun: true, localAttachment: meta('file') });

    // A URL command keeps the URL and does not attach local metadata.
    const urlParams = resolveStepParams('sendQQImage', '给张三发 QQ 图片：https://example.com/cat.png', { target: '张三', imageUrl: 'https://example.com/image.png', dryRun: true }, { localAttachment: meta('image') });
    expect(urlParams).toMatchObject({ target: '张三', imageUrl: 'https://example.com/cat.png', dryRun: true });
    expect('localAttachment' in urlParams).toBe(false);
  });

  it('ask for the attachment when a QQ file command has none (ClarifyCard)', async () => {
    const { store } = makeStore();
    await connect(store);
    store.setLocale('zh');
    const taskId = store.sendPrompt('给张三发 QQ 文件', 'agent-maya') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['请先用回形针附加要发送的文件，然后重新发送。']);
  });
});

describe('QQ local image through the store', () => {
  it('plans with metadata only, approves, sends base64:// image, then drops the bytes', async () => {
    const { store } = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const registered = store.registerLocalAttachment({ name: 'dot.png', mime: PNG_MIME, size: Buffer.from(PNG_BASE64, 'base64').length, base64: PNG_BASE64 });
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;
    const meta = registered.attachment;
    store.sendPrompt('给张三发 QQ 图片 并说：看这个', 'agent-maya', undefined, {
      localAttachment: meta,
      attachments: [{ id: 'att-1', name: 'dot.png', mime: PNG_MIME, size: meta.size }],
    });
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.intentId).toBe('sendQQImage');
    expect(task?.status).toBe('awaitingApproval');
    expect(task?.steps[1]?.input).toMatchObject({ target: '张三', message: '看这个', localAttachment: meta });
    expect(task?.steps[1]?.input).not.toHaveProperty('imageUrl');
    expect(task?.steps[1]?.input).not.toHaveProperty('imageBase64');
    expect(task?.questions).toBeUndefined();
    // Nothing in persisted state, approval snapshots or the audit may contain the bytes.
    expect(JSON.stringify(store.state)).not.toContain(PNG_BASE64);
    expect(JSON.stringify(store.state)).toContain(meta.id);
    expect(store.state.messages.find((message) => message.content.includes('给张三发 QQ 图片'))?.attachments[0]).toMatchObject({ name: 'dot.png', mime: PNG_MIME });

    approvePending(store, task!.id);
    await settle(store, task!.id);
    task = store.state.tasks.find((entry) => entry.id === task?.id);
    expect(task?.status).toBe('succeeded');
    const sendRequest = mock.requests.find((request) => request.path === '/send_private_msg');
    expect(sendRequest?.json).toMatchObject({
      user_id: 20001,
      message: [
        { type: 'text', data: { text: '看这个' } },
        { type: 'image', data: { file: `base64://${PNG_BASE64}` } },
      ],
    });
    const output = task?.steps[1]?.output as { data?: Record<string, unknown> } | undefined;
    expect(output?.data).toMatchObject({ target: '张三', image: true, image_source: 'local', image_mime: PNG_MIME });
    expect(JSON.stringify(output)).not.toContain(PNG_BASE64);
    expect(JSON.stringify(store.state.audit)).not.toContain(PNG_BASE64);
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
    // One-shot bytes are freed after the send attempt.
    expect(store.registerLocalAttachment({ name: 'probe.txt', mime: 'text/plain', size: 0, base64: 'aGk=' })).toBeTruthy();
  });

  it('keeps the local attachment through a ClarifyCard answer and asks only for the recipient', async () => {
    const { store } = makeStore();
    await connect(store);
    const registered = store.registerLocalAttachment({ name: 'dot.png', mime: PNG_MIME, size: Buffer.from(PNG_BASE64, 'base64').length, base64: PNG_BASE64 });
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;
    const meta = registered.attachment;
    store.setLocale('zh');
    const taskId = store.sendPrompt('发 QQ 图片', 'agent-maya', undefined, { localAttachment: meta }) ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要给谁发 QQ 消息？（QQ 昵称、备注或 QQ 号）']);
    expect(store.answerClarification(taskId, ['李四'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingApproval');
    expect(task?.steps[1]?.input).toMatchObject({ target: '李四', localAttachment: meta });
    expect(task?.steps[1]?.input).not.toHaveProperty('imageUrl');
  });
});

describe('QQ local file through the store', () => {
  it('uploads a base64 file to a friend, sends an optional caption, and records metadata-only evidence', async () => {
    const { store } = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const content = 'hello from a local file';
    const base64 = Buffer.from(content, 'utf8').toString('base64');
    const registered = store.registerLocalAttachment({ name: 'notes.txt', mime: 'text/plain', size: Buffer.byteLength(content), base64 });
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;
    const meta = registered.attachment;
    store.sendPrompt('给张三发 QQ 文件 并说：看看这个', 'agent-maya', undefined, { localAttachment: meta });
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.intentId).toBe('sendQQFile');
    expect(task?.status).toBe('awaitingApproval');
    expect(task?.steps[1]?.input).toMatchObject({ target: '张三', localAttachment: meta, message: '看看这个' });
    expect(JSON.stringify(store.state)).not.toContain(base64);
    expect(JSON.stringify(store.state)).toContain('notes.txt');

    approvePending(store, task!.id);
    await settle(store, task!.id);
    task = store.state.tasks.find((entry) => entry.id === task?.id);
    expect(task?.status).toBe('succeeded');
    const upload = mock.requests.find((request) => request.path === '/upload_private_file');
    expect(upload?.json).toMatchObject({ user_id: 20001, file: `base64://${base64}`, name: 'notes.txt' });
    const caption = mock.requests.find((request) => request.path === '/send_private_msg');
    expect(caption?.json).toMatchObject({ user_id: 20001, message: '看看这个' });
    const output = task?.steps[1]?.output as { data?: Record<string, unknown> } | undefined;
    expect(output?.data).toMatchObject({ target: '张三', file: true, file_name: 'notes.txt', message: '看看这个', message_id: 501 });
    expect(JSON.stringify(output)).not.toContain(base64);
    expect(JSON.stringify(store.state.audit)).not.toContain(base64);
  });

  it('fails the step honestly when the attachment bytes are gone (e.g. after a restart)', async () => {
    const { store } = makeStore();
    await connect(store);
    mock.requests.length = 0;
    const registered = store.registerLocalAttachment({ name: 'dot.png', mime: PNG_MIME, size: Buffer.from(PNG_BASE64, 'base64').length, base64: PNG_BASE64 });
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;
    const meta = registered.attachment;
    store.sendPrompt('给张三发 QQ 图片', 'agent-maya', undefined, { localAttachment: meta });
    store.tick(Date.now() + 1000);
    await flush();
    const task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.status).toBe('awaitingApproval');
    approvePending(store, task!.id);
    // Simulate a restart: the in-memory bytes are gone before execution.
    store.dropLocalAttachment(meta.id);
    await settle(store, task!.id);
    const after = store.state.tasks.find((entry) => entry.id === task?.id);
    expect(after?.status).toBe('failed');
    expect(after?.steps[1]?.errorCode).toBe('CONN_ATTACHMENT_UNAVAILABLE');
    expect(mock.requests.some((request) => request.path === '/send_private_msg')).toBe(false);
    expect(store.state.audit.some((event) => event.errorCode === 'CONN_ATTACHMENT_UNAVAILABLE')).toBe(true);
    expect(store.state.notifications.some((notification) => notification.titleKey === 'error.CONN_ATTACHMENT_UNAVAILABLE')).toBe(true);
  });
});

describe('OneBot adapter local media validation', () => {
  const context = () => ({
    tokenRef: 'vault:connector:qq:test',
    baseUrl: mock.url,
    transport: new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() }),
    readSecret: async () => MOCK_ONEBOT_TOKEN,
  });
  const run = (params: Record<string, unknown>) =>
    new OneBotConnector().execute({ service: 'qq', action: 'message.send', resource: 'QQ', params }, context());

  it('sends a base64 image segment directly and rejects malformed / ambiguous local media before any HTTP call', async () => {
    const ok = await run({ target: '张三', imageBase64: PNG_BASE64, imageMime: PNG_MIME, dryRun: true });
    expect(ok.ok).toBe(true);
    expect(ok.data).toMatchObject({ image: true, image_source: 'local' });
    expect(mock.violations).toEqual([]);
    const sent = mock.requests.find((request) => request.path === '/send_private_msg');
    expect(sent?.json).toMatchObject({ user_id: 20001, message: [{ type: 'image', data: { file: `base64://${PNG_BASE64}` } }] });

    mock.requests.length = 0;
    const cases: Record<string, unknown>[] = [
      { target: '张三', imageBase64: 'not base64!', imageMime: PNG_MIME },
      { target: '张三', imageBase64: PNG_BASE64, imageMime: 'text/plain' },
      { target: '张三', imageBase64: PNG_BASE64, imageMime: PNG_MIME, imageUrl: 'https://example.com/x.png' },
      { target: '张三', imageBase64: PNG_BASE64, imageMime: PNG_MIME, fileBase64: 'aGk=', fileMime: 'text/plain', fileName: 'a.txt' },
      { target: '张三', fileBase64: 'aGk=', fileMime: 'text/plain', fileName: '../evil.txt' },
      { target: '张三', fileBase64: 'not base64!', fileMime: 'text/plain', fileName: 'a.txt' },
    ];
    for (const params of cases) {
      const result = await run(params);
      expect(result.ok).toBe(false);
      expect(result.errorCode).toBe('CONN_BAD_RESPONSE');
    }
    expect(mock.requests.length).toBe(0);
  });

  it('uploads a group file and sends the caption to the same group', async () => {
    const file = Buffer.from('group file body').toString('base64');
    const result = await run({ target: '摸鱼群', group: true, fileBase64: file, fileMime: 'text/plain', fileName: 'g.txt', message: '群里看', dryRun: true });
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ group: true, file: true, file_name: 'g.txt', message: '群里看' });
    const upload = mock.requests.find((request) => request.path === '/upload_group_file');
    expect(upload?.json).toMatchObject({ group_id: 30001, file: `base64://${file}`, name: 'g.txt' });
    const caption = mock.requests.find((request) => request.path === '/send_group_msg');
    expect(caption?.json).toMatchObject({ group_id: 30001, message: '群里看' });
    // No base64 in the audit-safe summary.
    expect(JSON.stringify(result.summary)).not.toContain(file);
  });
});
