/**
 * Unit tests for the OAuth 2.0 + PKCE module.
 *
 * No browser and no network: the two token-endpoint calls run against an
 * injected transport, and the verifier/challenge pair is checked against the
 * RFC 7636 Appendix B vector. What is asserted here is the security-relevant
 * behaviour: S256 only, a CSPRNG verifier, a loopback redirect, a state that is
 * validated and single-use, and a client id that must exist before a consent URL
 * is ever built.
 */
import { describe, expect, it } from 'vitest';
import type { HttpRequest, HttpResponse, HttpTransport } from '../src/core/net/transport';
import { TransportError } from '../src/core/net/transport';
import {
  GITHUB_AUTHORIZE_URL,
  GITHUB_SCOPES,
  GITHUB_TOKEN_URL,
  OAuthError,
  beginAuthorization,
  buildAuthorizeUrl,
  buildCallbackHandler,
  codeChallengeForVerifier,
  createPkcePair,
  createState,
  ensureFreshTokens,
  exchangeCodeForToken,
  isPkceVerifier,
  isTokenExpired,
  parseCallbackQuery,
  refreshAccessToken,
  type TokenSet,
} from '../src/core/connectors/oauth-pkce';
import { USER_AGENT } from '../src/core/connectors/user-agent';

/** RFC 7636 Appendix B verifier and the S256 challenge it must produce. */
const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const RFC_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

class ScriptedTransport implements HttpTransport {
  readonly requests: HttpRequest[] = [];
  constructor(private readonly handler: (request: HttpRequest) => HttpResponse | Promise<HttpResponse>) {}
  async request(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    return this.handler(request);
  }
}

function tokenResponse(payload: unknown, status = 200): HttpResponse {
  const body = JSON.stringify(payload) ?? '';
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body,
    bytes: Buffer.byteLength(body),
    durationMs: 1,
  };
}

function formOf(request: HttpRequest): URLSearchParams {
  return new URLSearchParams(request.body ?? '');
}

async function expectOAuthError(promise: Promise<unknown>, code: string): Promise<OAuthError> {
  let caught: unknown = null;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(OAuthError);
  const oauthError = caught as OAuthError;
  expect(oauthError.code).toBe(code);
  return oauthError;
}

/** Captures a synchronous throw so its safe `code` can be asserted. */
function caughtError(run: () => unknown): OAuthError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(OAuthError);
    return error as OAuthError;
  }
  throw new Error('expected the call to throw');
}

const deterministicBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = (index * 7 + length) % 256;
  return bytes;
};

/* ---------------------------------------------------------------- verifier */

describe('PKCE (RFC 7636)', () => {
  it('matches the Appendix B S256 vector', async () => {
    expect(await codeChallengeForVerifier(RFC_VERIFIER)).toBe(RFC_CHALLENGE);
    expect(isPkceVerifier(RFC_VERIFIER)).toBe(true);
  });

  it('generates a 43-character base64url verifier from the CSPRNG, and never repeats it', async () => {
    const first = await createPkcePair();
    const second = await createPkcePair();
    expect(first.verifier).toMatch(/^[A-Za-z0-9\-._~]{43}$/);
    expect(first.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.method).toBe('S256');
    expect(second.verifier).not.toBe(first.verifier);
    expect(second.challenge).not.toBe(first.challenge);
    expect(await codeChallengeForVerifier(first.verifier)).toBe(first.challenge);
  });

  it('is deterministic when the random source is injected', async () => {
    const pair = await createPkcePair({ randomBytes: deterministicBytes });
    const expected = Buffer.from(deterministicBytes(32)).toString('base64url');
    expect(pair.verifier).toBe(expected);
    expect(pair.challenge).toBe(await codeChallengeForVerifier(expected));
  });

  it('refuses a malformed verifier instead of hashing it', async () => {
    await expectOAuthError(codeChallengeForVerifier('too-short'), 'OAUTH_CONFIG_INVALID');
    await expectOAuthError(createPkcePair({ verifier: 'has spaces and 43+ characters in total!!!!' }), 'OAUTH_CONFIG_INVALID');
    await expectOAuthError(createPkcePair({ entropyBytes: 8 }), 'OAUTH_CONFIG_INVALID');
  });

  it('creates a unique base64url state from 16 CSPRNG bytes', () => {
    const first = createState();
    const second = createState();
    expect(first).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first).not.toBe(second);
    expect(createState({ randomBytes: deterministicBytes })).toBe(Buffer.from(deterministicBytes(16)).toString('base64url'));
    expect(() => createState({ bytes: 4 })).toThrow(OAuthError);
  });
});

/* ------------------------------------------------------------ authorize URL */

describe('GitHub authorize URL', () => {
  const validChallenge = RFC_CHALLENGE;

  it('builds a loopback PKCE consent URL with the GitHub scopes by default', () => {
    const url = new URL(
      buildAuthorizeUrl({
        clientId: 'Iv1.0123456789abcdef',
        state: 'state-value',
        codeChallenge: validChallenge,
      }),
    );
    expect(url.origin + url.pathname).toBe(GITHUB_AUTHORIZE_URL);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('Iv1.0123456789abcdef');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:4719/oauth/github/callback');
    expect(url.searchParams.get('scope')).toBe('read:user repo');
    expect(url.searchParams.get('state')).toBe('state-value');
    expect(url.searchParams.get('code_challenge')).toBe(validChallenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('allow_signup')).toBeNull();
    expect(GITHUB_SCOPES).toEqual(['read:user', 'repo']);
  });

  it('refuses to build an auth URL without a client id', () => {
    expect(() => buildAuthorizeUrl({ clientId: '', state: 's', codeChallenge: validChallenge })).toThrow(OAuthError);
    try {
      buildAuthorizeUrl({ clientId: '   ', state: 's', codeChallenge: validChallenge });
    } catch (error) {
      expect((error as OAuthError).code).toBe('OAUTH_MISSING_CLIENT_ID');
    }
  });

  it('refuses a non-loopback redirect so the authorization code cannot leave the machine', () => {
    const error = caughtError(() =>
      buildAuthorizeUrl({
        clientId: 'Iv1.abc',
        state: 's',
        codeChallenge: validChallenge,
        redirectUri: 'https://evil.example/callback',
      }),
    );
    expect(error.code).toBe('OAUTH_REDIRECT_NOT_LOOPBACK');
  });

  it('refuses a non-http redirect and an empty state or bad challenge', () => {
    expect(
      caughtError(() =>
        buildAuthorizeUrl({ clientId: 'Iv1.abc', state: 's', codeChallenge: validChallenge, redirectUri: 'file:///tmp/cb' }),
      ).code,
    ).toBe('OAUTH_CONFIG_INVALID');
    expect(
      caughtError(() =>
        buildAuthorizeUrl({
          clientId: 'Iv1.abc',
          state: 's',
          codeChallenge: validChallenge,
          redirectUri: 'http://user:password@127.0.0.1:4719/cb',
        }),
      ).code,
    ).toBe('OAUTH_CONFIG_INVALID');
    expect(caughtError(() => buildAuthorizeUrl({ clientId: 'Iv1.abc', state: '', codeChallenge: validChallenge })).code).toBe(
      'OAUTH_CONFIG_INVALID',
    );
    expect(caughtError(() => buildAuthorizeUrl({ clientId: 'Iv1.abc', state: 's', codeChallenge: 'plain' })).code).toBe(
      'OAUTH_CONFIG_INVALID',
    );
    expect(
      caughtError(() =>
        buildAuthorizeUrl({ clientId: 'Iv1.abc', state: 's', codeChallenge: validChallenge, scopes: [] }),
      ).code,
    ).toBe('OAUTH_CONFIG_INVALID');
  });

  it('supports custom scopes, allow_signup and a login hint', () => {
    const url = new URL(
      buildAuthorizeUrl({
        clientId: 'Iv1.abc',
        state: 's',
        codeChallenge: validChallenge,
        scopes: ['repo', 'repo', ' read:user '],
        allowSignup: false,
        login: 'octocat',
      }),
    );
    expect(url.searchParams.get('scope')).toBe('repo read:user');
    expect(url.searchParams.get('allow_signup')).toBe('false');
    expect(url.searchParams.get('login')).toBe('octocat');
  });

  it('uses a GitHub Enterprise origin when one is configured', () => {
    const url = new URL(
      buildAuthorizeUrl({
        clientId: 'Iv1.abc',
        state: 's',
        codeChallenge: validChallenge,
        enterpriseBaseUrl: 'https://ghe.acme.internal/',
      }),
    );
    expect(url.origin).toBe('https://ghe.acme.internal');
    expect(url.pathname).toBe('/login/oauth/authorize');
  });

  it('beginAuthorization wires the generated PKCE pair, state and URL together', async () => {
    const auth = await beginAuthorization({
      clientId: 'Iv1.abc',
      redirectUri: 'http://127.0.0.1:5000/cb',
      randomBytes: deterministicBytes,
    });
    expect(auth.state).toBe(createState({ randomBytes: deterministicBytes }));
    expect(auth.challenge).toBe(await codeChallengeForVerifier(auth.verifier));
    expect(auth.codeChallengeMethod).toBe('S256');
    expect(auth.scopes).toEqual(['read:user', 'repo']);
    const url = new URL(auth.url);
    expect(url.searchParams.get('state')).toBe(auth.state);
    expect(url.searchParams.get('code_challenge')).toBe(auth.challenge);
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:5000/cb');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('beginAuthorization refuses a missing client id before touching the CSPRNG', async () => {
    let randomCalls = 0;
    await expectOAuthError(
      beginAuthorization({
        clientId: '',
        randomBytes: (length) => {
          randomCalls += 1;
          return deterministicBytes(length);
        },
      }),
      'OAUTH_MISSING_CLIENT_ID',
    );
    expect(randomCalls).toBe(0);
  });
});

/* --------------------------------------------------------------- callback */

describe('loopback callback handling', () => {
  it('parses a full callback URL, a query string and a bare query', () => {
    const expected = { code: 'abc', state: 'xyz', error: undefined, errorDescription: undefined };
    expect(parseCallbackQuery('http://127.0.0.1:4719/oauth/github/callback?code=abc&state=xyz')).toEqual(expected);
    expect(parseCallbackQuery('/callback?code=abc&state=xyz')).toEqual(expected);
    expect(parseCallbackQuery('code=abc&state=xyz')).toEqual(expected);
    expect(parseCallbackQuery('?error=access_denied&error_description=The+user+denied')).toEqual({
      code: undefined,
      state: undefined,
      error: 'access_denied',
      errorDescription: 'The user denied',
    });
  });

  it('accepts the matching state exactly once and returns the code', () => {
    const handle = buildCallbackHandler('expected-state');
    expect(handle({ code: 'the-code', state: 'expected-state' })).toEqual({ ok: true, code: 'the-code' });
    // Single-use: a replayed callback is a mismatch, not a second success.
    const replay = handle({ code: 'the-code', state: 'expected-state' });
    expect(replay).toMatchObject({ ok: false, code: 'OAUTH_STATE_MISMATCH' });
  });

  it('rejects a state mismatch and keeps accepting the true state', () => {
    const handle = buildCallbackHandler('expected-state');
    const attack = handle({ code: 'attacker-code', state: 'attacker-state' });
    expect(attack).toMatchObject({ ok: false, code: 'OAUTH_STATE_MISMATCH' });
    const genuine = handle({ code: 'the-code', state: 'expected-state' });
    expect(genuine.ok).toBe(true);
  });

  it('reports a denied authorization and a missing code', () => {
    const handle = buildCallbackHandler('expected-state');
    expect(handle({ error: 'access_denied', errorDescription: 'The user denied', state: 'expected-state' })).toMatchObject({
      ok: false,
      code: 'OAUTH_DENIED',
    });
    expect(handle({ state: 'expected-state' })).toMatchObject({ ok: false, code: 'OAUTH_CALLBACK_INVALID' });
  });

  it('refuses to construct a handler with no expected state', () => {
    expect(caughtError(() => buildCallbackHandler('')).code).toBe('OAUTH_CONFIG_INVALID');
    expect(() => buildCallbackHandler('   ')).toThrow(OAuthError);
  });
});

/* ---------------------------------------------------------- token exchange */

describe('token exchange', () => {
  it('POSTs a form-encoded token request and maps the response into a TokenSet', async () => {
    const transport = new ScriptedTransport(() =>
      tokenResponse({
        access_token: 'gho_access_token',
        token_type: 'bearer',
        scope: 'repo, read:user',
        refresh_token: 'ghr_refresh_token',
        expires_in: 28_800,
        refresh_token_expires_in: 15_897_600,
      }),
    );
    const now = 1_700_000_000_000;
    const tokens = await exchangeCodeForToken({
      clientId: 'Iv1.abc',
      clientSecret: 'client-secret',
      code: 'auth-code',
      codeVerifier: RFC_VERIFIER,
      redirectUri: 'http://127.0.0.1:4719/oauth/github/callback',
      transport,
      now: () => now,
    });

    expect(transport.requests).toHaveLength(1);
    const request = transport.requests[0] as HttpRequest;
    expect(request.method).toBe('POST');
    expect(request.url).toBe(GITHUB_TOKEN_URL);
    expect(request.headers?.accept).toBe('application/json');
    expect(request.headers?.['content-type']).toContain('application/x-www-form-urlencoded');
    expect(request.headers?.['user-agent']).toBe(USER_AGENT);
    // Secrets and codes travel in the body, never the query string.
    expect(request.url).not.toContain('client-secret');
    expect(request.url).not.toContain('auth-code');
    expect(request.url).not.toContain(RFC_VERIFIER);
    const form = formOf(request);
    expect(form.get('client_id')).toBe('Iv1.abc');
    expect(form.get('client_secret')).toBe('client-secret');
    expect(form.get('code')).toBe('auth-code');
    expect(form.get('code_verifier')).toBe(RFC_VERIFIER);
    expect(form.get('redirect_uri')).toBe('http://127.0.0.1:4719/oauth/github/callback');

    expect(tokens).toEqual({
      accessToken: 'gho_access_token',
      tokenType: 'bearer',
      scope: ['repo', 'read:user'],
      refreshToken: 'ghr_refresh_token',
      expiresAt: now + 28_800 * 1000,
      refreshTokenExpiresAt: now + 15_897_600 * 1000,
    });
  });

  it('omits client_secret when the caller does not use one (PKCE-only GitHub Apps)', async () => {
    const transport = new ScriptedTransport(() => tokenResponse({ access_token: 'gho_x', token_type: 'bearer', scope: 'repo' }));
    await exchangeCodeForToken({
      clientId: 'Iv1.abc',
      code: 'auth-code',
      codeVerifier: RFC_VERIFIER,
      transport,
    });
    expect(formOf(transport.requests[0] as HttpRequest).has('client_secret')).toBe(false);
  });

  it('accepts the historical form-encoded body when a proxy strips Accept: application/json', async () => {
    const body = 'access_token=gho_form&token_type=bearer&scope=repo+read%3Auser';
    const transport = new ScriptedTransport(() => ({ status: 200, headers: {}, body, bytes: body.length, durationMs: 1 }));
    const tokens = await exchangeCodeForToken({
      clientId: 'Iv1.abc',
      code: 'c',
      codeVerifier: RFC_VERIFIER,
      transport,
    });
    expect(tokens.accessToken).toBe('gho_form');
    expect(tokens.scope).toEqual(['repo', 'read:user']);
  });

  it('maps a provider-level OAuth error to OAUTH_DENIED without echoing the body', async () => {
    const transport = new ScriptedTransport(() =>
      tokenResponse({ error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' }),
    );
    const error = await expectOAuthError(
      exchangeCodeForToken({ clientId: 'Iv1.abc', code: 'bad', codeVerifier: RFC_VERIFIER, transport }),
      'OAUTH_DENIED',
    );
    expect(error.message).toContain('incorrect or expired');
    expect(error.detail?.error).toBe('bad_verification_code');
  });

  it('maps an HTTP failure without copying a token-looking response body into the error', async () => {
    const transport = new ScriptedTransport(() =>
      tokenResponse({ access_token: 'ghp_super_secret_token', message: 'Internal Server Error' }, 500),
    );
    const error = await expectOAuthError(
      exchangeCodeForToken({ clientId: 'Iv1.abc', code: 'c', codeVerifier: RFC_VERIFIER, transport }),
      'OAUTH_HTTP_ERROR',
    );
    expect(error.detail?.status).toBe(500);
    expect(error.message).not.toContain('ghp_super_secret_token');
    expect(JSON.stringify(error.detail ?? {})).not.toContain('ghp_super_secret_token');
  });

  it('rejects a malformed token response and a transport failure', async () => {
    const malformed = new ScriptedTransport(() => ({ status: 200, headers: {}, body: '<html>nope</html>', bytes: 15, durationMs: 1 }));
    await expectOAuthError(
      exchangeCodeForToken({ clientId: 'Iv1.abc', code: 'c', codeVerifier: RFC_VERIFIER, transport: malformed }),
      'OAUTH_BAD_RESPONSE',
    );

    const offline = new ScriptedTransport(() => {
      throw new TransportError('NET_TIMEOUT', 'The request timed out after 20000ms');
    });
    const error = await expectOAuthError(
      exchangeCodeForToken({ clientId: 'Iv1.abc', code: 'c', codeVerifier: RFC_VERIFIER, transport: offline }),
      'OAUTH_NETWORK',
    );
    expect(error.detail?.transportCode).toBe('NET_TIMEOUT');
  });

  it('validates client id, code and verifier before making a request', async () => {
    const transport = new ScriptedTransport(() => tokenResponse({ access_token: 'unused' }));
    await expectOAuthError(
      exchangeCodeForToken({ clientId: '', code: 'c', codeVerifier: RFC_VERIFIER, transport }),
      'OAUTH_MISSING_CLIENT_ID',
    );
    await expectOAuthError(
      exchangeCodeForToken({ clientId: 'Iv1.abc', code: '', codeVerifier: RFC_VERIFIER, transport }),
      'OAUTH_CONFIG_INVALID',
    );
    await expectOAuthError(
      exchangeCodeForToken({ clientId: 'Iv1.abc', code: 'c', codeVerifier: 'short', transport }),
      'OAUTH_CONFIG_INVALID',
    );
    await expectOAuthError(
      exchangeCodeForToken({
        clientId: 'Iv1.abc',
        code: 'c',
        codeVerifier: RFC_VERIFIER,
        redirectUri: 'https://evil.example/cb',
        transport,
      }),
      'OAUTH_REDIRECT_NOT_LOOPBACK',
    );
    expect(transport.requests).toHaveLength(0);
  });

  it('uses the Enterprise token endpoint when a base URL is configured', async () => {
    const transport = new ScriptedTransport(() => tokenResponse({ access_token: 'gho_e', token_type: 'bearer', scope: 'repo' }));
    await exchangeCodeForToken({
      clientId: 'Iv1.abc',
      code: 'c',
      codeVerifier: RFC_VERIFIER,
      transport,
      enterpriseBaseUrl: 'https://ghe.acme.internal',
    });
    expect((transport.requests[0] as HttpRequest).url).toBe('https://ghe.acme.internal/login/oauth/access_token');
  });
});

/* ----------------------------------------------------------------- refresh */

describe('expiring tokens', () => {
  it('refreshes with grant_type=refresh_token and accepts a rotated refresh token', async () => {
    const transport = new ScriptedTransport(() =>
      tokenResponse({
        access_token: 'gho_new',
        token_type: 'bearer',
        scope: 'repo',
        refresh_token: 'ghr_new',
        expires_in: 28_800,
      }),
    );
    const now = 1_700_000_000_000;
    const tokens = await refreshAccessToken({
      clientId: 'Iv1.abc',
      clientSecret: 'client-secret',
      refreshToken: 'ghr_old',
      transport,
      now: () => now,
    });
    const request = transport.requests[0] as HttpRequest;
    expect(request.url).toBe(GITHUB_TOKEN_URL);
    expect(request.url).not.toContain('ghr_old');
    const form = formOf(request);
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('ghr_old');
    expect(form.get('client_id')).toBe('Iv1.abc');
    expect(form.get('client_secret')).toBe('client-secret');
    expect(tokens).toMatchObject({ accessToken: 'gho_new', refreshToken: 'ghr_new', expiresAt: now + 28_800 * 1000 });
  });

  it('reports a refresh HTTP failure by status, not by response body', async () => {
    const transport = new ScriptedTransport(() => tokenResponse({ message: 'Bad credentials' }, 401));
    const error = await expectOAuthError(
      refreshAccessToken({ clientId: 'Iv1.abc', refreshToken: 'ghr_old', transport }),
      'OAUTH_HTTP_ERROR',
    );
    expect(error.detail?.status).toBe(401);
  });

  it('refuses a refresh without a refresh token before any request', async () => {
    const transport = new ScriptedTransport(() => tokenResponse({ access_token: 'unused' }));
    await expectOAuthError(
      refreshAccessToken({ clientId: 'Iv1.abc', refreshToken: '', transport }),
      'OAUTH_REFRESH_UNAVAILABLE',
    );
    expect(transport.requests).toHaveLength(0);
  });

  it('detects expiry with a safety skew and treats a token without expiresAt as non-expiring', () => {
    const now = 1_700_000_000_000;
    expect(isTokenExpired({}, now)).toBe(false);
    expect(isTokenExpired({ expiresAt: now + 120_000 }, now, 60_000)).toBe(false);
    expect(isTokenExpired({ expiresAt: now + 30_000 }, now, 60_000)).toBe(true);
    expect(isTokenExpired({ expiresAt: now - 1 }, now)).toBe(true);
  });

  it('refreshes only when needed and requires a refresh token once expired', async () => {
    const now = 1_700_000_000_000;
    const valid: TokenSet = { accessToken: 'gho_valid', tokenType: 'bearer', scope: [], expiresAt: now + 10 * 60_000 };
    let refreshCalls = 0;
    const unchanged = await ensureFreshTokens(
      valid,
      async () => {
        refreshCalls += 1;
        return { accessToken: 'should-not-be-used', tokenType: 'bearer', scope: [] };
      },
      { now: () => now },
    );
    expect(unchanged).toBe(valid);
    expect(refreshCalls).toBe(0);

    const expiring: TokenSet = { accessToken: 'gho_old', tokenType: 'bearer', scope: [], expiresAt: now + 20_000, refreshToken: 'ghr_old' };
    const refreshed = await ensureFreshTokens(
      expiring,
      async (refreshToken) => {
        expect(refreshToken).toBe('ghr_old');
        refreshCalls += 1;
        return { accessToken: 'gho_new', tokenType: 'bearer', scope: [], expiresAt: now + 8 * 3_600_000 };
      },
      { now: () => now },
    );
    expect(refreshCalls).toBe(1);
    expect(refreshed.accessToken).toBe('gho_new');

    const expiredWithoutRefresh: TokenSet = { accessToken: 'gho_old', tokenType: 'bearer', scope: [], expiresAt: now - 1 };
    await expectOAuthError(
      ensureFreshTokens(expiredWithoutRefresh, async () => ({ accessToken: 'x', tokenType: 'bearer', scope: [] }), { now: () => now }),
      'OAUTH_REFRESH_UNAVAILABLE',
    );
  });
});
