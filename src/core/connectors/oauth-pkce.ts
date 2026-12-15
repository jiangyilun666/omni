/**
 * GitHub OAuth 2.0 + PKCE (RFC 7636) — the authorisation half of the connector.
 *
 * Design rules for this module:
 *  - pure where it can be pure: verifier/state/challenge/URL construction are
 *    functions, so they are unit-testable without a browser or a network;
 *  - the two network calls (code exchange, refresh) go through the injected
 *    `HttpTransport`, which is the only place allowed to touch the network;
 *  - no `fetch`, no `process.env`, no DOM: configuration always arrives as an
 *    argument;
 *  - a secret never reaches a URL, an error message or a log line. The token
 *    request sends the client secret and the code in a form-encoded body, and
 *    failures are reported with the provider's OAuth `error` field only — never
 *    with the raw response body.
 *
 * GitHub specifics that are easy to get wrong and are asserted by the tests:
 *  - S256 only (`code_challenge_method=plain` is refused, not downgraded);
 *  - the verifier is 43–128 unreserved ASCII characters, ours is 32 CSPRNG bytes
 *    rendered base64url (exactly 43 characters, the RFC 7636 Appendix B length);
 *  - the token endpoint needs `Accept: application/json`, otherwise it answers
 *    with a form-encoded body;
 *  - the callback `state` is validated with a constant-time comparison and is
 *    single-use (replay is rejected).
 */
import type { HttpTransport } from '../net/transport';
import { TransportError } from '../net/transport';
import { USER_AGENT } from './user-agent';

export const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
export const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';

/** The two scopes the connector needs: identify the user, then act on repos. */
export const GITHUB_SCOPES: readonly string[] = ['read:user', 'repo'];

/**
 * RFC 8252 §7.3: a desktop app receives the code on a loopback redirect. The
 * exact port is registered with the user's own OAuth app; 4719 is Omni's default.
 */
export const DEFAULT_REDIRECT_URI = 'http://127.0.0.1:4719/oauth/github/callback';

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
const S256_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_ERROR_TEXT = 200;

export type OAuthErrorCode =
  | 'OAUTH_MISSING_CLIENT_ID'
  | 'OAUTH_CONFIG_INVALID'
  | 'OAUTH_REDIRECT_NOT_LOOPBACK'
  | 'OAUTH_CRYPTO_UNAVAILABLE'
  | 'OAUTH_STATE_MISMATCH'
  | 'OAUTH_CALLBACK_INVALID'
  | 'OAUTH_DENIED'
  | 'OAUTH_HTTP_ERROR'
  | 'OAUTH_BAD_RESPONSE'
  | 'OAUTH_NETWORK'
  | 'OAUTH_REFRESH_UNAVAILABLE';

export class OAuthError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'OAuthError';
  }
}

export type RandomBytes = (length: number) => Uint8Array;

/** CSPRNG, injected in tests so a verifier/state can be made deterministic. */
function defaultRandomBytes(length: number): Uint8Array {
  const cryptoObject = globalThis.crypto;
  if (!cryptoObject || typeof cryptoObject.getRandomValues !== 'function') {
    throw new OAuthError('OAUTH_CRYPTO_UNAVAILABLE', 'This runtime provides no cryptographically secure random source');
  }
  if (!Number.isInteger(length) || length <= 0) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The CSPRNG byte length must be a positive integer');
  }
  const bytes = new Uint8Array(length);
  cryptoObject.getRandomValues(bytes);
  return bytes;
}

async function sha256(input: string): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new OAuthError('OAUTH_CRYPTO_UNAVAILABLE', 'This runtime provides no SHA-256 implementation');
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(input));
  return new Uint8Array(digest);
}

/** base64url without padding (RFC 4648 §5), as RFC 7636 requires. */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += BASE64URL_ALPHABET.charAt((buffer >> bits) & 0x3f);
    }
  }
  if (bits > 0) out += BASE64URL_ALPHABET.charAt((buffer << (6 - bits)) & 0x3f);
  return out;
}

export function isPkceVerifier(value: string): boolean {
  return typeof value === 'string' && PKCE_VERIFIER_PATTERN.test(value);
}

/** RFC 7636 §4.2: BASE64URL(SHA256(ASCII(verifier))). */
export async function codeChallengeForVerifier(verifier: string): Promise<string> {
  if (!isPkceVerifier(verifier)) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The PKCE code verifier must be 43–128 unreserved ASCII characters', {
      field: 'verifier',
    });
  }
  return base64UrlEncode(await sha256(verifier));
}

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: 'S256';
}

export interface PkceOptions {
  randomBytes?: RandomBytes;
  /** Entropy per verifier; 32 bytes render to the RFC's 43 characters. */
  entropyBytes?: number;
  /** Pre-generated verifier (tests); still validated against RFC 7636. */
  verifier?: string;
}

export async function createPkcePair(options: PkceOptions = {}): Promise<PkcePair> {
  const random = options.randomBytes ?? defaultRandomBytes;
  const entropyBytes = options.entropyBytes ?? 32;
  if (!Number.isInteger(entropyBytes) || entropyBytes < 32 || entropyBytes > 96) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'PKCE entropy must be between 32 and 96 bytes (43–128 base64url characters)', {
      field: 'entropyBytes',
    });
  }
  const verifier = options.verifier ?? base64UrlEncode(random(entropyBytes));
  if (!isPkceVerifier(verifier)) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The generated PKCE verifier is not a valid RFC 7636 verifier', {
      field: 'verifier',
    });
  }
  return { verifier, challenge: await codeChallengeForVerifier(verifier), method: 'S256' };
}

export interface StateOptions {
  randomBytes?: RandomBytes;
  /** 16 bytes → 22 base64url characters: enough to be unguessable. */
  bytes?: number;
}

export function createState(options: StateOptions = {}): string {
  const random = options.randomBytes ?? defaultRandomBytes;
  const bytes = options.bytes ?? 16;
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 64) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The state value needs 16–64 bytes of entropy', { field: 'bytes' });
  }
  return base64UrlEncode(random(bytes));
}

function requireClientId(clientId: unknown): string {
  const value = typeof clientId === 'string' ? clientId.trim() : '';
  if (!value) {
    throw new OAuthError('OAUTH_MISSING_CLIENT_ID', 'An OAuth client id is required to build an authorisation URL');
  }
  return value;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

/**
 * A redirect that is not loopback would hand the authorization code to a remote
 * host, so it is refused here rather than registered "by accident".
 */
function normaliseRedirectUri(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'A redirect URI is required', { field: 'redirectUri' });
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The redirect URI is not a valid absolute URL', { field: 'redirectUri' });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The redirect URI must use http or https', { field: 'redirectUri' });
  }
  if (url.username || url.password) {
    // A redirect URL with embedded credentials is almost always a paste error and
    // would leak them into the authorize request.
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The redirect URI must not embed credentials', { field: 'redirectUri' });
  }
  if (!isLoopbackHost(url.hostname)) {
    throw new OAuthError('OAUTH_REDIRECT_NOT_LOOPBACK', 'GitHub must redirect to a loopback address for a desktop app', {
      field: 'redirectUri',
      host: url.hostname,
    });
  }
  // Keep the caller's exact string: OAuth requires a byte-for-byte match with
  // what was registered, so canonicalising here could break the exchange.
  return value;
}

function normaliseScopes(scopes: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const scope of scopes ?? GITHUB_SCOPES) {
    if (typeof scope !== 'string') continue;
    const value = scope.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

interface OAuthEndpoints {
  authorize: string;
  token: string;
}

/** GitHub.com by default; a GitHub Enterprise Server origin when configured. */
function endpointsFor(enterpriseBaseUrl: string | undefined): OAuthEndpoints {
  const raw = typeof enterpriseBaseUrl === 'string' ? enterpriseBaseUrl.trim() : '';
  if (!raw) return { authorize: GITHUB_AUTHORIZE_URL, token: GITHUB_TOKEN_URL };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The Enterprise base URL is not a valid absolute URL', {
      field: 'enterpriseBaseUrl',
    });
  }
  if (url.username || url.password) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The Enterprise base URL must not embed credentials', {
      field: 'enterpriseBaseUrl',
    });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The Enterprise base URL must use http or https', {
      field: 'enterpriseBaseUrl',
    });
  }
  const origin = url.origin;
  return {
    authorize: `${origin}/login/oauth/authorize`,
    token: `${origin}/login/oauth/access_token`,
  };
}

export interface AuthorizeUrlConfig {
  clientId: string;
  state: string;
  codeChallenge: string;
  redirectUri?: string;
  scopes?: readonly string[];
  /** GitHub Enterprise Server origin, e.g. `https://ghe.acme.internal`. */
  enterpriseBaseUrl?: string;
  allowSignup?: boolean;
  /** Pre-fills the GitHub login form; a convenience, never an authentication. */
  login?: string;
}

/**
 * Builds the consent URL. Throws `OAUTH_MISSING_CLIENT_ID` before generating
 * anything else when there is no client id: the wizard must say "configure your
 * OAuth app first", not open a GitHub page that answers 404.
 */
export function buildAuthorizeUrl(config: AuthorizeUrlConfig): string {
  const clientId = requireClientId(config.clientId);

  const state = typeof config.state === 'string' ? config.state.trim() : '';
  if (!state) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'A one-time state value is required', { field: 'state' });
  }

  const codeChallenge = typeof config.codeChallenge === 'string' ? config.codeChallenge.trim() : '';
  if (!S256_CHALLENGE_PATTERN.test(codeChallenge)) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The PKCE challenge must be a 43-character base64url S256 digest', {
      field: 'codeChallenge',
    });
  }

  const redirectUri = normaliseRedirectUri(config.redirectUri ?? DEFAULT_REDIRECT_URI);
  const scopes = normaliseScopes(config.scopes);
  if (scopes.length === 0) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'At least one scope is required', { field: 'scopes' });
  }

  const { authorize } = endpointsFor(config.enterpriseBaseUrl);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes.join(' '),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  if (config.allowSignup !== undefined) params.set('allow_signup', config.allowSignup ? 'true' : 'false');
  const login = typeof config.login === 'string' ? config.login.trim() : '';
  if (login) params.set('login', login);

  return `${authorize}?${params.toString()}`;
}

export interface BeginAuthorizationConfig {
  clientId: string;
  redirectUri?: string;
  scopes?: readonly string[];
  enterpriseBaseUrl?: string;
  allowSignup?: boolean;
  login?: string;
  /** Supplied only when resuming a flow whose state/verifier were persisted. */
  state?: string;
  randomBytes?: RandomBytes;
  entropyBytes?: number;
}

export interface AuthorizationRequest {
  url: string;
  state: string;
  verifier: string;
  challenge: string;
  codeChallengeMethod: 'S256';
  redirectUri: string;
  scopes: string[];
}

/**
 * One call from "user clicked Connect" to "open this URL": generates the state
 * and the PKCE pair, then builds the consent URL. The caller persists
 * `{ state, verifier }` in memory only until the loopback callback arrives.
 */
export async function beginAuthorization(config: BeginAuthorizationConfig): Promise<AuthorizationRequest> {
  const clientId = requireClientId(config.clientId);
  const pair = await createPkcePair({ randomBytes: config.randomBytes, entropyBytes: config.entropyBytes });
  const state = typeof config.state === 'string' && config.state.trim() ? config.state.trim() : createState({ randomBytes: config.randomBytes });
  const redirectUri = normaliseRedirectUri(config.redirectUri ?? DEFAULT_REDIRECT_URI);
  const scopes = normaliseScopes(config.scopes);
  const url = buildAuthorizeUrl({ ...config, clientId, state, codeChallenge: pair.challenge });
  return {
    url,
    state,
    verifier: pair.verifier,
    challenge: pair.challenge,
    codeChallengeMethod: 'S256',
    redirectUri,
    scopes,
  };
}

export interface CallbackParams {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

export type CallbackResult =
  | { ok: true; code: string }
  | { ok: false; code: OAuthErrorCode; message: string };

/**
 * Extracts OAuth callback parameters from a loopback URL, a query string or a
 * bare query. Kept separate from the handler so the HTTP server that receives
 * the request stays a two-line adapter.
 */
export function parseCallbackQuery(input: string): CallbackParams {
  const raw = typeof input === 'string' ? input.trim() : '';
  let search = raw;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      search = new URL(raw).search;
    } catch {
      search = '';
    }
  } else if (raw.includes('?')) {
    search = raw.slice(raw.indexOf('?'));
  }
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const pick = (key: string): string | undefined => {
    const value = params.get(key);
    return value === null || value === '' ? undefined : value;
  };
  return {
    code: pick('code'),
    state: pick('state'),
    error: pick('error'),
    errorDescription: pick('error_description') ?? pick('errorDescription'),
  };
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

export interface CallbackHandlerOptions {
  /** Default true: a replayed callback carries a code that is already spent. */
  singleUse?: boolean;
}

/**
 * Returns the validator the localhost callback server calls. It rejects a
 * mismatched state (CSRF / injected code), a missing code, and — by default — a
 * second delivery of the same callback. It never throws for bad input: the
 * caller renders the reason.
 */
export function buildCallbackHandler(
  expectedState: string,
  options: CallbackHandlerOptions = {},
): (params: CallbackParams) => CallbackResult {
  const expected = typeof expectedState === 'string' ? expectedState.trim() : '';
  if (!expected) {
    // A handler without an expected state would accept any code an attacker can
    // get the browser to deliver. Refuse to construct it.
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'A one-time state value is required to validate the callback', {
      field: 'expectedState',
    });
  }
  const singleUse = options.singleUse !== false;
  let consumed = false;

  return (params: CallbackParams): CallbackResult => {
    if (singleUse && consumed) {
      return { ok: false, code: 'OAUTH_STATE_MISMATCH', message: 'This authorization callback was already used' };
    }
    if (params.error) {
      const description = typeof params.errorDescription === 'string' ? params.errorDescription.trim() : '';
      const suffix = description ? `: ${truncate(description)}` : '';
      return { ok: false, code: 'OAUTH_DENIED', message: `GitHub denied the authorization (${truncate(params.error)}${suffix})` };
    }
    if (typeof params.state !== 'string' || !timingSafeEqual(expected, params.state)) {
      return { ok: false, code: 'OAUTH_STATE_MISMATCH', message: 'The authorization state did not match the one Omni issued' };
    }
    const code = typeof params.code === 'string' ? params.code.trim() : '';
    if (!code) {
      return { ok: false, code: 'OAUTH_CALLBACK_INVALID', message: 'The callback did not include an authorization code' };
    }
    consumed = true;
    return { ok: true, code };
  };
}

export interface TokenSet {
  accessToken: string;
  tokenType: string;
  scope: string[];
  refreshToken?: string;
  /** Epoch milliseconds; absent when GitHub issued a non-expiring token. */
  expiresAt?: number;
  refreshTokenExpiresAt?: number;
}

export interface ExchangeCodeOptions {
  clientId: string;
  code: string;
  codeVerifier: string;
  transport: HttpTransport;
  /** GitHub OAuth apps may require it; GitHub Apps with PKCE may omit it. */
  clientSecret?: string;
  redirectUri?: string;
  enterpriseBaseUrl?: string;
  now?: () => number;
  timeoutMs?: number;
}

export interface RefreshTokenOptions {
  clientId: string;
  refreshToken: string;
  transport: HttpTransport;
  clientSecret?: string;
  enterpriseBaseUrl?: string;
  now?: () => number;
  timeoutMs?: number;
}

function truncate(value: string): string {
  if (value.length <= MAX_ERROR_TEXT) return value;
  return `${value.slice(0, MAX_ERROR_TEXT - 3)}...`;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function toPositiveSeconds(value: unknown): number | undefined {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/**
 * GitHub answers JSON when `Accept: application/json` is sent, but a proxy can
 * strip it and return the historical form-encoded body. Both are accepted; an
 * HTML error page is not.
 */
function parseTokenPayload(body: string): Record<string, unknown> | null {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) return null;
  if (text.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(text);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  const params = new URLSearchParams(text);
  if (!params.has('access_token') && !params.has('error')) return null;
  return Object.fromEntries(params);
}

async function postTokenEndpoint(options: {
  transport: HttpTransport;
  url: string;
  form: URLSearchParams;
  now: () => number;
  timeoutMs?: number;
}): Promise<TokenSet> {
  let status: number;
  let body: string;
  try {
    const response = await options.transport.request({
      method: 'POST',
      url: options.url,
      headers: {
        accept: 'application/json',
        // The transport defaults a body to JSON; GitHub's token endpoint wants
        // form encoding, and overriding the header here keeps the secret in the
        // body instead of the query string.
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': USER_AGENT,
      },
      body: options.form.toString(),
      timeoutMs: options.timeoutMs,
    });
    status = response.status;
    body = response.body;
  } catch (error) {
    if (error instanceof TransportError) {
      throw new OAuthError('OAUTH_NETWORK', `The OAuth token request failed (${error.code})`, {
        transportCode: error.code,
      });
    }
    throw new OAuthError('OAUTH_NETWORK', 'The OAuth token request failed');
  }

  const payload = parseTokenPayload(body);
  if (status < 200 || status >= 300) {
    // Only the provider's structured OAuth fields are surfaced; the raw body is
    // never copied into a message (it can contain tokens or client secrets).
    const error = asString(payload?.error);
    const description = asString(payload?.error_description);
    throw new OAuthError('OAUTH_HTTP_ERROR', `GitHub's token endpoint returned HTTP ${status}`, {
      status,
      ...(error ? { error } : {}),
      ...(description ? { errorDescription: truncate(description) } : {}),
    });
  }
  if (!payload) {
    throw new OAuthError('OAUTH_BAD_RESPONSE', "GitHub's token endpoint did not return a usable response", { status });
  }
  const providerError = asString(payload.error);
  if (providerError) {
    const description = asString(payload.error_description);
    throw new OAuthError(
      'OAUTH_DENIED',
      description ? truncate(description) : `GitHub rejected the OAuth request (${truncate(providerError)})`,
      { error: providerError },
    );
  }

  const accessToken = asString(payload.access_token);
  if (!accessToken) {
    throw new OAuthError('OAUTH_BAD_RESPONSE', "GitHub's token endpoint did not return an access token", { status });
  }

  const now = options.now();
  const expiresIn = toPositiveSeconds(payload.expires_in);
  const refreshExpiresIn = toPositiveSeconds(payload.refresh_token_expires_in);
  const refreshToken = asString(payload.refresh_token);
  const scope = asString(payload.scope);
  return {
    accessToken,
    tokenType: asString(payload.token_type) ?? 'bearer',
    scope: scope ? scope.split(/[\s,]+/).filter(Boolean) : [],
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresIn !== undefined ? { expiresAt: now + expiresIn * 1000 } : {}),
    ...(refreshExpiresIn !== undefined ? { refreshTokenExpiresAt: now + refreshExpiresIn * 1000 } : {}),
  };
}

/** RFC 6749 §4.1.3: swap the one-time code + verifier for tokens. */
export async function exchangeCodeForToken(options: ExchangeCodeOptions): Promise<TokenSet> {
  const clientId = requireClientId(options.clientId);
  const code = typeof options.code === 'string' ? options.code.trim() : '';
  if (!code) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'An authorization code is required', { field: 'code' });
  }
  if (!isPkceVerifier(options.codeVerifier)) {
    throw new OAuthError('OAUTH_CONFIG_INVALID', 'The PKCE code verifier is missing or malformed', {
      field: 'codeVerifier',
    });
  }
  const redirectUri = normaliseRedirectUri(options.redirectUri ?? DEFAULT_REDIRECT_URI);
  const { token } = endpointsFor(options.enterpriseBaseUrl);
  const form = new URLSearchParams({
    client_id: clientId,
    code,
    code_verifier: options.codeVerifier,
    redirect_uri: redirectUri,
  });
  const clientSecret = asString(options.clientSecret);
  if (clientSecret) form.set('client_secret', clientSecret);
  return postTokenEndpoint({
    transport: options.transport,
    url: token,
    form,
    now: options.now ?? Date.now,
    timeoutMs: options.timeoutMs,
  });
}

/**
 * RFC 6749 §6: refresh an expiring token. GitHub rotates the refresh token for
 * expiring user access tokens, so the returned `TokenSet` must replace the old
 * one wholesale rather than only patching `accessToken`.
 */
export async function refreshAccessToken(options: RefreshTokenOptions): Promise<TokenSet> {
  const clientId = requireClientId(options.clientId);
  const refreshToken = asString(options.refreshToken);
  if (!refreshToken) {
    throw new OAuthError('OAUTH_REFRESH_UNAVAILABLE', 'This credential has no refresh token to exchange');
  }
  const { token } = endpointsFor(options.enterpriseBaseUrl);
  const form = new URLSearchParams({
    client_id: clientId,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  const clientSecret = asString(options.clientSecret);
  if (clientSecret) form.set('client_secret', clientSecret);
  return postTokenEndpoint({
    transport: options.transport,
    url: token,
    form,
    now: options.now ?? Date.now,
    timeoutMs: options.timeoutMs,
  });
}

export interface FreshTokenOptions {
  now?: () => number;
  /** Refresh this many milliseconds before the recorded expiry. Default 60s. */
  skewMs?: number;
}

/** A token without `expiresAt` is non-expiring (GitHub's classic OAuth token). */
export function isTokenExpired(tokens: Pick<TokenSet, 'expiresAt'>, now: number = Date.now(), skewMs = 60_000): boolean {
  if (tokens.expiresAt === undefined) return false;
  return tokens.expiresAt - Math.max(0, skewMs) <= now;
}

/**
 * Returns the current token when it is still valid, otherwise refreshes. The
 * refresh function is injected so the caller decides how the new secret is
 * sealed back into the vault; this module never persists anything.
 */
export async function ensureFreshTokens(
  tokens: TokenSet,
  refresh: (refreshToken: string) => Promise<TokenSet>,
  options: FreshTokenOptions = {},
): Promise<TokenSet> {
  const now = (options.now ?? Date.now)();
  const skewMs = options.skewMs ?? 60_000;
  if (!isTokenExpired(tokens, now, skewMs)) return tokens;
  const refreshToken = tokens.refreshToken;
  if (!refreshToken) {
    throw new OAuthError('OAUTH_REFRESH_UNAVAILABLE', 'The access token expired and no refresh token was issued');
  }
  return refresh(refreshToken);
}
