/**
 * Small HTTP helpers shared by the two providers.
 *
 * Everything here is a pure function over strings or a thin wrapper over the
 * injected `HttpTransport`; the model layer must never touch `fetch` directly
 * (§7.11 — one place owns every byte that leaves the machine).
 */
import type { HttpTransport, HttpResponse } from '../net/transport';
import { toModelError } from './errors';

/** Trim and drop trailing slashes so `base + path` never produces `//`. */
export function normalizeBaseUrl(raw: string): string {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

export function endpointUrl(baseUrl: string, path: string): string {
  return `${normalizeBaseUrl(baseUrl)}${path}`;
}

export function hostOfUrl(raw: string): string | null {
  try {
    return new URL(raw).host;
  } catch {
    return null;
  }
}

/**
 * True when a request to this URL never leaves the machine.
 *
 * This is what drives `ModelDescriptor.local`, and it is deliberately computed
 * from the actual base URL rather than trusted from the caller: pointing Ollama
 * at another machine is a legitimate setup, but then inference *does* cross the
 * network and the UI must stop calling it on-device.
 */
export function isLoopbackUrl(raw: string): boolean {
  let host: string;
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return false;
  }
  const bare = host.replace(/^\[|\]$/g, '');
  if (bare === 'localhost' || bare.endsWith('.localhost')) return true;
  if (bare === '::1' || bare === '::' || bare === '0.0.0.0') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare)) return true;
  if (/^::ffff:127\./.test(bare)) return true;
  return false;
}

export function isPlainHttp(raw: string): boolean {
  try {
    return new URL(raw).protocol === 'http:';
  } catch {
    return false;
  }
}

export interface SendOptions {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxBytes?: number;
  /** Only used to scrub the resulting error; never sent anywhere by this helper. */
  secret?: string | null;
}

/**
 * One request through the transport, with every failure normalised to
 * `ModelError`. A non-2xx response is returned, not thrown: classifying it needs
 * the response headers (`Retry-After`), which belong to the provider.
 */
export async function sendOnce(transport: HttpTransport, options: SendOptions): Promise<HttpResponse> {
  try {
    return await transport.request({
      method: options.method,
      url: options.url,
      headers: { accept: 'application/json', ...options.headers },
      ...(options.body === undefined ? {} : { body: options.body }),
      timeoutMs: options.timeoutMs,
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      // The base URL was typed by the user in Settings: class 1, so an intranet
      // or loopback endpoint is legitimate (§7.11 row 1).
      urlClass: 'configured-base',
    });
  } catch (error) {
    throw toModelError(error, options.secret);
  }
}
