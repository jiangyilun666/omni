/**
 * QQ via a local OneBot 11 gateway: real HTTP adapter + verification + connect flow +
 * the full chat → plan → approval → send path through the store.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { ConnectorRegistry } from '../src/core/connectors/types';
import { OneBotConnector, verifyOneBot } from '../src/core/connectors/onebot';
import { MemorySecretStore } from '../src/core/model/secrets';
import { FetchTransport, RequestLedger, TransportError, type HttpTransport } from '../src/core/net/transport';
import { startMockOneBot, MOCK_ONEBOT_TOKEN, type MockOneBot } from './helpers/mock-onebot';
import { parseQQCommand, resolveStepParams } from '../src/core/engine/intents';
import { makePlan } from '../src/core/engine/planner';
import { deterministicProvider } from '../src/core/engine/intents';
import { routeMessage } from '../src/core/chat/router';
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
  const store = new OmniStore({
    persist: false,
    connectors,
    transport,
    secretStore: secrets,
    readSecret: (ref) => secrets.get(ref),
  });
  return { store, secrets };
}

describe('QQ command parsing', () => {
  it('extracts recipient and message from common Chinese and English forms', () => {
    expect(parseQQCommand('给张三发 QQ 消息：今晚加班')).toEqual({ target: '张三', message: '今晚加班' });
    expect(parseQQCommand('给张三发QQ消息:记得带伞')).toEqual({ target: '张三', message: '记得带伞' });
    expect(parseQQCommand('用QQ给李四发消息：明天见')).toEqual({ target: '李四', message: '明天见' });
    expect(parseQQCommand('send ZhangSan a QQ message: running late')).toEqual({ target: 'ZhangSan', message: 'running late' });
    expect(parseQQCommand('随便说点什么')).toEqual({});
  });

  it('resolveStepParams only applies to the QQ intent and keeps template defaults otherwise', () => {
    const base = { target: '张三', message: '今晚加班' };
    expect(resolveStepParams('sendQQMessage', '给王五发 QQ 消息：收到', base)).toEqual({ target: '王五', message: '收到' });
    expect(resolveStepParams('sendQQMessage', '发个 QQ 消息', base)).toEqual(base);
    expect(resolveStepParams('reviewPr', '给王五发 QQ 消息：收到', base)).toBe(base);
  });

  it('the planner puts the parsed target and message into the dry run/plan', () => {
    const plan = makePlan('给张三发 QQ 消息：今晚加班', {
      agentId: 'agent-maya',
      provider: deterministicProvider,
      policy: {
        eStop: false,
        agent: { id: 'agent-maya', permissions: ['qq.friend.find', 'qq.message.send'] },
        rules: [],
        egressEnabled: { qq: true },
        connectedServices: ['qq'],
        allowedRoots: [],
        now: Date.now(),
      },
      now: Date.now(),
      idFactory: (prefix) => `${prefix}-test`,
    });
    expect(plan.intentId).toBe('sendQQMessage');
    expect(plan.steps[0]?.params).toMatchObject({ target: '张三', message: '今晚加班' });
    expect(plan.steps[0]?.service).toBe('qq');
    expect(plan.needsApproval).toBe(true);
  });
});

describe('verifyOneBot', () => {
  it('verifies a reachable gateway, and reports a wrong/missing token', async () => {
    const transport = new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() });
    const ok = await verifyOneBot(transport, mock.url, MOCK_ONEBOT_TOKEN);
    expect(ok).toMatchObject({ ok: true, nickname: '小助手' });
    const bad = await verifyOneBot(transport, mock.url, 'wrong-token');
    expect(bad).toMatchObject({ ok: false, errorCode: 'CONN_TOKEN_EXPIRED' });
    const noBase = await verifyOneBot(transport, 'not-a-url', '');
    expect(noBase.ok).toBe(false);
    const tokenLeaked = mock.requests.some((request) => request.path.includes(MOCK_ONEBOT_TOKEN) || request.body.includes(MOCK_ONEBOT_TOKEN));
    expect(tokenLeaked).toBe(false);
  });

  it('maps a network timeout to NET_TIMEOUT', async () => {
    const timingOut: HttpTransport = {
      request: async () => {
        throw new TransportError('NET_TIMEOUT', 'timed out');
      },
    };
    const result = await verifyOneBot(timingOut, 'http://127.0.0.1:9', '');
    expect(result).toMatchObject({ ok: false, errorCode: 'NET_TIMEOUT' });
  });
});

describe('OneBotConnector message.send', () => {
  const transport = () => new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() });
  const run = (params: Record<string, unknown>, token: string | null = MOCK_ONEBOT_TOKEN) =>
    new OneBotConnector().execute(
      { service: 'qq', action: 'message.send', resource: String(params.target ?? 'qq'), params },
      {
        tokenRef: 'vault:connector:qq:test',
        baseUrl: mock.url,
        transport: transport(),
        readSecret: async () => token,
      },
    );

  it('resolves a friend by nickname and sends the private message with the bearer token', async () => {
    const result = await run({ target: '张三', message: '今晚加班' });
    expect(result.ok).toBe(true);
    const sendRequest = mock.requests.find((request) => request.path === '/send_private_msg');
    expect(sendRequest?.headers.authorization).toBe(`Bearer ${MOCK_ONEBOT_TOKEN}`);
    expect(sendRequest?.json).toMatchObject({ user_id: 20001, message: '今晚加班' });
    expect(mock.requests.some((request) => request.path === '/get_friend_list')).toBe(true);
    expect(mock.violations).toEqual([]);
  });

  it('resolves by remark and supports a numeric user id without the friend list', async () => {
    const byRemark = await run({ target: '爱丽丝', message: 'hi' });
    expect(byRemark.ok).toBe(true);
    const byId = await run({ target: '20001', message: 'hi' });
    expect(byId.ok).toBe(true);
    const sends = mock.requests.filter((request) => request.path === '/send_private_msg');
    expect(sends.length).toBe(2);
  });

  it('reports an unknown friend without sending anything', async () => {
    const result = await run({ target: '不存在的人', message: 'hi' });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('CONN_NOT_FOUND');
    expect(mock.requests.some((request) => request.path === '/send_private_msg')).toBe(false);
  });

  it('requires target and message', async () => {
    expect((await run({ target: '', message: 'x' })).ok).toBe(false);
    expect((await run({ target: '张三', message: '' })).ok).toBe(false);
    expect(mock.requests.length).toBe(0);
  });

  it('maps a gateway failure (non-ok retcode or HTTP 500) to a connector error', async () => {
    mock.sendMode = 'failed';
    const refused = await run({ target: '张三', message: 'x' });
    expect(refused.ok).toBe(false);
    expect(refused.errorCode).toBe('CONN_BAD_RESPONSE');
    mock.sendMode = 'http-500';
    const broken = await run({ target: '张三', message: 'x' });
    expect(broken.ok).toBe(false);
    expect(broken.errorCode).toBe('NET_ERROR');
  });

  it('sends without an Authorization header when no token is configured', async () => {
    // The mock requires a token, so this proves the header is simply absent (server 401).
    const result = await run({ target: '张三', message: 'x' }, null);
    expect(result.ok).toBe(false);
    expect(mock.requests[0]?.headers.authorization).toBeUndefined();
  });
});

describe('QQ connect flow and real send through the store', () => {
  it('seals the optional token, stores baseUrl, and marks the credential real', async () => {
    const { store, secrets } = makeStore();
    const result = await store.connectWithToken({
      service: 'qq',
      name: 'QQ · 小助手',
      scope: ['qq:send'],
      token: MOCK_ONEBOT_TOKEN,
      baseUrl: mock.url,
    });
    expect(result).toMatchObject({ ok: true, account: '小助手' });
    const credential = store.state.credentials.find((entry) => entry.tokenRef.startsWith('vault:connector:qq:'));
    expect(credential).toBeTruthy();
    expect(credential?.demo).toBeUndefined();
    expect(credential?.baseUrl).toBe(mock.url);
    expect(credential?.credentialType).toBe('OneBot 11 HTTP gateway (QQ)');
    expect(credential?.service).toBe('qq');
    expect(await secrets.get(credential!.tokenRef)).toBe(MOCK_ONEBOT_TOKEN);
    expect(JSON.stringify(store.state)).not.toContain(MOCK_ONEBOT_TOKEN);
    expect(store.state.settings.egress.qq).toBe(true);
  });

  it('rejects a bad base URL and a wrong token without creating a credential', async () => {
    const { store } = makeStore();
    const before = store.state.credentials.length;
    const badBase = await store.connectWithToken({ service: 'qq', name: 'QQ', scope: ['qq:send'], token: '', baseUrl: 'ftp://example.com' });
    expect(badBase.ok).toBe(false);
    const badToken = await store.connectWithToken({ service: 'qq', name: 'QQ', scope: ['qq:send'], token: 'wrong', baseUrl: mock.url });
    expect(badToken).toMatchObject({ ok: false, errorCode: 'CONN_TOKEN_EXPIRED' });
    expect(store.state.credentials.length).toBe(before);
  });

  it('“给张三发 QQ 消息：今晚加班” plans, waits for approval, then sends via the gateway', async () => {
    const { store } = makeStore();
    const connected = await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
    expect(connected.ok).toBe(true);
    expect(routeMessage('给张三发 QQ 消息：今晚加班').kind).toBe('task');
    store.sendPrompt('给张三发 QQ 消息：今晚加班', 'agent-maya');
    store.tick(Date.now() + 1000);
    await flush();
    store.tick(Date.now() + 2000);
    await flush();
    let task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.intentId).toBe('sendQQMessage');
    expect(task?.status).toBe('awaitingApproval');
    // Only the connection verification call happened so far — nothing was sent.
    expect(mock.requests.some((request) => request.path === '/send_private_msg')).toBe(false);
    const approval = store.state.approvals.find((entry) => entry.taskId === task?.id && entry.status === 'pending');
    expect(approval, 'a high-risk external send must be approved first').toBeTruthy();
    store.approve(approval!.id);
    for (let index = 0; index < 20; index += 1) {
      await flush();
      store.tick(Date.now() + 5000 + index * 2000);
    }
    task = store.state.tasks.find((entry) => entry.id === task?.id);
    const sendRequest = mock.requests.find((request) => request.path === '/send_private_msg');
    expect(sendRequest?.json).toMatchObject({ user_id: 20001, message: '今晚加班' });
    expect(sendRequest?.headers.authorization).toBe(`Bearer ${MOCK_ONEBOT_TOKEN}`);
    const findOutput = task?.steps[0]?.output as { data?: Record<string, unknown> } | undefined;
    const sendOutput = task?.steps[1]?.output as { data?: Record<string, unknown> } | undefined;
    expect(findOutput?.data).toMatchObject({ target: '张三', user_id: '20001' });
    expect(sendOutput?.data).toMatchObject({ target: '张三', user_id: '20001', message: '今晚加班' });
    expect(sendOutput?.data).not.toHaveProperty('simulated');
  });
});

describe('QQ command never uses template defaults for missing pieces', () => {
  it('parses partial commands into whatever is present', () => {
    expect(parseQQCommand('给张三发 QQ 消息')).toEqual({ target: '张三' });
    expect(parseQQCommand('发 QQ 消息：今晚加班')).toEqual({ message: '今晚加班' });
    expect(parseQQCommand('给张三发 QQ 消息：')).toEqual({ target: '张三' });
  });

  it('asks for the missing message content, then plans with the supplied details only', async () => {
    const { store } = makeStore();
    store.setLocale('zh');
    await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
    mock.requests.length = 0;
    const taskId = store.sendPrompt('给张三发 QQ 消息', 'agent-maya') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    const waiting = store.state.tasks.find((entry) => entry.id === taskId);
    expect(waiting?.status).toBe('awaitingInput');
    expect(waiting?.steps).toEqual([]);
    expect(waiting?.questions?.map((question) => question.text)).toEqual(['要发送的消息内容是什么？']);
    expect(mock.requests.length).toBe(0);
    expect(store.state.approvals.some((approval) => approval.taskId === taskId)).toBe(false);

    const ok = store.answerClarification(taskId, ['今晚加班']);
    expect(ok).toBe(true);
    const planned = store.state.tasks.find((entry) => entry.id === taskId);
    expect(['awaitingApproval', 'awaitingConfirm', 'executing', 'succeeded']).toContain(planned?.status);
    expect(planned?.steps[1]?.input).toMatchObject({ target: '张三', message: '今晚加班' });
    const snapshot = store.state.snapshots.find((entry) => entry.taskId === taskId);
    expect(snapshot?.dryRunParams).toMatchObject({ target: '张三', message: '今晚加班' });
    // Nothing is sent until the approval is given.
    expect(mock.requests.some((request) => request.path === '/send_private_msg')).toBe(false);
    const approval = store.state.approvals.find((entry) => entry.taskId === taskId && entry.status === 'pending');
    expect(approval).toBeTruthy();
    store.approve(approval!.id);
    for (let index = 0; index < 20; index += 1) {
      await flush();
      store.tick(Date.now() + 5000 + index * 2000);
    }
    const sendRequest = mock.requests.find((request) => request.path === '/send_private_msg');
    expect(sendRequest?.json).toMatchObject({ user_id: 20001, message: '今晚加班' });
  });

  it('asks for the recipient when only the message was given', async () => {
    const { store } = makeStore();
    store.setLocale('zh');
    await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
    mock.requests.length = 0;
    const taskId = store.sendPrompt('发 QQ 消息：今晚加班', 'agent-maya') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    const waiting = store.state.tasks.find((entry) => entry.id === taskId);
    expect(waiting?.status).toBe('awaitingInput');
    expect(waiting?.questions?.map((question) => question.text)).toEqual(['要给谁发 QQ 消息？（QQ 昵称、备注或 QQ 号）']);
    expect(store.answerClarification(taskId, ['李四'])).toBe(true);
    const planned = store.state.tasks.find((entry) => entry.id === taskId);
    expect(planned?.steps[1]?.input).toMatchObject({ target: '李四', message: '今晚加班' });
  });
});

describe('QQ group messages through the same gateway', () => {
  const groupTransport = () => new FetchTransport({ configuredBases: [mock.url], ledger: new RequestLedger() });
  const run = (params: Record<string, unknown>) =>
    new OneBotConnector().execute(
      { service: 'qq', action: 'message.send', resource: String(params.target ?? 'qq'), params },
      { tokenRef: 'vault:connector:qq:test', baseUrl: mock.url, transport: groupTransport(), readSecret: async () => MOCK_ONEBOT_TOKEN },
    );

  it('parses group commands in Chinese and English forms, marking them as group', () => {
    expect(parseQQCommand('在 QQ 群 摸鱼群 发 QQ 消息：今晚聚餐')).toEqual({ target: '摸鱼群', message: '今晚聚餐', group: true });
    expect(parseQQCommand('在摸鱼群发消息：今晚聚餐')).toEqual({ target: '摸鱼', message: '今晚聚餐', group: true });
    expect(parseQQCommand('给 QQ 群 项目组 发消息：明天见')).toEqual({ target: '项目组', message: '明天见', group: true });
    expect(parseQQCommand('在 QQ 群 发消息：今晚聚餐')).toEqual({ message: '今晚聚餐', group: true });
    expect(parseQQCommand('send QQ group 项目组: hello')).toEqual({ target: '项目组', message: 'hello', group: true });
  });

  it('resolves a group by name and sends send_group_msg with the bearer token', async () => {
    const result = await run({ target: '摸鱼群', message: '今晚聚餐', group: true });
    expect(result.ok).toBe(true);
    const sendRequest = mock.requests.find((request) => request.path === '/send_group_msg');
    expect(sendRequest?.json).toMatchObject({ group_id: 30001, message: '今晚聚餐' });
    expect(sendRequest?.headers.authorization).toBe(`Bearer ${MOCK_ONEBOT_TOKEN}`);
    expect(mock.requests.some((request) => request.path === '/get_group_list')).toBe(true);
  });

  it('accepts a numeric group id directly and reports an unknown group without sending', async () => {
    const byId = await run({ target: '30002', message: 'hi', group: true });
    expect(byId.ok).toBe(true);
    const unknown = await run({ target: '不存在的群', message: 'hi', group: true });
    expect(unknown.ok).toBe(false);
    expect(unknown.errorCode).toBe('CONN_NOT_FOUND');
    const sends = mock.requests.filter((request) => request.path === '/send_group_msg');
    expect(sends.length).toBe(1);
  });

  it('friend.find resolves a group too when told it is a group', async () => {
    const result = await new OneBotConnector().execute(
      { service: 'qq', action: 'friend.find', resource: '摸鱼群', params: { target: '摸鱼群', group: true } },
      { tokenRef: 'vault:connector:qq:test', baseUrl: mock.url, transport: groupTransport(), readSecret: async () => MOCK_ONEBOT_TOKEN },
    );
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ target: '摸鱼群', group_id: '30001', group: true });
  });

  it('“在 QQ 群 摸鱼群 发 QQ 消息：今晚聚餐” plans, waits for approval and sends to the group', async () => {
    const { store } = makeStore();
    const connected = await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
    expect(connected.ok).toBe(true);
    mock.requests.length = 0;
    store.sendPrompt('在 QQ 群 摸鱼群 发 QQ 消息：今晚聚餐', 'agent-maya');
    store.tick(Date.now() + 1000);
    await flush();
    store.tick(Date.now() + 2000);
    await flush();
    let task = store.state.tasks[store.state.tasks.length - 1];
    expect(task?.intentId).toBe('sendQQMessage');
    expect(task?.status).toBe('awaitingApproval');
    expect(task?.steps[1]?.input).toMatchObject({ target: '摸鱼群', message: '今晚聚餐', group: true });
    expect(mock.requests.some((request) => request.path === '/send_group_msg')).toBe(false);
    const approval = store.state.approvals.find((entry) => entry.taskId === task?.id && entry.status === 'pending');
    expect(approval).toBeTruthy();
    store.approve(approval!.id);
    for (let index = 0; index < 20; index += 1) {
      await flush();
      store.tick(Date.now() + 5000 + index * 2000);
    }
    task = store.state.tasks.find((entry) => entry.id === task?.id);
    const sendRequest = mock.requests.find((request) => request.path === '/send_group_msg');
    expect(sendRequest?.json).toMatchObject({ group_id: 30001, message: '今晚聚餐' });
    const sendOutput = task?.steps[1]?.output as { data?: Record<string, unknown> } | undefined;
    expect(sendOutput?.data).toMatchObject({ target: '摸鱼群', group_id: '30001', group: true, message: '今晚聚餐' });
  });

  it('asks for the group name when the command names no group', async () => {
    const { store } = makeStore();
    store.setLocale('zh');
    await store.connectWithToken({ service: 'qq', name: 'QQ · 小助手', scope: ['qq:send'], token: MOCK_ONEBOT_TOKEN, baseUrl: mock.url });
    mock.requests.length = 0;
    const taskId = store.sendPrompt('在 QQ 群 发消息：今晚聚餐', 'agent-maya') ?? '';
    store.tick(Date.now() + 1000);
    await flush();
    const waiting = store.state.tasks.find((entry) => entry.id === taskId);
    expect(waiting?.status).toBe('awaitingInput');
    expect(waiting?.questions?.map((question) => question.text)).toEqual(['要发到哪个 QQ 群？（群名或群号）']);
    expect(store.answerClarification(taskId, ['项目组'])).toBe(true);
    const planned = store.state.tasks.find((entry) => entry.id === taskId);
    expect(planned?.steps[1]?.input).toMatchObject({ target: '项目组', message: '今晚聚餐', group: true });
  });
});
