/**
 * Connector seam.
 *
 * A connector is a *dumb* protocol adapter: it knows how to turn one catalogued
 * action plus its parameters into an HTTP call and how to classify the answer. It
 * does not decide whether it may run — that is the policy kernel's job — and it
 * never touches credentials it was not handed.
 *
 * The shipped build resolves every service to `SimulatedConnector`; a real adapter
 * is registered for a service once the user has connected it and enabled egress.
 */
import type { ConnectorService } from '../types';
import type { HttpTransport } from '../net/transport';

export interface ConnectorRequest {
  service: ConnectorService;
  /** Catalogued action id, e.g. `pr.review`. */
  action: string;
  resource: string;
  params: Record<string, unknown>;
}

export type ConnectorErrorCode =
  | 'CONN_NOT_CONNECTED'
  | 'CONN_TOKEN_EXPIRED'
  | 'CONN_LIMIT_REACHED'
  | 'CONN_FORBIDDEN'
  | 'CONN_NOT_FOUND'
  | 'CONN_BAD_RESPONSE'
  | 'CONN_ATTACHMENT_UNAVAILABLE'
  | 'NET_OFFLINE'
  | 'NET_TIMEOUT'
  | 'NET_ERROR'
  | 'SSRF_BLOCKED';

export interface ConnectorResult {
  ok: boolean;
  status?: number;
  /** Structured payload the executor stores as the step output. */
  data?: unknown;
  errorCode?: ConnectorErrorCode;
  /** Retry-After, surfaced so the UI can say "try again in N seconds". */
  retryAfterMs?: number;
  /** Audit-safe summary: never contains tokens or full request bodies. */
  summary?: Record<string, unknown>;
}

export interface ConnectorContext {
  /** Vault reference; adapters resolve it through the injected resolver. */
  tokenRef?: string;
  /** Self-hosted base address (class-1 URL, may be intranet). */
  baseUrl?: string;
  transport: HttpTransport;
  /** Resolves a vault reference to a plaintext token for the duration of a call. */
  readSecret?: (ref: string) => Promise<string | null>;
  signal?: AbortSignal;
}

export interface ConnectorAdapter {
  service: ConnectorService;
  /** Actions this adapter can genuinely perform (subset of the catalogue). */
  supports(action: string): boolean;
  execute(request: ConnectorRequest, context: ConnectorContext): Promise<ConnectorResult>;
}

/** Maps an HTTP status to the §8.4 connector error vocabulary. */
export function classifyStatus(status: number): ConnectorErrorCode | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401) return 'CONN_TOKEN_EXPIRED';
  if (status === 403) return 'CONN_FORBIDDEN';
  if (status === 404) return 'CONN_NOT_FOUND';
  if (status === 429) return 'CONN_LIMIT_REACHED';
  if (status >= 500) return 'NET_ERROR';
  return 'CONN_BAD_RESPONSE';
}

export function parseRetryAfter(headers: Record<string, string>): number | undefined {
  const raw = headers['retry-after'];
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

/**
 * Deterministic stand-in used by the shipped offline build and by every test that
 * does not want to mock HTTP. It returns plausible, stable data so the rest of the
 * product (audit, ledger, approvals) behaves exactly as it would with a real call.
 */
export class SimulatedConnector implements ConnectorAdapter {
  constructor(readonly service: ConnectorService, private readonly fixtures: Record<string, (params: Record<string, unknown>) => unknown> = {}) {}

  supports(): boolean {
    return true;
  }

  async execute(request: ConnectorRequest): Promise<ConnectorResult> {
    const fixture = this.fixtures[request.action];
    const data = fixture ? fixture(request.params) : { simulated: true, action: request.action, resource: request.resource };
    return { ok: true, status: 200, data, summary: { simulated: true, action: request.action } };
  }
}

export interface ConnectorRegistryOptions {
  adapters?: readonly ConnectorAdapter[];
}

/**
 * Resolution order: an explicit real adapter, else the simulated one. The registry
 * never decides policy, so "connected + egress on" is still required upstream.
 */
export class ConnectorRegistry {
  private readonly adapters = new Map<string, ConnectorAdapter>();

  constructor(options: ConnectorRegistryOptions = {}) {
    for (const adapter of options.adapters ?? []) this.register(adapter);
  }

  register(adapter: ConnectorAdapter): void {
    this.adapters.set(adapter.service, adapter);
  }

  has(service: ConnectorService): boolean {
    return this.adapters.has(service);
  }

  resolve(service: ConnectorService): ConnectorAdapter {
    return this.adapters.get(service) ?? new SimulatedConnector(service);
  }

  list(): ConnectorService[] {
    return [...this.adapters.keys()] as ConnectorService[];
  }
}
