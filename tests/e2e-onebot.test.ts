/**
 * Real OneBot 11 gateway end-to-end check (NapCat / LLOneBot / any compatible HTTP gateway).
 *
 * Skipped unless a real gateway is configured. Nothing here talks to the loopback double.
 *
 *   # read-only: login, friend list probe, group list probe
 *   ONEBOT_BASE_URL=http://127.0.0.1:3000 ONEBOT_TOKEN=... pnpm test:e2e:onebot
 *
 *   # optional: verify a known friend/group resolves
 *   ONEBOT_TEST_FRIEND_NAME=张三 ONEBOT_TEST_GROUP_NAME=摸鱼群 pnpm test:e2e:onebot
 *
 *   # explicit opt-in: send a real local image + a real local file to a friend QQ id
 *   ONEBOT_BASE_URL=http://127.0.0.1:3000 ONEBOT_TEST_FRIEND_ID=123456789 ONEBOT_E2E_SEND=1 pnpm test:e2e:onebot
 *
 * The send phase is intrusive by design, so it requires both an explicit friend id and
 * ONEBOT_E2E_SEND=1. The access token is never printed; assertions check error/summary
 * output does not contain it.
 */
import { describe, expect, it } from 'vitest';
import { OneBotConnector, verifyOneBot } from '../src/core/connectors/onebot';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';

const BASE = process.env.ONEBOT_BASE_URL ?? '';
const TOKEN = process.env.ONEBOT_TOKEN ?? '';
const FRIEND_ID = process.env.ONEBOT_TEST_FRIEND_ID ?? '';
const FRIEND_NAME = process.env.ONEBOT_TEST_FRIEND_NAME ?? '';
const GROUP_NAME = process.env.ONEBOT_TEST_GROUP_NAME ?? '';
const SEND = process.env.ONEBOT_E2E_SEND === '1';

// 1×1 transparent PNG for the real local-image send.
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const transport = () => new FetchTransport({ configuredBases: [BASE], ledger: new RequestLedger() });
const ctx = () => ({
  baseUrl: BASE,
  transport: transport(),
  ...(TOKEN ? { tokenRef: 'vault:e2e-onebot', readSecret: async () => TOKEN } : {}),
});
const noToken = (value: unknown): boolean => (TOKEN ? !JSON.stringify(value).includes(TOKEN) : true);

describe.skipIf(!BASE)('real OneBot 11 gateway — read-only', () => {
  it('verifies the gateway with get_login_info', async () => {
    const result = await verifyOneBot(transport(), BASE, TOKEN || undefined);
    console.log('[e2e:onebot] get_login_info →', result.ok ? result.nickname : `${result.errorCode}${result.detail ? ` (${result.detail})` : ''}`);
    expect(result.ok, result.ok ? '' : `${result.errorCode}:${result.detail ?? ''}`).toBe(true);
    if (result.ok) expect(noToken(result)).toBe(true);
  }, 30_000);

  it('resolves a known friend (or proves get_friend_list responded with CONN_NOT_FOUND)', async () => {
    const connector = new OneBotConnector();
    const target = FRIEND_NAME || '__omni_e2e_probe_should_not_exist__';
    const result = await connector.execute({ service: 'qq', action: 'friend.find', resource: 'e2e', params: { target } }, ctx());
    console.log('[e2e:onebot] friend.find →', result.ok ? JSON.stringify(result.data).slice(0, 200) : `${result.errorCode} ${JSON.stringify(result.summary ?? {})}`.slice(0, 200));
    if (FRIEND_NAME) {
      expect(result.ok, result.ok ? '' : `${result.errorCode}`).toBe(true);
      expect((result.data as { user_id?: string } | undefined)?.user_id).toBeTruthy();
    } else {
      // A real list call that completes with a name miss is CONN_NOT_FOUND; any gateway/network
      // error would be a different code and makes the test fail.
      expect(result.ok).toBe(false);
      expect(result.errorCode).toBe('CONN_NOT_FOUND');
    }
    expect(noToken(result)).toBe(true);
  }, 30_000);

  it('resolves a known group (or proves get_group_list responded with CONN_NOT_FOUND)', async () => {
    const connector = new OneBotConnector();
    const target = GROUP_NAME || '__omni_e2e_group_should_not_exist__';
    const result = await connector.execute({ service: 'qq', action: 'friend.find', resource: 'e2e', params: { target, group: true } }, ctx());
    console.log('[e2e:onebot] group.find →', result.ok ? JSON.stringify(result.data).slice(0, 200) : `${result.errorCode} ${JSON.stringify(result.summary ?? {})}`.slice(0, 200));
    if (GROUP_NAME) {
      expect(result.ok, result.ok ? '' : `${result.errorCode}`).toBe(true);
      expect((result.data as { group_id?: string } | undefined)?.group_id).toBeTruthy();
    } else {
      expect(result.ok).toBe(false);
      expect(result.errorCode).toBe('CONN_NOT_FOUND');
    }
    expect(noToken(result)).toBe(true);
  }, 30_000);
});

describe.skipIf(!(BASE && FRIEND_ID && SEND))('real OneBot 11 gateway — opt-in sends (ONEBOT_E2E_SEND=1)', () => {
  it('sends a real local image (base64 image segment) to the friend id', async () => {
    const result = await new OneBotConnector().execute(
      { service: 'qq', action: 'message.send', resource: 'e2e', params: { target: FRIEND_ID, imageBase64: PNG_BASE64, imageMime: 'image/png', message: 'Omni e2e local image' } },
      ctx(),
    );
    console.log('[e2e:onebot] local image →', result.ok ? JSON.stringify(result.summary ?? {}) : `${result.errorCode} ${JSON.stringify(result.summary ?? {})}`.slice(0, 240));
    expect(result.ok, result.ok ? '' : `${result.errorCode}`).toBe(true);
    expect(result.summary?.image).toBe(true);
    expect(noToken(result)).toBe(true);
  }, 60_000);

  it('uploads a real local file (upload_private_file, base64://) with a caption to the friend id', async () => {
    const name = `omni-e2e-${Date.now()}.txt`;
    const base64 = Buffer.from(`Omni OneBot real-gateway verification file (${new Date().toISOString()}).\n`, 'utf8').toString('base64');
    const result = await new OneBotConnector().execute(
      { service: 'qq', action: 'message.send', resource: 'e2e', params: { target: FRIEND_ID, fileBase64: base64, fileMime: 'text/plain', fileName: name, message: 'Omni e2e local file upload' } },
      ctx(),
    );
    console.log('[e2e:onebot] local file →', result.ok ? `${name} ${JSON.stringify(result.summary ?? {})}` : `${name} ${result.errorCode} ${JSON.stringify(result.summary ?? {})}`.slice(0, 240));
    expect(result.ok, result.ok ? '' : `${result.errorCode}`).toBe(true);
    expect(result.summary?.file).toBe(true);
    expect(noToken(result)).toBe(true);
  }, 90_000);
});
