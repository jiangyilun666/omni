/**
 * Error vocabulary for model providers (§8.4).
 *
 * Two rules keep this honest and leak-free:
 *  - a provider failure is always a machine code from the platform vocabulary
 *    (`CONN_*`, `MODEL_*`, `NET_*`), so the UI can translate it with `error.<CODE>`
 *    instead of printing an English sentence from an adapter;
 *  - nothing that reaches a message, a detail string or a yielded chunk may
 *    contain the API key. A server can echo the `Authorization` header back at us
 *    (a hostile or misconfigured proxy does), so every snippet and every error
 *    text goes through `scrubSecret` before it is surfaced.
 *
 * `retryAfterMs` is carried on the error rather than on a chunk because
 * `ModelChunk` is a closed union owned by the shell and must not grow a
 * provider-specific field.
 */
import { TransportError } from '../net/transport';

export type ModelErrorCode =
  | 'CONN_TOKEN_EXPIRED'
  | 'CONN_FORBIDDEN'
  | 'MODEL_NOT_FOUND'
  | 'MODEL_BAD_RESPONSE'
  | 'NET_RATE_LIMIT'
  | 'NET_TIMEOUT'
  | 'NET_OFFLINE'
  | 'NET_EGRESS_DISABLED'
  | 'NET_ERROR'
  | 'SSRF_BLOCKED';

export interface ModelErrorOptions {
  /** HTTP status when the failure came from a response. */
  status?: number;
  /** Parsed `Retry-After`, so a caller can wait instead of hammering. */
  retryAfterMs?: number;
  /** Short, scrubbed, language-free diagnostic (`http-429`, `vault-unresolved`, …). */
  detail?: string;
}

export class ModelError extends Error {
  readonly code: ModelErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly detail?: string;

  constructor(code: ModelErrorCode, message: string, options: ModelErrorOptions = {}) {
    super(message);
    this.name = 'ModelError';
    this.code = code;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.detail = options.detail;
  }
}

export function isModelError(error: unknown): error is ModelError {
  return error instanceof ModelError;
}

/** HTTP status → platform code. 404 is `MODEL_NOT_FOUND`, not a generic 404. */
export function classifyModelStatus(status: number): ModelErrorCode {
  if (status === 401) return 'CONN_TOKEN_EXPIRED';
  if (status === 403) return 'CONN_FORBIDDEN';
  if (status === 404) return 'MODEL_NOT_FOUND';
  if (status === 429) return 'NET_RATE_LIMIT';
  if (status >= 500) return 'NET_ERROR';
  return 'MODEL_BAD_RESPONSE';
}

function classifyTransportCode(code: string): ModelErrorCode {
  switch (code) {
    case 'NET_TIMEOUT':
      return 'NET_TIMEOUT';
    case 'NET_OFFLINE':
      return 'NET_OFFLINE';
    case 'SSRF_BLOCKED':
      return 'SSRF_BLOCKED';
    default:
      // NET_TOO_LARGE and NET_ERROR both mean "the request did not survive";
      // the response body size is diagnostic, not a different user action.
      return 'NET_ERROR';
  }
}

/**
 * Remove anything that could be a credential. Deliberately belt-and-braces:
 * the resolved key, the `Bearer` shape and the well-known `sk-` prefix.
 */
export function scrubSecret(text: string, secret?: string | null): string {
  let out = text;
  if (secret && secret.length >= 4) out = out.split(secret).join('[redacted]');
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/-]{4,}=*/gi, 'Bearer [redacted]');
  out = out.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, '[redacted]');
  return out;
}

/** One-line, length-capped view of a response body. Never the whole thing. */
export function redactSnippet(body: string, secret?: string | null, max = 180): string {
  const flat = scrubSecret(body ?? '', secret).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * `Retry-After` is either delta-seconds (possibly fractional) or an HTTP-date.
 * Returns undefined when absent or unparseable rather than inventing a delay.
 *
 * Kept local to the model layer instead of importing the connector helper:
 * connectors depend on `ConnectorService`, and the model seam must not depend on
 * the connector domain (the SSRF class is the only shared policy either uses).
 */
export function parseRetryAfterMs(headers: Record<string, string> | undefined, now = Date.now()): number | undefined {
  if (!headers) return undefined;
  const raw = headers['retry-after'] ?? headers['Retry-After'];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/**
 * Normalise anything thrown by the transport or by our own decoding into a
 * `ModelError`. Already-classified errors pass through untouched (they are
 * scrubbed at construction time).
 */
export function toModelError(error: unknown, secret?: string | null): ModelError {
  if (error instanceof ModelError) return error;
  if (error instanceof TransportError) {
    return new ModelError(classifyTransportCode(error.code), `${error.code.toLowerCase()}: ${scrubSecret(error.message, secret)}`, {
      detail: error.detail ? scrubSecret(error.detail, secret) : undefined,
    });
  }
  const name = (error as { name?: string } | null)?.name;
  if (name === 'AbortError') {
    return new ModelError('NET_TIMEOUT', 'request aborted');
  }
  const message = error instanceof Error ? error.message : String(error);
  return new ModelError('NET_ERROR', scrubSecret(message || 'net-error', secret));
}
