/**
 * Outbound HTTP transport.
 *
 * One place owns every byte that leaves the machine, which is what makes three
 * promises checkable instead of aspirational:
 *  1. the two-class SSRF rule (§7.11) is enforced on the way out,
 *  2. responses are bounded (a 2 GB body cannot exhaust memory),
 *  3. every request is recorded, so a test can assert "zero network calls" for the
 *     default offline build — the README's claim becomes machine-checked.
 */
import { validateConfiguredBase, validateDynamicUrl } from '../policy/ssrf';

export interface HttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** Hard cap on the response body; defaults to 4 MB. */
  maxBytes?: number;
  /** Set when the URL came from user-configured connector settings (class 1). */
  urlClass?: 'configured-base' | 'dynamic';
  /** Caller cancellation (task cancelled, step timed out). Combined with the timeout. */
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  bytes: number;
  durationMs: number;
  /** Set when the body exceeded maxBytes and was truncated. */
  truncated?: boolean;
}

export interface HttpTransport {
  request(request: HttpRequest): Promise<HttpResponse>;
}

export type TransportErrorCode =
  | 'NET_OFFLINE'
  | 'NET_TIMEOUT'
  | 'NET_TOO_LARGE'
  | 'SSRF_BLOCKED'
  | 'NET_ERROR';

export class TransportError extends Error {
  constructor(
    readonly code: TransportErrorCode,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'TransportError';
  }
}

export interface RequestLogEntry {
  at: number;
  method: string;
  host: string;
  status?: number;
  durationMs: number;
  errorCode?: string;
}

/**
 * Process-wide request ledger. Empty in the offline build, which is exactly what
 * `tests/offline.test.ts` asserts.
 */
export class RequestLedger {
  private entries: RequestLogEntry[] = [];
  record(entry: RequestLogEntry): void {
    this.entries.push(entry);
    if (this.entries.length > 500) this.entries.shift();
  }
  all(): readonly RequestLogEntry[] {
    return this.entries;
  }
  clear(): void {
    this.entries = [];
  }
  get size(): number {
    return this.entries.length;
  }
  hosts(): string[] {
    return [...new Set(this.entries.map((entry) => entry.host))];
  }
}

export const requestLedger = new RequestLedger();

export interface FetchTransportOptions {
  configuredBases?: readonly string[];
  ledger?: RequestLedger;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  defaultTimeoutMs?: number;
  defaultMaxBytes?: number;
  /** DNS resolver injection so rebinding checks are testable. */
  resolve?: (hostname: string) => string[];
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '(invalid)';
  }
}

/**
 * `fetch`-based transport with the safety rails above. Used by connectors and model
 * providers; never by the UI directly.
 */
export class FetchTransport implements HttpTransport {
  private readonly ledger: RequestLedger;

  constructor(private readonly options: FetchTransportOptions = {}) {
    this.ledger = options.ledger ?? requestLedger;
  }

  async request(request: HttpRequest): Promise<HttpResponse> {
    const started = Date.now();
    const timeoutMs = request.timeoutMs ?? this.options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = request.maxBytes ?? this.options.defaultMaxBytes ?? DEFAULT_MAX_BYTES;

    const verdict =
      request.urlClass === 'configured-base'
        ? validateConfiguredBase(request.url)
        : validateDynamicUrl(request.url, {
            configuredBaseHosts: this.options.configuredBases,
            resolve: this.options.resolve,
            allowPlainHttpForConfigured: true,
          });
    if (!verdict.ok) {
      this.ledger.record({ at: started, method: request.method, host: hostOf(request.url), durationMs: 0, errorCode: 'SSRF_BLOCKED' });
      throw new TransportError('SSRF_BLOCKED', `Refused to reach ${hostOf(request.url)} (${verdict.code ?? 'SSRF'})`, verdict.code);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    // Caller cancellation and the timeout share one signal; either aborts the request.
    if (request.signal) {
      if (request.signal.aborted) controller.abort();
      else request.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch;
    if (!fetchImpl) {
      clearTimeout(timer);
      throw new TransportError('NET_OFFLINE', 'No fetch implementation available');
    }

    try {
      const response = await fetchImpl(request.url, {
        method: request.method,
        headers: { accept: 'application/json', ...(request.body ? { 'content-type': 'application/json' } : {}), ...request.headers },
        body: request.body,
        signal: controller.signal,
        redirect: 'error',
      });

      const reader = response.body?.getReader();
      let bytes = 0;
      let truncated = false;
      const chunks: Uint8Array[] = [];
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          bytes += value.byteLength;
          if (bytes > maxBytes) {
            truncated = true;
            await reader.cancel().catch(() => undefined);
            break;
          }
          chunks.push(value);
        }
      }
      const body = new TextDecoder().decode(
        chunks.length === 1 ? (chunks[0] as Uint8Array) : concat(chunks),
      );
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const durationMs = Date.now() - started;
      this.ledger.record({ at: started, method: request.method, host: hostOf(request.url), status: response.status, durationMs });
      if (truncated) throw new TransportError('NET_TOO_LARGE', `Response exceeded ${maxBytes} bytes`, String(maxBytes));
      return { status: response.status, headers, body, bytes, durationMs };
    } catch (error) {
      const durationMs = Date.now() - started;
      if (error instanceof TransportError) throw error;
      const aborted = (error as { name?: string }).name === 'AbortError';
      const code: TransportErrorCode = aborted ? 'NET_TIMEOUT' : 'NET_ERROR';
      this.ledger.record({ at: started, method: request.method, host: hostOf(request.url), durationMs, errorCode: code });
      throw new TransportError(code, aborted ? `Request timed out after ${timeoutMs}ms` : String((error as Error).message ?? error));
    } finally {
      clearTimeout(timer);
    }
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * The default transport for the shipped product: refuses every request. An offline
 * build cannot accidentally phone home, and `RequestLedger` stays empty.
 */
export class OfflineTransport implements HttpTransport {
  constructor(private readonly ledger: RequestLedger = requestLedger) {}

  async request(request: HttpRequest): Promise<HttpResponse> {
    this.ledger.record({ at: Date.now(), method: request.method, host: hostOf(request.url), durationMs: 0, errorCode: 'NET_OFFLINE' });
    throw new TransportError('NET_OFFLINE', 'This build makes no network requests', request.url);
  }
}
