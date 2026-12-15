/**
 * Model layer: protocol behaviour against a real socket.
 *
 * The tests here are the ones that would have caught the bugs this seam usually
 * ships with: SSE reassembly when a frame is split mid-JSON, usage arriving in a
 * final chunk with an empty `choices` array, abort, `Retry-After`, every mapped
 * status code, a socket destroyed mid-body, a 200 response that is really an
 * error, and — the trust boundary — that the API key never reaches a chunk or an
 * error string even when the server echoes it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FetchTransport, RequestLedger } from '../src/core/net/transport';
import {
  ModelError,
  decodeOpenAiSse,
  readModelIds,
  type ModelChunk,
  type ModelRequest,
} from '../src/core/model';
import { OpenAICompatibleProvider } from '../src/core/model/openai-compatible';
import { OllamaProvider, decodeOllamaStream, readOllamaModelNames } from '../src/core/model/ollama';
import { providerDescriptor } from '../src/core/model/settings';
import { validatePlanPick } from '../src/core/model/types';
import { INTENTS } from '../src/core/engine/intents';
import { startMockServer, type MockMode, type MockServer } from './helpers/mock-openai';

let server: MockServer;
let transport: FetchTransport;

beforeAll(async () => {
  server = await startMockServer();
  // A real FetchTransport: SSRF class 1, real fetch, real sockets.
  transport = new FetchTransport({ ledger: new RequestLedger() });
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  server.setMode('ok');
  server.setModelsMode('ok');
  server.setOllamaModels(['mock-model:latest', 'llama3:latest']);
  server.requests.length = 0;
});

function openAiProvider(overrides: { baseUrl?: string; apiKeyRef?: string | null } = {}): OpenAICompatibleProvider {
  const baseUrl = overrides.baseUrl ?? server.url;
  const config = {
    descriptor: providerDescriptor({ kind: 'openai-compatible', baseUrl, model: 'mock-model', enabled: true }),
    baseUrl,
    model: 'mock-model',
  };
  const apiKeyRef = overrides.apiKeyRef === undefined ? 'vault:model-provider' : overrides.apiKeyRef;
  return new OpenAICompatibleProvider(
    { ...config, ...(apiKeyRef ? { apiKeyRef } : {}) },
    {
      transport,
      readSecret: async () => server.key,
      healthTimeoutMs: 2_000,
      streamTimeoutMs: 20_000,
    },
  );
}

function ollamaProvider(baseUrl = server.url): OllamaProvider {
  return new OllamaProvider(
    {
      descriptor: providerDescriptor({ kind: 'ollama', baseUrl, model: 'mock-model', enabled: true }),
      baseUrl,
      model: 'mock-model',
    },
    { transport, healthTimeoutMs: 2_000, streamTimeoutMs: 20_000 },
  );
}

function ask(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return { messages: [{ role: 'user', content: 'summarise the open PRs' }], maxTokens: 64, temperature: 0.2, ...overrides };
}

async function collect(iterable: AsyncIterable<ModelChunk>): Promise<ModelChunk[]> {
  const out: ModelChunk[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

function textOf(chunks: readonly ModelChunk[]): string {
  return chunks.flatMap((chunk) => (chunk.type === 'text' ? [chunk.text] : [])).join('');
}

async function failure(promise: Promise<unknown>): Promise<ModelError> {
  try {
    await promise;
  } catch (error) {
    return error as ModelError;
  }
  throw new Error('expected the stream to fail');
}

describe('wire shape', () => {
  it('posts a streaming request with usage requested and the key in the header only', async () => {
    await collect(openAiProvider().stream(ask({ allowedIntents: ['reviewPr', 'triageIssues', 'not allowed"'] })));

    const request = server.requests[0];
    expect(request).toBeDefined();
    expect(request?.method).toBe('POST');
    expect(request?.path).toBe('/v1/chat/completions');
    expect(request?.headers.authorization).toBe(`Bearer ${server.key}`);
    expect(request?.headers.accept).toBe('text/event-stream');

    const body = JSON.parse(request?.body ?? '{}') as Record<string, unknown>;
    expect(body.model).toBe('mock-model');
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.max_tokens).toBe(64);
    expect(body.temperature).toBe(0.2);
    const messages = body.messages as { role: string; content: string }[];
    expect(messages[0]).toEqual({ role: 'user', content: 'summarise the open PRs' });
    // The closed catalogue is stated to the model, and a caller-supplied id that
    // is not shaped like a catalogue id cannot smuggle text into the prompt.
    const constraint = messages[messages.length - 1];
    expect(constraint?.role).toBe('system');
    expect(constraint?.content).toContain('reviewPr, triageIssues');
    expect(constraint?.content).not.toContain('not allowed"');
  });

  it('sends no authorization header when no vault reference is configured', async () => {
    await collect(openAiProvider({ apiKeyRef: null }).stream(ask()));
    expect(server.requests[0]?.headers.authorization).toBeUndefined();
  });
});

describe('streaming', () => {
  it('reassembles deltas, extracts usage and reports the finish reason', async () => {
    const chunks = await collect(openAiProvider().stream(ask()));
    expect(textOf(chunks)).toBe('Hello, world');
    const usage = chunks.find((chunk) => chunk.type === 'usage');
    expect(usage).toEqual({ type: 'usage', inputTokens: 11, outputTokens: 7 });
    expect(chunks[chunks.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
  });

  it('reassembles frames the server wrote three characters at a time', async () => {
    server.setMode('split');
    const chunks = await collect(openAiProvider().stream(ask()));
    expect(textOf(chunks)).toBe('Hello, world');
    expect(chunks[chunks.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
  });

  it('reassembles a frame split at every single character including CRLF pairs', () => {
    const raw =
      ': heartbeat\r\n\r\n' +
      'data: {"choices":[{"index":0,"delta":{"content":"Hello"}}]}\r\n\r\n' +
      'data: {"choices":[{"index":0,"delta":{"content":", world"},"finish_reason":"stop"}]}\r\n\r\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4}}\r\n\r\n' +
      'data: [DONE]\r\n\r\n';
    const chunks = [...decodeOpenAiSse(raw.split(''))];
    expect(chunks.flatMap((chunk) => (chunk.type === 'text' ? [chunk.text] : [])).join('')).toBe('Hello, world');
    expect(chunks.find((chunk) => chunk.type === 'usage')).toEqual({ type: 'usage', inputTokens: 3, outputTokens: 4 });
    expect(chunks[chunks.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
  });

  it('accepts a lone CR as a line terminator and multi-line data fields', () => {
    const raw =
      'data: {"choices":[{"index":0,\rdata: "delta":{"content":"a"},"finish_reason":"stop"}]}\r\rdata: [DONE]\r\r';
    const chunks = [...decodeOpenAiSse([raw])];
    expect(chunks.flatMap((chunk) => (chunk.type === 'text' ? [chunk.text] : [])).join('')).toBe('a');
    expect(chunks[chunks.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
  });

  it('skips malformed frames instead of killing the reply', () => {
    const chunks = [...decodeOpenAiSse(['data: {not json}\n\ndata: hello\n\ndata: [DONE]\n\n'])];
    expect(chunks).toEqual([{ type: 'done', finishReason: 'stop' }]);
  });

  it('reports a truncated stream as an error instead of a complete answer', async () => {
    server.setMode('truncate');
    const chunks = await collect(openAiProvider().stream(ask()));
    expect(textOf(chunks)).toBe('Hello, world');
    expect(chunks[chunks.length - 1]).toEqual({ type: 'done', finishReason: 'error' });
  });

  it('never emits an empty text chunk for a finish-only frame', async () => {
    const chunks = await collect(openAiProvider().stream(ask()));
    for (const chunk of chunks) {
      if (chunk.type === 'text') expect(chunk.text.length).toBeGreaterThan(0);
    }
  });
});

describe('abort', () => {
  it('does not touch the network when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const before = server.requests.length;
    const chunks = await collect(openAiProvider().stream(ask({ signal: controller.signal })));
    expect(chunks).toEqual([{ type: 'done', finishReason: 'aborted' }]);
    expect(server.requests.length).toBe(before);
  });

  it('drops the answer when aborted while the request is in flight', async () => {
    server.setMode('slow');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 40);
    try {
      const chunks = await collect(openAiProvider().stream(ask({ signal: controller.signal })));
      expect(chunks).toEqual([{ type: 'done', finishReason: 'aborted' }]);
    } finally {
      clearTimeout(timer);
    }
  });

  it('stops between chunks when aborted after the first delta', async () => {
    server.setMode('slow');
    const controller = new AbortController();
    const iterator = openAiProvider().stream(ask({ signal: controller.signal }))[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    expect(first.value?.type).toBe('text');
    controller.abort();
    const second = await iterator.next();
    expect(second.value).toEqual({ type: 'done', finishReason: 'aborted' });
    const third = await iterator.next();
    expect(third.done).toBe(true);
  });

  it('survives a consumer that breaks out of the loop', async () => {
    const seen: ModelChunk[] = [];
    for await (const chunk of openAiProvider().stream(ask())) {
      seen.push(chunk);
      break;
    }
    expect(seen.length).toBe(1);
  });
});

describe('error mapping', () => {
  const cases: [MockMode, string][] = [
    ['401', 'CONN_TOKEN_EXPIRED'],
    ['403', 'CONN_FORBIDDEN'],
    ['404', 'MODEL_NOT_FOUND'],
    ['429', 'NET_RATE_LIMIT'],
    ['500', 'NET_ERROR'],
  ];

  it.each(cases)('maps HTTP %s to %s', async (mode, code) => {
    server.setMode(mode);
    const error = await failure(collect(openAiProvider().stream(ask())));
    expect(error).toBeInstanceOf(ModelError);
    expect(error.code).toBe(code);
    expect(error.status).toBe(Number(mode));
  });

  it('surfaces retryAfterMs from Retry-After seconds', async () => {
    server.setMode('429');
    const error = await failure(collect(openAiProvider().stream(ask())));
    expect(error.retryAfterMs).toBe(2_000);
  });

  it('maps a socket destroyed mid-body to NET_ERROR', async () => {
    server.setMode('disconnect');
    const error = await failure(collect(openAiProvider().stream(ask())));
    expect(error.code).toBe('NET_ERROR');
  });

  it('treats a 200 response carrying a JSON error as a failure', async () => {
    server.setMode('json-error-200');
    const error = await failure(collect(openAiProvider().stream(ask())));
    expect(error.code).toBe('NET_ERROR');
    expect(error.detail).toContain('quota');
  });

  it('maps a stream-level error frame to NET_ERROR', async () => {
    server.setMode('stream-error');
    const error = await failure(collect(openAiProvider().stream(ask())));
    expect(error.code).toBe('NET_ERROR');
  });

  it('maps a transport timeout to NET_TIMEOUT', async () => {
    server.setMode('slow');
    const slow = new OpenAICompatibleProvider(
      {
        descriptor: providerDescriptor({ kind: 'openai-compatible', baseUrl: server.url, model: 'mock-model', enabled: true }),
        baseUrl: server.url,
        model: 'mock-model',
      },
      { transport, streamTimeoutMs: 25 },
    );
    const error = await failure(collect(slow.stream(ask())));
    expect(error.code).toBe('NET_TIMEOUT');
  });

  it('reports an unresolvable vault reference as CONN_TOKEN_EXPIRED without a request', async () => {
    const before = server.requests.length;
    const provider = new OpenAICompatibleProvider(
      {
        descriptor: providerDescriptor({ kind: 'openai-compatible', baseUrl: server.url, model: 'mock-model', enabled: true }),
        baseUrl: server.url,
        model: 'mock-model',
        apiKeyRef: 'vault:model-provider',
      },
      { transport, readSecret: async () => null },
    );
    const error = await failure(collect(provider.stream(ask())));
    expect(error.code).toBe('CONN_TOKEN_EXPIRED');
    expect(server.requests.length).toBe(before);
  });
});

describe('health check', () => {
  it('reports reachability and latency against /v1/models', async () => {
    const health = await openAiProvider().healthCheck();
    expect(health.ok).toBe(true);
    expect(health.latencyMs).toBeGreaterThanOrEqual(0);
    const request = server.requests[0];
    expect(request?.method).toBe('GET');
    expect(request?.path).toBe('/v1/models');
    expect(request?.headers.authorization).toBe(`Bearer ${server.key}`);
  });

  it('maps a 500 to NET_ERROR', async () => {
    server.setModelsMode('500');
    const health = await openAiProvider().healthCheck();
    expect(health.ok).toBe(false);
    expect(health.errorCode).toBe('NET_ERROR');
  });

  it('reports MODEL_NOT_FOUND when the model is not served', async () => {
    server.setModelsMode('mismatch');
    const health = await openAiProvider().healthCheck();
    expect(health.ok).toBe(false);
    expect(health.errorCode).toBe('MODEL_NOT_FOUND');
    expect(health.detail).toContain('model-not-listed');
  });

  it('stays ok but says so when the endpoint hides its model list', async () => {
    server.setModelsMode('unlisted');
    const health = await openAiProvider().healthCheck();
    expect(health.ok).toBe(true);
    expect(health.detail).toBe('models-unlisted');
  });

  it('reports an unreachable endpoint as a mapped error', async () => {
    // A port nothing listens on: connection refused, no hostname involved.
    const health = await openAiProvider({ baseUrl: 'http://127.0.0.1:9' }).healthCheck();
    expect(health.ok).toBe(false);
    expect(health.errorCode).toBe('NET_ERROR');
  });
});

describe('the API key never leaks', () => {
  const modes: MockMode[] = ['ok', 'split', 'malformed', 'truncate', 'stream-error', 'json-error-200', 'echo-error', '401', '403', '404', '429', '500'];

  it.each(modes)('never appears in chunks, errors or details (mode %s)', async (mode) => {
    server.setMode(mode);
    const chunks: ModelChunk[] = [];
    let errorText = '';
    try {
      for await (const chunk of openAiProvider().stream(ask())) chunks.push(chunk);
    } catch (error) {
      const modelError = error as ModelError;
      errorText = [modelError.message, modelError.detail, JSON.stringify(modelError)].filter(Boolean).join(' | ');
    }
    expect(JSON.stringify(chunks)).not.toContain(server.key);
    expect(errorText).not.toContain(server.key);
  });

  it('redacts an echoed credential in the error detail', async () => {
    server.setMode('echo-error');
    const error = await failure(collect(openAiProvider().stream(ask())));
    expect(error.detail).toContain('[redacted]');
    expect(error.detail).not.toContain(server.key);
  });

  it('redacts an echoed credential from a stream error frame', async () => {
    server.setMode('stream-error');
    const error = await failure(collect(openAiProvider().stream(ask())));
    expect(error.detail).not.toContain(server.key);
    expect(error.detail).toContain('[redacted]');
  });
});

describe('the closed catalogue still wins', () => {
  it('turns non-JSON model prose into the deterministic fallback', async () => {
    const chunks = await collect(openAiProvider().stream(ask()));
    const allowed = INTENTS.map((intent) => intent.id);
    const pick = validatePlanPick(textOf(chunks), allowed, 'openai-compatible:mock', 12);
    expect(pick.intentId).toBe('generic');
    expect(pick.rejectedReason).toBe('invalid-json');
  });

  it('accepts a model answer that names a catalogued intent', async () => {
    const chunks = await collect(openAiProvider().stream(ask()));
    const reply = `{"intentId":"reviewPr","rationale":"asks about PRs"}`;
    const pick = validatePlanPick(reply, INTENTS.map((intent) => intent.id), 'openai-compatible:mock', 12);
    expect(pick.intentId).toBe('reviewPr');
    expect(textOf(chunks).length).toBeGreaterThan(0);
  });
});

describe('Ollama (native /api/chat, NDJSON)', () => {
  it('reassembles message.content deltas and reads the eval counts', async () => {
    const chunks = await collect(ollamaProvider().stream(ask()));
    expect(textOf(chunks)).toBe('Hello from Ollama');
    expect(chunks.find((chunk) => chunk.type === 'usage')).toEqual({ type: 'usage', inputTokens: 9, outputTokens: 5 });
    expect(chunks[chunks.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });

    const request = server.requests[0];
    expect(request?.path).toBe('/api/chat');
    expect(request?.headers.accept).toBe('application/x-ndjson');
    const body = JSON.parse(request?.body ?? '{}') as Record<string, unknown>;
    expect(body.stream).toBe(true);
    expect(body.model).toBe('mock-model');
    expect(body.options).toEqual({ temperature: 0.2, num_predict: 64 });
  });

  it('decodes a stream split at every character, including the final done frame', () => {
    const raw =
      '{"message":{"role":"assistant","content":"Hel"},"done":false}\n' +
      '{"message":{"role":"assistant","content":"lo"},"done":false}\n' +
      '{"message":{"role":"assistant","content":""},"done":true,"done_reason":"length","prompt_eval_count":2,"eval_count":1}';
    const chunks = [...decodeOllamaStream(raw.split(''))];
    expect(chunks.flatMap((chunk) => (chunk.type === 'text' ? [chunk.text] : [])).join('')).toBe('Hello');
    expect(chunks.find((chunk) => chunk.type === 'usage')).toEqual({ type: 'usage', inputTokens: 2, outputTokens: 1 });
    expect(chunks[chunks.length - 1]).toEqual({ type: 'done', finishReason: 'length' });
  });

  it('maps a missing model (404) to MODEL_NOT_FOUND', async () => {
    server.setMode('404');
    const error = await failure(collect(ollamaProvider().stream(ask())));
    expect(error.code).toBe('MODEL_NOT_FOUND');
  });

  it('reports a truncated NDJSON stream as an error', async () => {
    server.setMode('truncate');
    const chunks = await collect(ollamaProvider().stream(ask()));
    expect(chunks[chunks.length - 1]).toEqual({ type: 'done', finishReason: 'error' });
  });

  it('checks /api/tags and reports a model that was never pulled', async () => {
    const health = await ollamaProvider().healthCheck();
    expect(health.ok).toBe(true);
    expect(server.requests[0]?.path).toBe('/api/tags');

    server.setOllamaModels(['other-model:latest']);
    const missing = await ollamaProvider().healthCheck();
    expect(missing.ok).toBe(false);
    expect(missing.errorCode).toBe('MODEL_NOT_FOUND');
    expect(missing.detail).toContain('model-not-pulled');
  });

  it('accepts a tag-qualified model name as the same model', async () => {
    expect(readOllamaModelNames(JSON.stringify({ models: [{ name: 'mock-model:latest' }] }))).toEqual(['mock-model:latest']);
    const qualified = new OllamaProvider(
      {
        descriptor: providerDescriptor({ kind: 'ollama', baseUrl: server.url, model: 'mock-model:latest', enabled: true }),
        baseUrl: server.url,
        model: 'mock-model',
      },
      { transport, healthTimeoutMs: 2_000 },
    );
    expect((await qualified.healthCheck()).ok).toBe(true);
  });

  it('reports an unknown tag payload as reachable but unlisted', async () => {
    server.setOllamaModels(null);
    const health = await ollamaProvider().healthCheck();
    expect(health.ok).toBe(true);
    expect(health.detail).toBe('models-unlisted');
  });

  it('marks a loopback endpoint local and a LAN endpoint not local', () => {
    expect(ollamaProvider('http://127.0.0.1:11434').descriptor.local).toBe(true);
    expect(ollamaProvider('http://192.168.1.10:11434').descriptor.local).toBe(false);
    expect(ollamaProvider('http://127.0.0.1:11434').descriptor.costPerMTokIn).toBe(0);
    expect(openAiProvider({ baseUrl: 'https://api.openai.com' }).descriptor.local).toBe(false);
    expect(openAiProvider().descriptor.local).toBe(true);
  });
});

describe('protocol helpers', () => {
  it('reads model ids from both OpenAI and vendor shapes', () => {
    expect(readModelIds(JSON.stringify({ data: [{ id: 'a' }, { id: 'b' }] }))).toEqual(['a', 'b']);
    expect(readModelIds(JSON.stringify({ models: [{ name: 'c' }] }))).toEqual(['c']);
    expect(readModelIds(JSON.stringify({ object: 'list' }))).toBeNull();
    expect(readModelIds('not json')).toBeNull();
  });

  it('keeps done reasons distinct in the decoder', () => {
    const length = [...decodeOpenAiSse(['data: {"choices":[{"delta":{"content":"x"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'])];
    expect(length[length.length - 1]).toEqual({ type: 'done', finishReason: 'length' });
    const filtered = [...decodeOpenAiSse(['data: {"choices":[{"finish_reason":"content_filter"}]}\n\n'])];
    expect(filtered[filtered.length - 1]).toEqual({ type: 'done', finishReason: 'error' });
  });
});
