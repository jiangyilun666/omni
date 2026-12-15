/**
 * The two "one command" e2e files (`tests/e2e-model.test.ts`,
 * `tests/e2e-github.test.ts`) are credential-gated by design: without an
 * `OMNI_MODEL_*` endpoint or an `OMNI_GITHUB_TOKEN` they skip entirely, which
 * means their *script logic* never executes in CI. This file closes that gap. It
 * drives the same modules, the same environment-variable wiring and the same
 * assertions against dependency-free `node:http` doubles on the loopback
 * interface (port 477x), so the loop runs on every pull request:
 *
 *   - an Ollama-shaped double (`/api/tags`, `/api/chat` NDJSON) for the model
 *     seam: health, stream parsing, catalogue validation, store planning,
 *     rejection fallback, and the API key never leaving the header;
 *   - a GitHub-shaped double (`/repos/:owner/:repo/pulls`) for the connector
 *     seam: bearer auth on every request, `Link` pagination, a real 404 mapping,
 *     and the token never appearing in a URL, a result or an error.
 *
 * It makes no network access beyond 127.0.0.1 and needs no credentials. Nothing
 * here re-implements the adapters; it only re-implements the *drivers*, which is
 * exactly the part the credential-gated files cannot prove in CI.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
// The store renders chat copy; without the shell dictionary the test would only
// see the fallback key (and log a missing-key warning).
import '../src/app/shell-strings';
import { createModelProvider, isProviderConfigured, loadStoredProvider, toProviderConfig } from '../src/core/model';
import { MODEL_PROVIDER_STORAGE_KEY } from '../src/core/model/settings';
import { createModelPort } from '../src/app/model-port';
import { MemorySecretStore } from '../src/core/model/secrets';
import { validatePlanPick } from '../src/core/model/types';
import { FetchTransport, requestLedger } from '../src/core/net/transport';
import { OmniStore } from '../src/core/store/store';
import { INTENTS } from '../src/core/engine/intents';
import { GitHubConnector } from '../src/core/connectors/github';
import { buildAuthorizeUrl, buildCallbackHandler, createPkcePair } from '../src/core/connectors/oauth-pkce';

/* --------------------------------------------------------------- fixtures */

// Deliberately short and obviously fake: `.gitleaks.toml` allowlists these
// strings under `tests/` because they exist to prove the token cannot leak.
const MODEL_KEY = 'sk-e2e-mock-key-for-tests-only';
const GITHUB_TOKEN = 'ghp_e2e_mock_token_only';
const MODEL_NAME = 'e2e-mock:latest';
const REPO = 'acme/e2e-demo';
const SECRET_REF = 'vault:model-provider';

interface Recorded {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

interface Double {
  url: string;
  port: number;
  requests: Recorded[];
  close: () => Promise<void>;
}

const PRS_PAGE_1 = [
  { number: 11, title: 'Fix the flaky test', state: 'open', user: { login: 'ada' }, draft: false },
  { number: 12, title: 'Document the egress switch', state: 'open', user: { login: 'maya' }, draft: false },
  { number: 13, title: 'Harden the vault error path', state: 'open', user: { login: 'linus' }, draft: true },
];
const PRS_PAGE_2 = [{ number: 14, title: 'Bump the icon set to 71', state: 'open', user: { login: 'grace' }, draft: false }];

function json(response: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(payload));
}

/** The model answer the plan loop should produce, chosen from the prompt like a
 *  real model would; two deltas so the NDJSON reassembly is exercised too. */
function modelAnswerFor(prompt: string): string {
  if (prompt.includes('delete_everything')) {
    return JSON.stringify({ intentId: 'delete_everything', rationale: 'hallucinated an action' });
  }
  if (prompt.includes('zxqv')) {
    return JSON.stringify({ intentId: 'generic', rationale: 'nothing matched', prose: 'I could not match that to a catalogued action.' });
  }
  return JSON.stringify({
    intentId: 'reviewPr',
    rationale: 'the user asked for a review',
    prose: 'Three PRs are waiting. I read the diffs and ranked the findings.',
  });
}

function ollamaFrames(prompt: string): string {
  const answer = modelAnswerFor(prompt);
  const split = answer.indexOf(',') + 1;
  const first = answer.slice(0, split);
  const rest = answer.slice(split);
  const delta = (content: string) => `${JSON.stringify({ model: MODEL_NAME, message: { role: 'assistant', content }, done: false })}\n`;
  return (
    delta(first) +
    delta(rest) +
    `${JSON.stringify({ model: MODEL_NAME, message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 120, eval_count: 24 })}\n`
  );
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

/** 4770-4779 (the project's spare range), else an ephemeral port. */
async function bind(server: Server, port: number): Promise<number> {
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

async function startDouble(): Promise<Double> {
  const requests: Recorded[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      const body = await readBody(request).catch(() => '');
      const path = request.url ?? '/';
      requests.push({ method: request.method ?? '', path, headers: request.headers, body });
      const url = new URL(path, 'http://127.0.0.1');

      // ---- Ollama shape ---------------------------------------------------
      if (request.method === 'GET' && url.pathname === '/api/tags') {
        json(response, 200, { models: [{ name: MODEL_NAME, model: MODEL_NAME }] });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/chat') {
        const parsed = JSON.parse(body || '{}') as { messages?: { role: string; content: string }[] };
        const user = [...(parsed.messages ?? [])].reverse().find((message) => message.role === 'user');
        response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
        response.end(ollamaFrames(user?.content ?? ''));
        return;
      }

      // ---- GitHub shape ---------------------------------------------------
      if (request.method === 'GET' && /^\/repos\/[^/]+\/[^/]+\/pulls$/.test(url.pathname)) {
        if (url.pathname.includes('missing-repo')) {
          json(response, 404, { message: 'Not Found', documentation_url: 'https://docs.github.com/rest' });
          return;
        }
        const page = url.searchParams.get('page') ?? '1';
        const headers: Record<string, string> = {
          'x-ratelimit-remaining': '4999',
          'x-ratelimit-reset': '1767225600',
          link: `<${double.url}${url.pathname}?${new URLSearchParams({ state: 'open', per_page: '5', page: '2' }).toString()}>; rel="next"`,
        };
        if (page === '2') {
          json(response, 200, PRS_PAGE_2, { 'x-ratelimit-remaining': '4999' });
          return;
        }
        json(response, 200, PRS_PAGE_1, headers);
        return;
      }

      json(response, 404, { message: 'not found' });
    })().catch(() => {
      if (!response.writableEnded) response.destroy();
    });
  });

  let port = 0;
  for (let candidate = 4770; candidate < 4780; candidate += 1) {
    try {
      port = await bind(server, candidate);
      break;
    } catch {
      // occupied; next spare
    }
  }
  if (port === 0) port = await bind(server, 0);

  const double: Double = {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        // undici keeps sockets alive; without this the test worker hangs.
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return double;
}

/* ------------------------------------------------------------- test setup */

let double: Double;

function storageWith(record: Record<string, unknown>): Storage {
  const map = new Map<string, string>([[MODEL_PROVIDER_STORAGE_KEY, JSON.stringify(record)]]);
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  } as Storage;
}

// Read exactly the way the credential-gated files read them, so the assertions
// below prove the wiring rather than a private path.
const env = {
  modelBaseUrl: () => process.env.OMNI_MODEL_BASE_URL ?? '',
  modelKind: () => (process.env.OMNI_MODEL_KIND ?? 'ollama') as 'ollama' | 'openai-compatible',
  modelName: () => process.env.OMNI_MODEL_NAME ?? '',
  modelApiKey: () => process.env.OMNI_MODEL_API_KEY ?? '',
  githubBaseUrl: () => process.env.OMNI_GITHUB_BASE_URL ?? '',
  githubToken: () => process.env.OMNI_GITHUB_TOKEN ?? '',
  githubRepo: () => process.env.OMNI_GITHUB_REPO ?? '',
  githubClientId: () => process.env.OMNI_GITHUB_CLIENT_ID ?? '',
};

const ENV_KEYS = [
  'OMNI_MODEL_BASE_URL',
  'OMNI_MODEL_KIND',
  'OMNI_MODEL_NAME',
  'OMNI_MODEL_API_KEY',
  'OMNI_GITHUB_BASE_URL',
  'OMNI_GITHUB_TOKEN',
  'OMNI_GITHUB_REPO',
  'OMNI_GITHUB_CLIENT_ID',
];

beforeAll(async () => {
  double = await startDouble();
  // The doubles are only reachable on loopback, which is the point: no CI run can
  // accidentally reach a real provider.
  process.env.OMNI_MODEL_BASE_URL = double.url;
  process.env.OMNI_MODEL_KIND = 'ollama';
  process.env.OMNI_MODEL_NAME = MODEL_NAME;
  process.env.OMNI_MODEL_API_KEY = MODEL_KEY;
  process.env.OMNI_GITHUB_BASE_URL = double.url;
  process.env.OMNI_GITHUB_TOKEN = GITHUB_TOKEN;
  process.env.OMNI_GITHUB_REPO = REPO;
  process.env.OMNI_GITHUB_CLIENT_ID = 'Iv1.e2e-mock';
});

afterAll(async () => {
  for (const key of ENV_KEYS) delete process.env[key];
  await double.close();
});

/* ---------------------------------------------------------------- helpers */

async function waitFor<T>(probe: () => T | null | undefined, timeoutMs = 8_000, label = 'condition'): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The store starts model planning fire-and-forget; wait for the task it creates. */
async function planThroughStore(store: OmniStore, prompt: string) {
  store.sendPrompt(prompt, 'agent-ada');
  store.tick(Date.now() + 1_000);
  const task = await waitFor(() => store.state.tasks.find((entry) => entry.prompt === prompt) ?? null, 8_000, `plan for ${prompt}`);
  store.tick(Date.now() + 2_000);
  const plan = store.state.plans[task.planId];
  return { task, plan };
}

function modelFixture() {
  const storage = storageWith({
    kind: env.modelKind(),
    baseUrl: env.modelBaseUrl(),
    model: env.modelName(),
    enabled: true,
    apiKeyRef: SECRET_REF,
  });
  return { storage, configured: loadStoredProvider(storage) };
}

/* ------------------------------------------------------------------ model */

describe('e2e-mock: model seam (Ollama shape)', () => {
  it('wires the e2e environment variables to the loopback double', () => {
    expect(env.modelBaseUrl()).toBe(double.url);
    expect(env.modelKind()).toBe('ollama');
    expect(env.modelName()).toBe(MODEL_NAME);
    expect(env.modelApiKey()).toBe(MODEL_KEY);
    // The credential-gated file's own gate: with these set it would run, not skip.
    expect(Boolean(env.modelBaseUrl() && env.modelName())).toBe(true);
  });

  it('health-checks, streams, and validates the answer against the closed catalogue', async () => {
    requestLedger.clear();
    const transport = new FetchTransport({ configuredBases: [env.modelBaseUrl()] });
    const secrets = new MemorySecretStore();
    await secrets.put(SECRET_REF, env.modelApiKey());
    const { configured } = modelFixture();
    expect(isProviderConfigured(configured)).toBe(true);

    const provider = createModelProvider(toProviderConfig(configured), {
      transport,
      readSecret: (ref) => secrets.get(ref),
    });
    const health = await provider.healthCheck();
    expect(health.ok, health.detail ?? health.errorCode).toBe(true);
    expect(health.latencyMs).toBeGreaterThanOrEqual(0);

    let text = '';
    for await (const chunk of provider.stream({
      messages: [
        { role: 'system', content: 'Answer with JSON only.' },
        { role: 'user', content: 'Please have a look at the open pull requests and leave a review.' },
      ],
      maxTokens: 200,
      temperature: 0,
    })) {
      if (chunk.type === 'text') text += chunk.text;
    }
    const pick = validatePlanPick(text, INTENTS.map((intent) => intent.id), provider.descriptor.id, 0);
    expect(pick.rejectedReason).toBeUndefined();
    expect(pick.intentId).toBe('reviewPr');

    // Bearer auth on the probe, and the key never on a URL or a body.
    const tags = double.requests.find((request) => request.path === '/api/tags');
    expect(tags?.headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    const chat = double.requests.find((request) => request.path === '/api/chat');
    expect(chat?.headers.authorization).toBe(`Bearer ${MODEL_KEY}`);
    expect(chat?.body).not.toContain(MODEL_KEY);
    for (const request of double.requests) expect(request.path).not.toContain(MODEL_KEY);
  });

  it('plans through the store, audits the provider, and keeps the key out of state', async () => {
    requestLedger.clear();
    const transport = new FetchTransport({ configuredBases: [env.modelBaseUrl()] });
    const secrets = new MemorySecretStore();
    await secrets.put(SECRET_REF, env.modelApiKey());
    const { storage } = modelFixture();
    const port = createModelPort({ storage, transport, secrets });
    expect(port.available()).toBe(true);

    const store = new OmniStore({ persist: false, transport, modelPort: port });
    const prompt = 'Please have a look at the open pull requests and leave a review.';
    const { task, plan } = await planThroughStore(store, prompt);
    expect(plan?.chosenBy).toBe('model');
    expect(task.intentId).toBe('reviewPr');
    expect(plan?.prose).toContain('Three PRs');
    expect(store.state.audit.some((event) => event.action === 'model.plan' && event.result === 'success')).toBe(true);
    const answer = store.state.messages.filter((message) => message.role === 'assistant').pop();
    expect(answer?.content).toContain('Three PRs');

    // The whole persisted/rendered surface must not contain the key.
    const surface = JSON.stringify({ audit: store.state.audit, messages: store.state.messages, plans: store.state.plans });
    expect(surface).not.toContain(MODEL_KEY);

    // Egress stayed on the configured exit: one loopback host, nothing else.
    expect(requestLedger.size).toBeGreaterThan(0);
    const hosts = requestLedger.hosts();
    expect(new Set(hosts)).toEqual(new Set([`127.0.0.1:${double.port}`]));
  });

  it('falls back to the deterministic scanner when the model invents an action', async () => {
    requestLedger.clear();
    const transport = new FetchTransport({ configuredBases: [env.modelBaseUrl()] });
    const secrets = new MemorySecretStore();
    await secrets.put(SECRET_REF, env.modelApiKey());
    const { storage } = modelFixture();
    const port = createModelPort({ storage, transport, secrets });

    const store = new OmniStore({ persist: false, transport, modelPort: port });
    const { task, plan } = await planThroughStore(store, 'delete_everything');
    // The catalogue wins: the hallucinated intent is discarded and the scanner decides.
    expect(task.intentId).not.toBe('delete_everything');
    expect(task.intentId).toBe('generic');
    expect(plan?.chosenBy).toBe('scanner');
    const audit = store.state.audit.find((event) => event.action === 'model.plan');
    expect(audit?.result).toBe('failure');
    expect(String(audit?.paramsMasked.rejectedReason)).toBe('unknown-intent');
  });

  it('keeps a nonsense prompt on generic without inventing an action', async () => {
    const transport = new FetchTransport({ configuredBases: [env.modelBaseUrl()] });
    const secrets = new MemorySecretStore();
    await secrets.put(SECRET_REF, env.modelApiKey());
    const { storage } = modelFixture();
    const port = createModelPort({ storage, transport, secrets });
    const store = new OmniStore({ persist: false, transport, modelPort: port });
    const { task } = await planThroughStore(store, 'zxqv plorb wibble');
    expect(task.intentId).toBe('generic');
  });
});

/* ----------------------------------------------------------------- github */

describe('e2e-mock: GitHub connector (REST shape)', () => {
  it('wires the e2e environment variables to the loopback double', () => {
    expect(env.githubBaseUrl()).toBe(double.url);
    expect(env.githubToken()).toBe(GITHUB_TOKEN);
    expect(env.githubRepo()).toBe(REPO);
    expect(env.githubClientId()).toBe('Iv1.e2e-mock');
    const gate = Boolean(env.githubToken() && env.githubRepo());
    expect(gate).toBe(true);
  });

  it('lists pull requests with bearer auth, Link pagination and no token on the wire', async () => {
    requestLedger.clear();
    double.requests.length = 0;
    const transport = new FetchTransport({ configuredBases: [env.githubBaseUrl()] });
    const connector = new GitHubConnector();
    const result = await connector.execute(
      { service: 'github', action: 'pr.list', resource: env.githubRepo(), params: { repo: env.githubRepo(), state: 'open', limit: 5 } },
      { tokenRef: 'vault:e2e', baseUrl: env.githubBaseUrl(), transport, readSecret: async () => env.githubToken() },
    );

    expect(result.ok, result.errorCode).toBe(true);
    expect(Array.isArray(result.data)).toBe(true);
    expect((result.data as unknown[]).length).toBe(4); // 3 + 1 across two pages
    expect(result.summary?.pages).toBe(2);
    expect(result.summary?.rateLimitRemaining).toBe(4999);
    expect(JSON.stringify(result)).not.toContain(env.githubToken());

    const pulls = double.requests.filter((request) => request.path.startsWith(`/repos/${REPO}/pulls`));
    expect(pulls.length).toBe(2); // the second page was really followed
    for (const request of pulls) {
      expect(request.headers.authorization).toBe(`Bearer ${env.githubToken()}`);
      expect(request.headers.accept).toBe('application/vnd.github+json');
      expect(request.headers['x-github-api-version']).toBe('2022-11-28');
      expect(String(request.headers['user-agent'] ?? '')).not.toHaveLength(0);
      expect(request.path).not.toContain(env.githubToken());
      expect(request.body).not.toContain(env.githubToken());
    }
    expect(new Set(requestLedger.hosts())).toEqual(new Set([`127.0.0.1:${double.port}`]));
  });

  it('maps a 404 to a connector code without echoing the token', async () => {
    const transport = new FetchTransport({ configuredBases: [env.githubBaseUrl()] });
    const connector = new GitHubConnector();
    const missingRepo = 'acme/missing-repo';
    const result = await connector.execute(
      { service: 'github', action: 'pr.list', resource: missingRepo, params: { repo: missingRepo } },
      { tokenRef: 'vault:e2e', baseUrl: env.githubBaseUrl(), transport, readSecret: async () => env.githubToken() },
    );
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('CONN_NOT_FOUND');
    expect(JSON.stringify(result)).not.toContain(env.githubToken());
  });

  it('builds the OAuth authorize URL and validates state without any network call', async () => {
    const pkce = await createPkcePair();
    const url = buildAuthorizeUrl({
      clientId: env.githubClientId(),
      redirectUri: 'http://127.0.0.1:4719/oauth/github/callback',
      codeChallenge: pkce.challenge,
      state: 'e2e-state',
      scopes: ['read:user', 'repo'],
    });
    expect(url).toContain('code_challenge_method=S256');
    expect(url).toContain(encodeURIComponent(pkce.challenge));
    const handler = buildCallbackHandler('e2e-state');
    // The handler returns a verdict; it does not throw (the renderer renders the
    // returned object). `tests/e2e-github.test.ts` asserts `.toThrow()` here, which
    // only runs when OMNI_GITHUB_CLIENT_ID is set — reported to the maintainer.
    expect(handler({ code: 'abc', state: 'wrong' })).toMatchObject({ ok: false, code: 'OAUTH_STATE_MISMATCH' });
    expect(handler({ code: 'abc', state: 'e2e-state' })).toMatchObject({ ok: true, code: 'abc' });
  });
});
