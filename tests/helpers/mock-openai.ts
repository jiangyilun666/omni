/**
 * A real HTTP server that speaks the two streaming protocols, with no
 * dependencies.
 *
 * The model adapters are only credible if they are exercised against an actual
 * socket rather than a stubbed `fetch`: chunk boundaries, `Content-Length` vs
 * chunked framing, a socket destroyed mid-body and a `Retry-After` header are all
 * things a fake cannot reproduce honestly. Every quirk the tests care about is a
 * switch here (`mode`), and every request is recorded so a test can assert the
 * wire shape — including that the key only ever travels in the `Authorization`
 * header.
 *
 * Ports: tries 4750-4769 (the project's spare range) and falls back to an
 * ephemeral port, so two vitest workers cannot collide.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export type MockMode =
  | 'ok'
  | 'split'
  | 'slow'
  | 'malformed'
  | 'disconnect'
  | 'truncate'
  | 'stream-error'
  | 'json-error-200'
  | 'echo-error'
  | '401'
  | '403'
  | '404'
  | '429'
  | '500';

export type ModelsMode = 'ok' | 'mismatch' | 'unlisted' | '500';

export interface RecordedRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface MockServer {
  /** e.g. `http://127.0.0.1:4750` — pass this straight to the provider. */
  url: string;
  port: number;
  key: string;
  requests: RecordedRequest[];
  setMode(mode: MockMode): void;
  setModelsMode(mode: ModelsMode): void;
  setOllamaModels(names: string[] | null): void;
  close(): Promise<void>;
}

const KEY = 'sk-mock-0123456789abcdef0123456789abcdef';

const USAGE = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };

function openAiFrame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function openAiTextDelta(content: string, finish: null | 'stop' | 'length' = null): string {
  return openAiFrame({ id: 'chatcmpl-mock', object: 'chat.completion.chunk', model: 'mock-model', choices: [{ index: 0, delta: { content }, finish_reason: finish }] });
}

function ollamaLine(payload: unknown): string {
  return `${JSON.stringify(payload)}\n`;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function write(res: ServerResponse, text: string): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(text);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jsonError(res: ServerResponse, status: number, message: string, retryAfter?: string): void {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (retryAfter) headers['retry-after'] = retryAfter;
  res.writeHead(status, headers);
  res.end(JSON.stringify({ error: { message, type: 'mock_error' } }));
}

function sseHeaders(res: ServerResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
}

function ndjsonHeaders(res: ServerResponse): void {
  res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-cache' });
}

const OPENAI_EVENTS: Record<string, unknown[]> = {
  role: [{ choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] }],
  hello: [{ choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }] }],
  comma: [{ choices: [{ index: 0, delta: { content: ', ' }, finish_reason: null }] }],
  world: [{ choices: [{ index: 0, delta: { content: 'world' }, finish_reason: null }] }],
  finish: [{ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }],
  usage: [{ choices: [], usage: USAGE }],
};

function fullOpenAiBody(options: { includeTerminator?: boolean; includeUsage?: boolean } = {}): string {
  const { includeTerminator = true, includeUsage = true } = options;
  const parts: string[] = [];
  parts.push(': keep-alive\n\n');
  for (const key of ['role', 'hello', 'comma', 'world']) {
    for (const payload of OPENAI_EVENTS[key] as unknown[]) parts.push(openAiFrame(payload));
    parts.push('\n'); // a stray heart-beat blank line between frames
  }
  if (includeTerminator) {
    for (const payload of OPENAI_EVENTS.finish as unknown[]) parts.push(openAiFrame(payload));
    if (includeUsage) for (const payload of OPENAI_EVENTS.usage as unknown[]) parts.push(openAiFrame(payload));
    parts.push('data: [DONE]\n\n');
  }
  return parts.join('');
}

function splitOpenAiBody(): string {
  // CRLF terminators, a JSON object wrapped across two `data:` lines, and one
  // event with two leading spaces after the colon (only one is stripped).
  return [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\r\n\r\n',
    'data: {"choices":[{"index":0,\r\ndata: "delta":{"content":"Hello"},"finish_reason":null}]}\r\n\r\n',
    'data:  {"choices":[{"index":0,"delta":{"content":", world"},"finish_reason":null}]}\r\n\r\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\r\n\r\n',
    'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7}}\r\n\r\n',
    'data: [DONE]\r\n\r\n',
  ].join('');
}

function ollamaBody(options: { includeTerminator?: boolean } = {}): string {
  const { includeTerminator = true } = options;
  const lines: Record<string, unknown>[] = [
    { model: 'mock-model', message: { role: 'assistant', content: 'Hello' }, done: false },
    { model: 'mock-model', message: { role: 'assistant', content: ' from Ollama' }, done: false },
  ];
  if (includeTerminator) {
    lines.push({ model: 'mock-model', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 9, eval_count: 5 });
  }
  return lines.map(ollamaLine).join('');
}

export async function startMockServer(options: { key?: string; port?: number } = {}): Promise<MockServer> {
  let mode: MockMode = 'ok';
  let modelsMode: ModelsMode = 'ok';
  let ollamaModels: string[] | null = ['mock-model:latest', 'llama3:latest'];
  const key = options.key ?? KEY;
  const requests: RecordedRequest[] = [];

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.writableEnded) response.destroy();
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request).catch(() => '');
    const path = request.url ?? '/';
    requests.push({ method: request.method ?? '', path, headers: request.headers, body });

    if (request.method === 'GET' && path === '/v1/models') {
      if (modelsMode === '500') return jsonError(response, 500, 'models unavailable');
      const payload =
        modelsMode === 'mismatch'
          ? { object: 'list', data: [{ id: 'other-model', object: 'model' }] }
          : modelsMode === 'unlisted'
            ? { object: 'list' }
            : { object: 'list', data: [{ id: 'mock-model', object: 'model' }, { id: 'other-model', object: 'model' }] };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(payload));
      return;
    }

    if (request.method === 'GET' && path === '/api/tags') {
      if (ollamaModels === null) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ unexpected: true }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ models: ollamaModels.map((name) => ({ name, model: name })) }));
      return;
    }

    if (request.method === 'POST' && path === '/v1/chat/completions') {
      await respondChat(response, 'openai');
      return;
    }
    if (request.method === 'POST' && path === '/api/chat') {
      await respondChat(response, 'ollama');
      return;
    }

    jsonError(response, 404, 'not found');
  }

  async function respondChat(response: ServerResponse, protocol: 'openai' | 'ollama'): Promise<void> {
    const start = protocol === 'openai' ? sseHeaders : ndjsonHeaders;
    switch (mode) {
      case '401':
        return jsonError(response, 401, 'invalid api key');
      case '403':
        return jsonError(response, 403, 'forbidden');
      case '404':
        return jsonError(response, 404, 'model not found');
      case '429':
        return jsonError(response, 429, 'rate limited', '2');
      case '500':
        return jsonError(response, 500, 'internal error');
      case 'echo-error':
        // A hostile or misconfigured proxy echoing the credential back at us.
        return jsonError(response, 429, `upstream rejected Bearer ${key}`, '1');
      case 'json-error-200':
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: `quota exceeded for ${key}` } }));
        return;
      case 'malformed': {
        start(response);
        const payload =
          protocol === 'openai'
            ? 'data: {not json}\n\ndata: hello\n\ndata: [DONE]\n\n'
            : '{not json}\nhello\n';
        write(response, payload);
        response.end();
        return;
      }
      case 'disconnect': {
        start(response);
        if (protocol === 'openai') {
          write(response, fullOpenAiBody({ includeTerminator: false }));
        } else {
          write(response, ollamaBody({ includeTerminator: false }));
        }
        await sleep(20);
        response.destroy();
        return;
      }
      case 'truncate': {
        start(response);
        if (protocol === 'openai') {
          write(response, fullOpenAiBody({ includeTerminator: false }));
        } else {
          write(response, ollamaBody({ includeTerminator: false }));
        }
        response.end();
        return;
      }
      case 'stream-error': {
        start(response);
        const payload =
          protocol === 'openai'
            ? `data: {"error":{"message":"quota exceeded for ${key}"}}\n\n`
            : `${JSON.stringify({ error: `quota exceeded for ${key}` })}\n`;
        write(response, payload);
        response.end();
        return;
      }
      case 'slow': {
        start(response);
        const head = protocol === 'openai' ? openAiTextDelta('Hello') : ollamaLine({ message: { role: 'assistant', content: 'Hello' }, done: false });
        write(response, head);
        await sleep(250);
        const rest =
          protocol === 'openai'
            ? `${openAiTextDelta(', world')}${openAiFrame({ choices: [], usage: USAGE })}data: [DONE]\n\n`
            : `${ollamaLine({ message: { role: 'assistant', content: ', world' }, done: false })}${ollamaLine({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 9, eval_count: 5 })}`;
        write(response, rest);
        response.end();
        return;
      }
      case 'split': {
        start(response);
        const payload = protocol === 'openai' ? splitOpenAiBody() : `${ollamaBody()}`;
        // Three characters at a time: kills any parser that assumes frames arrive whole.
        for (let offset = 0; offset < payload.length; offset += 3) {
          write(response, payload.slice(offset, offset + 3));
          await sleep(1);
        }
        response.end();
        return;
      }
      case 'ok':
      default: {
        start(response);
        write(response, protocol === 'openai' ? fullOpenAiBody() : ollamaBody());
        response.end();
        return;
      }
    }
  }

  const port = await listen(server, options.port);
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    key,
    requests,
    setMode: (next) => {
      mode = next;
    },
    setModelsMode: (next) => {
      modelsMode = next;
    },
    setOllamaModels: (next) => {
      ollamaModels = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        // undici keeps sockets alive after a response; without this `close()`
        // waits forever and vitest hangs.
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** 4750-4769 first (project convention), else an ephemeral port. */
async function listen(server: Server, preferred?: number): Promise<number> {
  if (preferred !== undefined) return bind(server, preferred);
  for (let port = 4750; port < 4770; port += 1) {
    try {
      return await bind(server, port);
    } catch {
      // occupied; try the next spare
    }
  }
  return bind(server, 0);
}

function bind(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      resolve(typeof address === 'object' && address !== null ? address.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}
