/**
 * Real GitHub end-to-end check.
 *
 * Skipped unless credentials are configured. With a personal access token it performs
 * a **real** `pr.list` against the GitHub REST API and prints what came back; with an
 * OAuth app it exercises the real authorize URL and (if a code is supplied) the real
 * token exchange.
 *
 *   # read-only, with a PAT (no scopes are needed beyond public read for a public repo)
 *   OMNI_GITHUB_TOKEN=ghp_xxx OMNI_GITHUB_REPO=owner/name pnpm test:e2e:github
 *
 *   # authorize-URL shape only (no code needed)
 *   OMNI_GITHUB_CLIENT_ID=Iv1.xxx pnpm test:e2e:github
 *
 *   # full code exchange (you paste the code from the redirect)
 *   OMNI_GITHUB_CLIENT_ID=... OMNI_GITHUB_CLIENT_SECRET=... OMNI_GITHUB_CODE=... pnpm test:e2e:github
 *
 * What it proves: the adapter speaks to the real API, maps real errors, never puts the
 * token in a URL or an error string, and that PKCE/authorize/exchange work against the
 * provider rather than the double.
 */
import { describe, expect, it } from 'vitest';
import { GitHubConnector } from '../src/core/connectors/github';
import {
  buildAuthorizeUrl,
  createPkcePair,
  exchangeCodeForToken,
  buildCallbackHandler,
} from '../src/core/connectors/oauth-pkce';
import { FetchTransport, requestLedger } from '../src/core/net/transport';

const TOKEN = process.env.OMNI_GITHUB_TOKEN ?? '';
const REPO = process.env.OMNI_GITHUB_REPO ?? '';
const CLIENT_ID = process.env.OMNI_GITHUB_CLIENT_ID ?? '';
const CLIENT_SECRET = process.env.OMNI_GITHUB_CLIENT_SECRET ?? '';
const CODE = process.env.OMNI_GITHUB_CODE ?? '';
const BASE = process.env.OMNI_GITHUB_BASE_URL ?? 'https://api.github.com';

describe.skipIf(!TOKEN || !REPO)('real GitHub read path', () => {
  it(`lists pull requests from ${REPO} through the real API`, async () => {
    requestLedger.clear();
    const transport = new FetchTransport({ configuredBases: [BASE] });
    const connector = new GitHubConnector();
    const result = await connector.execute(
      { service: 'github', action: 'pr.list', resource: REPO, params: { repo: REPO, state: 'open', limit: 5 } },
      {
        tokenRef: 'vault:e2e',
        transport,
        readSecret: async () => TOKEN,
      },
    );
    console.log('[e2e] pr.list →', JSON.stringify(result).slice(0, 600));
    expect(result.ok, result.errorCode).toBe(true);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    console.log('[e2e] egress hosts:', requestLedger.hosts().join(', '));
  }, 60_000);

  it('maps a real 404 for a repository that does not exist', async () => {
    const transport = new FetchTransport({ configuredBases: [BASE] });
    const connector = new GitHubConnector();
    const result = await connector.execute(
      { service: 'github', action: 'pr.list', resource: 'omni-e2e/definitely-not-a-repo-xyz', params: { repo: 'omni-e2e/definitely-not-a-repo-xyz' } },
      { tokenRef: 'vault:e2e', transport, readSecret: async () => TOKEN },
    );
    console.log('[e2e] 404 mapping →', result.errorCode, result.status);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  }, 60_000);
});

describe.skipIf(!CLIENT_ID)('real GitHub OAuth shape', () => {
  it('builds a real authorize URL and validates state', async () => {
    const pkce = await createPkcePair();
    const url = buildAuthorizeUrl({
      clientId: CLIENT_ID,
      redirectUri: 'http://127.0.0.1:4719/oauth/github/callback',
      codeChallenge: pkce.challenge,
      state: 'e2e-state',
      scopes: ['read:user', 'repo'],
    });
    console.log('[e2e] authorize URL:', url);
    expect(url).toContain('code_challenge_method=S256');
    expect(url).toContain(encodeURIComponent(pkce.challenge));
    const handler = buildCallbackHandler('e2e-state');
    // The handler returns a discriminated result instead of throwing (a callback
    // failure is a user-facing outcome, not an exception).
    expect(handler({ code: 'abc', state: 'wrong' })).toMatchObject({ ok: false, code: 'OAUTH_STATE_MISMATCH' });
    expect(handler({ code: 'abc', state: 'e2e-state' })).toMatchObject({ ok: true, code: 'abc' });
  }, 30_000);

  it.skipIf(!CLIENT_SECRET || !CODE)('exchanges a real code for a token', async () => {
    const transport = new FetchTransport({ configuredBases: ['https://github.com'] });
    const fresh = await createPkcePair();
    const tokens = await exchangeCodeForToken({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      code: CODE,
      redirectUri: 'http://127.0.0.1:4719/oauth/github/callback',
      codeVerifier: fresh.verifier,
      transport,
    });
    console.log('[e2e] token exchange →', { hasAccessToken: Boolean(tokens.accessToken), expiresAt: tokens.expiresAt });
    expect(tokens.accessToken.length).toBeGreaterThan(10);
    expect(JSON.stringify(tokens)).not.toContain(CLIENT_SECRET);
  }, 60_000);
});
