/**
 * OpenAI-compatible provider (`/v1/chat/completions`, SSE).
 *
 * This is a protocol adapter, nothing more: it turns a `ModelRequest` into one
 * HTTP request, reassembles the event stream into `ModelChunk`s and classifies
 * failures. It does not decide whether a plan may run (that is the policy
 * kernel's job) and it does not validate the answer against the catalogue
 * (`validatePlanPick` in `types.ts` does, so an invented intent is discarded).
 *
 * About abort: `ModelChunk` has an `aborted` finish reason and the UI has a
 * "stop generating" control, so abort is honoured at every boundary this adapter
 * owns — before the request is issued (zero network calls) and between emitted
 * chunks. A truly immediate mid-body cancel needs a streaming method on
 * `HttpTransport`; that seam is request/response today, so `FetchTransport`
 * returns the body whole and the cancel lands as soon as it arrives. The decoder
 * below already consumes arbitrary fragments, so adding `requestStream` to the
 * transport later changes only the iterable passed to `decodeOpenAiSse`.
 */
import type { HttpTransport, HttpResponse } from '../net/transport';
import type {
  ModelChunk,
  ModelHealth,
  ModelProvider,
  ModelProviderConfig,
  ModelProviderFactory,
  ModelRequest,
  ModelDescriptor,
} from './types';
import {
  ModelError,
  parseRetryAfterMs,
  redactSnippet,
  scrubSecret,
  classifyModelStatus,
  toModelError,
  type ModelErrorCode,
} from './errors';
import { decodeEvents } from './sse';
import { endpointUrl, isLoopbackUrl, sendOnce } from './http';
import type { SecretLookup } from './secrets';

export interface OpenAICompatibleDeps {
  transport: HttpTransport;
  /** Resolves `config.apiKeyRef`; called per request so a rotation takes effect. */
  readSecret?: SecretLookup;
  /** Whole-response budget. Generous by default because a reply streams for a while. */
  streamTimeoutMs?: number;
  /** `/v1/models` must answer fast, or the settings button lies about being quick. */
  healthTimeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
}

const DEFAULT_STREAM_TIMEOUT_MS = 120_000;
const DEFAULT_HEALTH_TIMEOUT_MS = 5_000;
const MAX_INTENTS_IN_PROMPT = 64;
const INTENT_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

interface Usage {
  inputTokens: number;
  outputTokens: number;
}

interface StreamDecodeContext {
  /** Present so a hostile server echoing the credential cannot smuggle it in. */
  secret?: string | null;
}

/** OpenAI-compatible finish reasons → the three outcomes the planner understands. */
export function mapOpenAiFinish(reason: string): 'stop' | 'length' | 'error' {
  switch (reason) {
    case 'stop':
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'length':
    case 'max_tokens':
      return 'length';
    default:
      // `content_filter`, `tool_calls` and unknown reasons do not produce a
      // usable prose answer, and this adapter exposes no tool surface.
      return 'error';
  }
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

function readUsage(value: unknown): Usage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  // OpenAI: prompt_tokens/completion_tokens. A few compatible servers use the
  // input/output spelling; both are accepted so the ledger is not blind.
  const input = toCount(record.prompt_tokens ?? record.input_tokens);
  const output = toCount(record.completion_tokens ?? record.output_tokens);
  if (input === null && output === null) return null;
  return { inputTokens: input ?? 0, outputTokens: output ?? 0 };
}

function readContent(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const content = (value as Record<string, unknown>).content;
  if (typeof content === 'string') return content.length > 0 ? content : null;
  if (Array.isArray(content)) {
    // Multimodal-compatible servers may send [{type:'text', text:'…'}].
    const parts: string[] = [];
    for (const part of content) {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        parts.push((part as { text: string }).text);
      }
    }
    return parts.length > 0 ? parts.join('') : null;
  }
  return null;
}

function describeError(value: unknown, secret?: string | null): string {
  if (typeof value === 'string') return scrubSecret(value, secret);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const message = record.message ?? record.detail ?? record.code;
    if (typeof message === 'string') return scrubSecret(message, secret);
    try {
      return scrubSecret(JSON.stringify(value), secret).slice(0, 300);
    } catch {
      return 'unserialisable-error';
    }
  }
  return 'error';
}

interface FrameRead {
  text?: string;
  usage?: Usage;
  finishReason?: string;
  error?: string;
}

/** One SSE payload → what it contributes. Unknown shapes contribute nothing. */
function readFrame(data: string, secret?: string | null): FrameRead | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    // Malformed JSON inside a frame is skipped, never fatal: a proxy that injects
    // a banner must not take the whole reply down. The planner's
    // `validatePlanPick` still rejects an empty/invalid answer downstream.
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const out: FrameRead = {};
  if (record.error !== undefined && record.error !== null) out.error = describeError(record.error, secret);
  const usage = readUsage(record.usage);
  if (usage) out.usage = usage;
  const choices = record.choices;
  const choice =
    Array.isArray(choices) && choices.length > 0 && choices[0] && typeof choices[0] === 'object'
      ? (choices[0] as Record<string, unknown>)
      : null;
  if (choice) {
    const text = readContent(choice.delta) ?? readContent(choice.message);
    if (text) out.text = text;
    if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
      out.finishReason = choice.finish_reason;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Pull model ids out of `/v1/models`; null when the shape is unrecognised. */
export function readModelIds(body: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  const list = Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : null;
  if (!list) return null;
  const ids: string[] = [];
  for (const entry of list) {
    if (typeof entry === 'string') {
      ids.push(entry);
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : typeof item.name === 'string' ? item.name : null;
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * Pure SSE → ModelChunk decoder. Exported so the "frames split at every byte
 * boundary" test exercises the exact code the provider runs, not a copy.
 *
 * Contributions per frame: text deltas, the `usage` object (requested through
 * `stream_options.include_usage`), and the final finish reason. It always ends
 * with exactly one `done` chunk: the last `finish_reason` if one arrived, `stop`
 * if the stream sent `[DONE]`, and `error` when the stream simply ended — a
 * truncated answer is reported, not passed off as complete.
 */
export function* decodeOpenAiSse(chunks: Iterable<string>, context: StreamDecodeContext = {}): Generator<ModelChunk> {
  let rawFinish: string | null = null;
  let sawDone = false;

  for (const event of decodeEvents(chunks)) {
    const data = event.data.trim();
    if (!data) continue;
    if (data === '[DONE]') {
      sawDone = true;
      break;
    }
    const frame = readFrame(data, context.secret);
    if (!frame) continue;
    if (frame.error) {
      throw new ModelError('NET_ERROR', 'stream-error', { detail: frame.error });
    }
    if (frame.usage) {
      yield { type: 'usage', inputTokens: frame.usage.inputTokens, outputTokens: frame.usage.outputTokens };
    }
    if (frame.text) yield { type: 'text', text: frame.text };
    if (frame.finishReason) rawFinish = frame.finishReason;
  }

  if (rawFinish) yield { type: 'done', finishReason: mapOpenAiFinish(rawFinish) };
  else if (sawDone) yield { type: 'done', finishReason: 'stop' };
  else yield { type: 'done', finishReason: 'error' };
}

/** Build the wire body. Only the catalogue ids cross the boundary, sanitised. */
export function buildOpenAiBody(config: ModelProviderConfig, request: ModelRequest): Record<string, unknown> {
  const messages = request.messages.map((turn) => ({ role: turn.role, content: turn.content }));
  if (request.allowedIntents && request.allowedIntents.length > 0) {
    const ids = [...new Set(request.allowedIntents)]
      // A caller bug must not become a prompt-injection channel: only ids that
      // look like catalogue ids are allowed into the constraint sentence.
      .filter((id) => INTENT_ID_PATTERN.test(id))
      .slice(0, MAX_INTENTS_IN_PROMPT);
    if (ids.length > 0) {
      messages.push({
        role: 'system',
        content:
          'Reply with one JSON object only: {"intentId":"<id>","rationale":"<short reason>","prose":"<answer>"}. ' +
          `intentId MUST be exactly one of: ${ids.join(', ')}. Any other value is discarded.`,
      });
    }
  }
  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    stream: true,
    // Without this the final chunk carries no usage and the ledger is blind.
    stream_options: { include_usage: true },
  };
  if (typeof request.temperature === 'number') body.temperature = request.temperature;
  if (typeof request.maxTokens === 'number') body.max_tokens = request.maxTokens;
  return body;
}

export class OpenAICompatibleProvider implements ModelProvider {
  readonly descriptor: ModelDescriptor;
  private readonly transport: HttpTransport;
  private readonly readSecret: SecretLookup | undefined;
  private readonly streamTimeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly maxBytes: number | undefined;
  private readonly now: () => number;

  constructor(
    private readonly config: ModelProviderConfig,
    deps: OpenAICompatibleDeps,
  ) {
    this.transport = deps.transport;
    this.readSecret = deps.readSecret;
    this.streamTimeoutMs = deps.streamTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS;
    this.healthTimeoutMs = deps.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    this.maxBytes = deps.maxBytes;
    this.now = deps.now ?? (() => Date.now());
    // Honesty over configuration: `local` is derived from the endpoint, so a
    // loopback llama.cpp server is on-device and api.openai.com never is.
    this.descriptor = {
      ...config.descriptor,
      kind: 'openai-compatible',
      local: isLoopbackUrl(config.baseUrl),
    };
  }

  private async resolveSecret(): Promise<string | null> {
    const ref = this.config.apiKeyRef;
    if (!ref) return null;
    const lookup = this.readSecret;
    if (!lookup) {
      throw new ModelError('CONN_TOKEN_EXPIRED', 'vault-unresolved', { detail: `${ref} (no resolver)` });
    }
    const value = await lookup(ref);
    if (!value) {
      // The reference exists but nothing can open it: treat it as an expired
      // credential so the UI says "re-enter your key" instead of "network error".
      throw new ModelError('CONN_TOKEN_EXPIRED', 'vault-unresolved', { detail: ref });
    }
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

    if (request.signal?.aborted) {
      yield { type: 'done', finishReason: 'aborted' };
      return;
    }

    let response: HttpResponse;
    try {
      response = await sendOnce(this.transport, {
        method: 'POST',
        url: endpointUrl(this.config.baseUrl, '/v1/chat/completions'),
        headers: {
          'content-type': 'application/json',
          // Ask for SSE explicitly. `HttpTransport` is request/response today, so
          // the body arrives whole and the deltas are replayed from it; a server
          // that ignored `stream: true` would leave us with no frames at all.
          accept: 'text/event-stream',
          ...(secret ? { authorization: `Bearer ${secret}` } : {}),
        },
        body: JSON.stringify(buildOpenAiBody(this.config, request)),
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

    // Some proxies answer 200 with a JSON error object instead of a stream.
    const bodyError = readJsonErrorBody(response.body, secret);
    if (bodyError) {
      throw new ModelError('NET_ERROR', 'stream-error', { status: response.status, detail: bodyError });
    }

    let terminated = false;
    for (const chunk of decodeOpenAiSse([response.body], { secret })) {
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
        url: endpointUrl(this.config.baseUrl, '/v1/models'),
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
      const ids = readModelIds(response.body);
      if (ids && ids.length > 0 && this.config.model && !ids.includes(this.config.model)) {
        // Reachable and authorised, but the configured model is not served here.
        return { ok: false, latencyMs, errorCode: 'MODEL_NOT_FOUND', detail: `model-not-listed ${this.config.model}` };
      }
      // A shape we do not recognise still proves reachability + authorisation;
      // saying so beats failing a valid endpoint that hides its model list.
      return ids ? { ok: true, latencyMs } : { ok: true, latencyMs, detail: 'models-unlisted' };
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

/** 200-with-a-JSON-error: a proxy's way of saying "quota exceeded" without 429. */
function readJsonErrorBody(body: string, secret: string | null): string | null {
  const trimmed = body.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    return record.error === undefined || record.error === null ? null : describeError(record.error, secret);
  } catch {
    return null;
  }
}

export function createOpenAiCompatibleProvider(config: ModelProviderConfig, deps: OpenAICompatibleDeps): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider(config, deps);
}

/** Registry entry for the shell: `create(config, transport)`. */
export function openAiCompatibleFactory(deps: Omit<OpenAICompatibleDeps, 'transport'>): ModelProviderFactory {
  return {
    kind: 'openai-compatible',
    create: (config, transport) => new OpenAICompatibleProvider(config, { ...deps, transport }),
  };
}
