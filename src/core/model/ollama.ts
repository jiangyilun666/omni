/**
 * Ollama provider — native `/api/chat` over newline-delimited JSON.
 *
 * Why the native API instead of reusing the OpenAI-compatible provider against
 * Ollama's `/v1` shim, since that would be less code:
 *  - `/v1` is documented as a compatibility layer and older Ollama releases do
 *    not expose it at all; the native API is the stable, documented surface, and
 *    this adapter must work on whatever the user already has installed;
 *  - the native final frame carries `prompt_eval_count` / `eval_count`, so token
 *    usage (and therefore the cost ledger, at zero) is exact rather than guessed;
 *  - `/api/chat` returns a real 404 for an unknown model, which maps onto
 *    `MODEL_NOT_FOUND` for free.
 *
 * Everything else is shared with the OpenAI adapter: the same `ModelError`
 * vocabulary, the same `sendOnce` transport wrapper, the same abort rules, and
 * the same honesty rule for `local` — derived from the base URL, so a user who
 * points Ollama at another machine gets `local: false` and the UI stops claiming
 * inference never leaves the device.
 */
import type { HttpTransport, HttpResponse } from '../net/transport';
import type {
  ModelChunk,
  ModelDescriptor,
  ModelHealth,
  ModelProvider,
  ModelProviderConfig,
  ModelProviderFactory,
  ModelRequest,
} from './types';
import {
  ModelError,
  classifyModelStatus,
  parseRetryAfterMs,
  redactSnippet,
  scrubSecret,
  toModelError,
  type ModelErrorCode,
} from './errors';
import { NdjsonDecoder } from './ndjson';
import { endpointUrl, isLoopbackUrl, sendOnce } from './http';
import type { SecretLookup } from './secrets';

export interface OllamaDeps {
  transport: HttpTransport;
  /** Only needed when a reverse-proxied Ollama is behind an auth layer. */
  readSecret?: SecretLookup;
  streamTimeoutMs?: number;
  healthTimeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
}

const DEFAULT_STREAM_TIMEOUT_MS = 120_000;
const DEFAULT_HEALTH_TIMEOUT_MS = 5_000;

interface StreamDecodeContext {
  secret?: string | null;
}

interface OllamaFrame {
  text?: string;
  done?: boolean;
  doneReason?: string;
  usage?: { inputTokens: number; outputTokens: number };
  error?: string;
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

function toCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.round(parsed);
  }
  return null;
}

function mapDoneReason(reason: string | undefined): 'stop' | 'length' | 'error' {
  if (!reason) return 'stop';
  if (reason === 'length') return 'length';
  if (reason === 'stop') return 'stop';
  // `load`, `unload` and future reasons are not a completed answer.
  return 'error';
}

/** One NDJSON line → what it contributes. Unknown shapes contribute nothing. */
function readFrame(line: string, secret?: string | null): OllamaFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const out: OllamaFrame = {};
  if (record.error !== undefined && record.error !== null) {
    out.error = typeof record.error === 'string' ? scrubSecret(record.error, secret) : 'error';
  }
  const message = record.message;
  if (message && typeof message === 'object' && !Array.isArray(message)) {
    const content = (message as Record<string, unknown>).content;
    if (typeof content === 'string' && content.length > 0) out.text = content;
  }
  if (typeof record.done === 'boolean') out.done = record.done;
  if (typeof record.done_reason === 'string' && record.done_reason.length > 0) out.doneReason = record.done_reason;
  const input = toCount(record.prompt_eval_count);
  const output = toCount(record.eval_count);
  if (input !== null || output !== null) out.usage = { inputTokens: input ?? 0, outputTokens: output ?? 0 };
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Pure NDJSON → ModelChunk decoder. Exported for the split-frame test, which
 * feeds it one character at a time against the exact code the provider runs.
 */
export function* decodeOllamaStream(chunks: Iterable<string>, context: StreamDecodeContext = {}): Generator<ModelChunk> {
  const decoder = new NdjsonDecoder();
  let finishReason: 'stop' | 'length' | 'error' | null = null;

  const handle = (line: string): ModelChunk[] => {
    const frame = readFrame(line, context.secret);
    if (!frame) return [];
    if (frame.error) throw new ModelError('NET_ERROR', 'stream-error', { detail: frame.error });
    const produced: ModelChunk[] = [];
    if (frame.text) produced.push({ type: 'text', text: frame.text });
    if (frame.usage) {
      produced.push({ type: 'usage', inputTokens: frame.usage.inputTokens, outputTokens: frame.usage.outputTokens });
    }
    if (frame.done) finishReason = mapDoneReason(frame.doneReason);
    return produced;
  };

  for (const chunk of chunks) {
    for (const line of decoder.push(chunk)) {
      for (const piece of handle(line)) yield piece;
    }
  }
  for (const line of decoder.flush()) {
    for (const piece of handle(line)) yield piece;
  }

  yield { type: 'done', finishReason: finishReason ?? 'error' };
}

/** The wire body for `/api/chat`. */
export function buildOllamaBody(config: ModelProviderConfig, request: ModelRequest): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  if (typeof request.temperature === 'number') options.temperature = request.temperature;
  if (typeof request.maxTokens === 'number') options.num_predict = request.maxTokens;
  const body: Record<string, unknown> = {
    model: config.model,
    messages: request.messages.map((turn) => ({ role: turn.role, content: turn.content })),
    stream: true,
  };
  if (Object.keys(options).length > 0) body.options = options;
  return body;
}

/** `llama3` and `llama3:latest` are the same model to Ollama. */
function sameModelName(candidate: string, wanted: string): boolean {
  const strip = (value: string) => value.replace(/:latest$/, '').trim();
  return strip(candidate) === strip(wanted);
}

export function readOllamaModelNames(body: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const list = (parsed as Record<string, unknown>).models;
  if (!Array.isArray(list)) return null;
  const names: string[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const name = typeof item.name === 'string' ? item.name : typeof item.model === 'string' ? item.model : null;
    if (name) names.push(name);
  }
  return names;
}

export class OllamaProvider implements ModelProvider {
  readonly descriptor: ModelDescriptor;
  private readonly transport: HttpTransport;
  private readonly readSecret: SecretLookup | undefined;
  private readonly streamTimeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly maxBytes: number | undefined;
  private readonly now: () => number;

  constructor(
    private readonly config: ModelProviderConfig,
    deps: OllamaDeps,
  ) {
    this.transport = deps.transport;
    this.readSecret = deps.readSecret;
    this.streamTimeoutMs = deps.streamTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS;
    this.healthTimeoutMs = deps.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    this.maxBytes = deps.maxBytes;
    this.now = deps.now ?? (() => Date.now());
    this.descriptor = {
      ...config.descriptor,
      kind: 'ollama',
      local: isLoopbackUrl(config.baseUrl),
      // Local inference costs no tokens by definition; the ledger stays correct.
      costPerMTokIn: 0,
      costPerMTokOut: 0,
    };
  }

  private async resolveSecret(): Promise<string | null> {
    const ref = this.config.apiKeyRef;
    if (!ref) return null;
    const lookup = this.readSecret;
    if (!lookup) throw new ModelError('CONN_TOKEN_EXPIRED', 'vault-unresolved', { detail: `${ref} (no resolver)` });
    const value = await lookup(ref);
    if (!value) throw new ModelError('CONN_TOKEN_EXPIRED', 'vault-unresolved', { detail: ref });
    return value;
  }

  private statusError(status: number, headers: Record<string, string>, body: string, secret: string | null): ModelError {
    const code: ModelErrorCode = classifyModelStatus(status);
    const retryAfterMs = parseRetryAfterMs(headers, this.now());
    return new ModelError(code, `http-${status}`, {
      status,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      detail: redactSnippet(body, secret),
    });
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelChunk> {
    if (request.signal?.aborted) {
      yield { type: 'done', finishReason: 'aborted' };
      return;
    }

    let secret: string | null = null;
    try {
      secret = await this.resolveSecret();
    } catch (error) {
      throw toModelError(error, null);
    }

    let response: HttpResponse;
    try {
      response = await sendOnce(this.transport, {
        method: 'POST',
        url: endpointUrl(this.config.baseUrl, '/api/chat'),
        headers: {
          'content-type': 'application/json',
          // NDJSON, not SSE. Ollama ignores the accept header but a proxy may not.
          accept: 'application/x-ndjson',
          ...(secret ? { authorization: `Bearer ${secret}` } : {}),
        },
        body: JSON.stringify(buildOllamaBody(this.config, request)),
        timeoutMs: this.streamTimeoutMs,
        ...(this.maxBytes === undefined ? {} : { maxBytes: this.maxBytes }),
        secret,
      });
    } catch (error) {
      if (request.signal?.aborted) {
        yield { type: 'done', finishReason: 'aborted' };
        return;
      }
      throw toModelError(error, secret);
    }

    if (request.signal?.aborted) {
      yield { type: 'done', finishReason: 'aborted' };
      return;
    }

    if (!isSuccess(response.status)) {
      throw this.statusError(response.status, response.headers, response.body, secret);
    }

    let terminated = false;
    for (const chunk of decodeOllamaStream([response.body], { secret })) {
      if (request.signal?.aborted) {
        yield { type: 'done', finishReason: 'aborted' };
        return;
      }
      yield chunk;
      if (chunk.type === 'done') {
        terminated = true;
        break;
      }
    }
    if (!terminated) yield { type: 'done', finishReason: 'error' };
  }

  async healthCheck(): Promise<ModelHealth> {
    const started = this.now();
    try {
      const secret = await this.resolveSecret();
      const response = await sendOnce(this.transport, {
        method: 'GET',
        url: endpointUrl(this.config.baseUrl, '/api/tags'),
        headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
        timeoutMs: this.healthTimeoutMs,
        maxBytes: 512 * 1024,
        secret,
      });
      const latencyMs = Math.max(0, this.now() - started);
      if (!isSuccess(response.status)) {
        const error = this.statusError(response.status, response.headers, response.body, secret);
        return { ok: false, latencyMs, errorCode: error.code, ...(error.detail ? { detail: error.detail } : {}) };
      }
      const names = readOllamaModelNames(response.body);
      if (names && names.length > 0 && this.config.model && !names.some((name) => sameModelName(name, this.config.model))) {
        return { ok: false, latencyMs, errorCode: 'MODEL_NOT_FOUND', detail: `model-not-pulled ${this.config.model}` };
      }
      return names ? { ok: true, latencyMs } : { ok: true, latencyMs, detail: 'models-unlisted' };
    } catch (error) {
      const modelError = toModelError(error, null);
      const detail = modelError.detail ?? scrubSecret(modelError.message, null);
      return {
        ok: false,
        latencyMs: Math.max(0, this.now() - started),
        errorCode: modelError.code,
        ...(detail ? { detail } : {}),
      };
    }
  }
}

export function createOllamaProvider(config: ModelProviderConfig, deps: OllamaDeps): OllamaProvider {
  return new OllamaProvider(config, deps);
}

export function ollamaFactory(deps: Omit<OllamaDeps, 'transport'>): ModelProviderFactory {
  return {
    kind: 'ollama',
    create: (config, transport) => new OllamaProvider(config, { ...deps, transport }),
  };
}
