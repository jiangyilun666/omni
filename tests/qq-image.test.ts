/**
 * QQ images via a local OneBot 11 gateway: parsing (private/group, caption), intent
 * routing, step params, adapter segments, ClarifyCard for missing URL/recipient, and the
 * full chat → plan → approval → send path (image URL only — no local files/base64).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { OneBotConnector } from '../src/core/connectors/onebot';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import { startMockOneBot, MOCK_ONEBOT_TOKEN, type MockOneBot } from './helpers/mock-onebot';
import { detectIntent, parseQQImageCommand, resolveStepParams } from '../src/core/engine/intents';
import '../src/features/chat/strings';
import '../src/app/shell-strings';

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

function makeStore(secrets = new MemorySecretStore(), transport = new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() })) {
  const connectors = new ConnectorRegistry({ adapters: [new OneBotConnector()] });
  const store = new OmniStore({ persist: false, connectors, transport, secretStore: secrets, readSecret: (ref) => secrets.get(ref) });
  return { store, secrets };
}

function adapter() {
  return new OneBotConnector().execute(
    { service: 'qq', action: 'message.send', resource: 'QQ', params: { target: '张三', imageUrl: 'https://example.com/cat.png' } },
    {
      tokenRef: 'vault:connector:qq:test',
      baseUrl: mock.url,
      transport: new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() }),
      readSecret: async () => MOCK_ONEBOT_TOKEN,
    },
  );
}

describe('QQ image command parsing and routing', () => {
  it('parses private and group images plus optional captions', () => {
    expect(parseQQImageCommand('给张三发 QQ 图片：https://example.com/cat.png')).toEqual({
      target: '张三',
      imageUrl: 'https://example.com/cat.png',
    });
    expect(parseQQImageCommand('给张三发 QQ 图片：https://example.com/cat.png 并说：看这个')).toEqual({
      target: '张三',
      imageUrl: 'https://example.com/cat.png',
      message: '看这个',
    });
    expect(parseQQImageCommand('在 QQ 群 摸鱼群 发图片：https://example.com/party.png')).toEqual({
      target: '摸鱼群',
      group: true,
      imageUrl: 'https://example.com/party.png',
    });
    expect(parseQQImageCommand('在摸鱼群发 QQ 图片：https://example.com/a.png')).toEqual({
      target: '摸鱼',
      group: true,
      imageUrl: 'https://example.com/a.png',
    });
    expect(parseQQImageCommand('send Alice a QQ image: https://example.com/a.png')).toEqual({
      target: 'Alice',
      imageUrl: 'https://example.com/a.png',
    });
  });

  it('keeps partial commands partial — no default recipient or URL', () => {
    expect(parseQQImageCommand('给张三发 QQ 图片')).toEqual({ target: '张三' });
    expect(parseQQImageCommand('发 QQ 图片：https://example.com/x.png')).toEqual({ imageUrl: 'https://example.com/x.png' });
    expect(parseQQImageCommand('随便说说')).toEqual({});
  });

  it('routes image phrases to sendQQImage and text phrases to sendQQMessage', () => {
    expect(detectIntent('给张三发 QQ 图片：https://example.com/cat.png').intent.id).toBe('sendQQImage');
    expect(detectIntent('在 QQ 群 摸鱼群 发图片：https://example.com/party.png').intent.id).toBe('sendQQImage');
    expect(detectIntent('给张三发 QQ 消息：今晚加班').intent.id).toBe('sendQQMessage');
    expect(detectIntent('在 QQ 群 摸鱼群 发 QQ 消息：今晚聚餐').intent.id).toBe('sendQQMessage');
  });

  it('resolveStepParams applies image parameters only to sendQQImage', () => {
    const base = { target: '张三', imageUrl: 'https://example.com/default.png' };
    expect(resolveStepParams('sendQQImage', '在 QQ 群 摸鱼群 发图片：https://example.com/party.png', base)).toEqual({
      target: '摸鱼群',
      imageUrl: 'https://example.com/party.png',
      group: true,
    });
    expect(resolveStepParams('sendQQMessage', '发个 QQ 消息', base)).toEqual(base);
  });
});

describe('OneBot image adapter', () => {
  it('sends a private image as a OneBot 11 message segment array', async () => {
    const result = await adapter();
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ target: '张三', user_id: '20001', image: true, image_host: 'example.com' });
    const sendRequest = mock.requests.find((request) => request.path === '/send_private_msg');
    expect(sendRequest?.json).toMatchObject({
      user_id: 20001,
      message: [{ type: 'image', data: { file: 'https://example.com/cat.png' } }],
    });
    expect(sendRequest?.body).not.toContain('模拟');
  });

  it('sends a group image and prepends the caption as a text segment', async () => {
    const result = await new OneBotConnector().execute(
      { service: 'qq', action: 'message.send', resource: 'QQ', params: { target: '摸鱼群', group: true, imageUrl: 'https://example.com/party.png', message: '看这个' } },
      {
        tokenRef: 'vault:connector:qq:test',
        baseUrl: mock.url,
        transport: new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() }),
        readSecret: async () => MOCK_ONEBOT_TOKEN,
      },
    );
    expect(result.ok).toBe(true);
    const sendRequest = mock.requests.find((request) => request.path === '/send_group_msg');
    expect(sendRequest?.json).toMatchObject({
      group_id: 30001,
      message: [
        { type: 'text', data: { text: '看这个' } },
        { type: 'image', data: { file: 'https://example.com/party.png' } },
      ],
    });
  });

  it('rejects non-http(s) image URLs without calling the gateway', async () => {
    const result = await new OneBotConnector().execute(
      { service: 'qq', action: 'message.send', resource: 'QQ', params: { target: '张三', imageUrl: 'ftp://example.com/x.png' } },
      {
        tokenRef: 'vault:connector:qq:test',
        baseUrl: mock.url,
        transport: new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() }),
        readSecret: async () => MOCK_ONEBOT_TOKEN,
      },
    );
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('CONN_BAD_RESPONSE');
    expect(mock.requests.some((request) => request.path.startsWith('/send_'))).toBe(false);
  });
});

describe('QQ image through the store', () => {
  it('“给张三发 QQ 图片：…” needs approval, then sends the image segment; dry run shows the URL', async () => {
    const { store } = makeStore();
    const connected = await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
    expect(connected.ok).toBe(true);
    mock.requests.length = 0;
    store.sendPrompt('给张三发 QQ 图片：https://example.com/cat.png', 'agent-maya');
    store.tick(Date.now() + 1000);
    await flush();
    store.tick(Date.now() + 2000);
    await flush();
    let task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.intentId).toBe('sendQQImage');
    expect(task?.status).toBe('awaitingApproval');
    expect(mock.requests.some((request) => request.path === '/send_private_msg')).toBe(false);
    const approval = store.state.approvals.find((entry) => entry.taskId === task?.id && entry.status === 'pending');
    expect(approval).toBeTruthy();
    const snapshot = store.state.snapshots.find((entry) => entry.id === approval?.snapshotId);
    expect(JSON.stringify(snapshot)).toContain('https://example.com/cat.png');
    store.approve(approval!.id);
    for (let index = 0; index < 20; index += 1) {
      await flush();
      store.tick(Date.now() + 5000 + index * 2000);
    }
    task = store.state.tasks.find((entry) => entry.id === task?.id);
    expect(task?.status).toBe('succeeded');
    const sendRequest = mock.requests.find((request) => request.path === '/send_private_msg');
    expect(sendRequest?.json).toMatchObject({ user_id: 20001, message: [{ type: 'image', data: { file: 'https://example.com/cat.png' } }] });
    const sendOutput = task?.steps[1]?.output as { data?: Record<string, unknown> } | undefined;
    expect(sendOutput?.data).toMatchObject({ target: '张三', image: true, image_host: 'example.com' });
    expect(sendOutput?.data).not.toHaveProperty('imageUrl');
    expect(store.state.audit.some((event) => event.action === 'connector.simulatedFallback' && event.taskId === task?.id)).toBe(false);
  });

  it('asks for the image URL when it is missing and uses exactly what the user supplies', async () => {
    const { store } = makeStore();
    await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
    store.setLocale('zh');
    const taskId = store.sendPrompt('给张三发 QQ 图片', 'agent-maya') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要发送的图片地址是什么？（https://…）']);
    expect(store.answerClarification(taskId, ['https://example.com/supplied.png'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[0]?.input).toMatchObject({ target: '张三' });
    expect(task?.steps[1]?.input).toMatchObject({ target: '张三', imageUrl: 'https://example.com/supplied.png' });
    expect(task?.status).toBe('awaitingApproval');
  });

  it('asks for the recipient when only the image URL was given', async () => {
    const { store } = makeStore();
    await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
    store.setLocale('zh');
    const taskId = store.sendPrompt('发 QQ 图片：https://example.com/x.png', 'agent-maya') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    let task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.status).toBe('awaitingInput');
    expect(task?.questions?.map((question) => question.text)).toEqual(['要给谁发 QQ 消息？（QQ 昵称、备注或 QQ 号）']);
    expect(store.answerClarification(taskId, ['李四'])).toBe(true);
    task = store.state.tasks.find((entry) => entry.id === taskId);
    expect(task?.steps[0]?.input).toMatchObject({ target: '李四' });
    expect(task?.steps[1]?.input).toMatchObject({ target: '李四', imageUrl: 'https://example.com/x.png' });
  });
});
