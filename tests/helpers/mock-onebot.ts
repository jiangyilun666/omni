/**
 * Minimal OneBot 11 HTTP gateway double for tests.
 *
 * A real `node:http` server so the OneBot adapter is exercised through FetchTransport
 * (headers, JSON body, configured-base URL class). Records every request and checks the
 * bearer token never appears in a URL or body.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const MOCK_ONEBOT_TOKEN = 'onebot_test_token_do_not_leak_9876543210';

export interface OneBotRecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  json: Record<string, unknown> | null;
}

export interface MockOneBot {
  url: string;
  port: number;
  token: string;
  requests: OneBotRecordedRequest[];
  violations: string[];
  /** Switch the gateway into a state that fails send_private_msg. */
  sendMode: 'ok' | 'failed' | 'http-500';
  reset(): void;
  close(): Promise<void>;
}

export async function startMockOneBot(): Promise<MockOneBot> {
  const state: MockOneBot = {
    url: '',
    port: 0,
    token: MOCK_ONEBOT_TOKEN,
    requests: [],
    violations: [],
    sendMode: 'ok',
    reset() {
      state.requests.length = 0;
      state.violations.length = 0;
      state.sendMode = 'ok';
    },
    close: async () => undefined,
  };

  const readBody = (req: IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      let body = '';
      req.on('data', (chunk) => {
        body += String(chunk);
      });
      req.on('end', () => resolve(body));
    });

  const server: Server = createServer(async (req, res) => {
    const rawUrl = req.url ?? '/';
    const path = new URL(rawUrl, 'http://127.0.0.1').pathname;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers[key.toLowerCase()] = value;
    }
    const body = await readBody(req);
    let json: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(body) as unknown;
      json = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    state.requests.push({ method: req.method ?? 'GET', path, headers, body, json });
    if (rawUrl.includes(state.token) || body.includes(state.token)) state.violations.push(`token leaked in request ${rawUrl}`);

    const send = (status: number, payload: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    const auth = headers.authorization;
    if (auth !== `Bearer ${state.token}`) {
      send(401, { status: 'failed', retcode: 1403, message: 'token required' });
      return;
    }

    if (path === '/get_login_info') {
      send(200, { status: 'ok', retcode: 0, data: { user_id: 10001, nickname: '小助手' } });
      return;
    }
    if (path === '/get_friend_list') {
      send(200, {
        status: 'ok',
        retcode: 0,
        data: [
          { user_id: 20001, nickname: '张三', remark: '' },
          { user_id: 20002, nickname: 'Alice', remark: '爱丽丝' },
        ],
      });
      return;
    }
    if (path === '/get_group_list') {
      send(200, {
        status: 'ok',
        retcode: 0,
        data: [
          { group_id: 30001, group_name: '摸鱼群' },
          { group_id: 30002, group_name: '项目组' },
        ],
      });
      return;
    }
    if (path === '/send_group_msg') {
      if (state.sendMode === 'http-500') {
        send(500, { status: 'failed', retcode: 1500, message: 'internal error' });
        return;
      }
      if (state.sendMode === 'failed') {
        send(200, { status: 'failed', retcode: 1200, message: 'gateway refused' });
        return;
      }
      send(200, { status: 'ok', retcode: 0, data: { message_id: 502 } });
      return;
    }
    if (path === '/upload_private_file' || path === '/upload_group_file') {
      if (state.sendMode === 'http-500') {
        send(500, { status: 'failed', retcode: 1500, message: 'internal error' });
        return;
      }
      if (state.sendMode === 'failed') {
        send(200, { status: 'failed', retcode: 1200, message: 'gateway refused' });
        return;
      }
      const targetKey = path === '/upload_private_file' ? 'user_id' : 'group_id';
      const body = json ?? {};
      const file = typeof body.file === 'string' ? body.file : '';
      const name = typeof body.name === 'string' ? body.name : '';
      if (!file.startsWith('base64://') || body[targetKey] === undefined || !name) {
        send(200, { status: 'failed', retcode: 1400, message: 'bad upload request' });
        return;
      }
      send(200, { status: 'ok', retcode: 0, data: { file_id: path === '/upload_private_file' ? 'mock-file-private' : 'mock-file-group' } });
      return;
    }
    if (path === '/send_private_msg') {
      if (state.sendMode === 'http-500') {
        send(500, { status: 'failed', retcode: 1500, message: 'internal error' });
        return;
      }
      if (state.sendMode === 'failed') {
        send(200, { status: 'failed', retcode: 1200, message: 'gateway refused' });
        return;
      }
      send(200, { status: 'ok', retcode: 0, data: { message_id: 501 } });
      return;
    }
    send(404, { status: 'failed', retcode: 1404, message: 'unknown endpoint' });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  state.port = address.port;
  state.url = `http://127.0.0.1:${address.port}`;
  state.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return state;
}
