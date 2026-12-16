/**
 * Durable audit journal (Electron main helper): a pure-Node append-only JSONL file
 * that mirrors the core hash chain. The tests generate events with the real
 * `appendAuditEvent` / `chainHash` / `canonicalJson` from core and feed them to the
 * CJS module, so any divergence in canonicalization or hashing fails here.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appendAuditEvent,
  chainHash as coreChainHash,
  GENESIS_HASH,
  verifyAuditChain,
} from '../src/core/security/audit';
import { canonicalJson as coreCanonicalJson } from '../src/core/lib/hash';
import type { AuditEvent } from '../src/core/types';
import {
  createAuditJournalPort,
  loadAuditJournal,
  MAX_PENDING_APPENDS,
  type AuditAppendResult,
  type AuditJournalAdopter,
  type AuditJournalLoadResult,
  type AuditReadResult,
} from '../src/app/audit-journal';

interface JournalVerdict {
  ok: boolean;
  checked: number;
  brokenAtSeq?: number;
  reason?: string;
  line?: number;
}

type AppendResult =
  | { ok: true; appended: boolean; count: number; lastSeq: number }
  | { ok: false; code: string };

type ReadResult =
  | { ok: true; events: AuditEvent[]; verdict: JournalVerdict }
  | { ok: false; code: string };

interface JournalStatus {
  ok: boolean;
  exists?: boolean;
  count?: number;
  lastSeq?: number;
  lastHash?: string;
  verdict?: JournalVerdict;
  code?: string;
}

interface AuditJournal {
  appendEvent(event: unknown): AppendResult;
  readAll(): ReadResult;
  status(): JournalStatus;
  maxLineBytes: number;
  maxEvents: number;
}

interface AuditJournalOptions {
  maxLineBytes?: number;
  maxEvents?: number;
  maxReadBytes?: number;
}

const journalModule = require('../electron/audit-journal.cjs') as {
  createAuditJournal: (filePath: string, options?: AuditJournalOptions) => AuditJournal;
  canonicalJson: (value: unknown) => string;
  chainHash: (seq: number, prevHash: string, payload: AuditEvent) => string;
  sha256Hex: (input: string) => string;
  validateEventShape: (event: unknown) => string | null;
  GENESIS_HASH: string;
};

const createAuditJournal = journalModule.createAuditJournal;
const cjsCanonicalJson = journalModule.canonicalJson;
const cjsChainHash = journalModule.chainHash;
const cjsSha256Hex = journalModule.sha256Hex;
const cjsValidateEventShape = journalModule.validateEventShape;

/* ------------------------------------------------------------------ helpers */

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'omni-audit-journal-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function eventAt(chain: readonly AuditEvent[], index: number): AuditEvent {
  const event = chain[index];
  if (!event) throw new Error(`missing event at ${index}`);
  return event;
}

/** Build `count` valid events with the real core generator, on top of `start`. */
function makeChain(count: number, start: readonly AuditEvent[] = []): AuditEvent[] {
  const chain = [...start];
  for (let i = 0; i < count; i += 1) {
    const n = chain.length + 1;
    chain.push(
      appendAuditEvent(chain, {
        actor: 'you',
        agent: 'user',
        action: `test.action.${n}`,
        resource: `res-${n}`,
        params: {
          index: n,
          nested: { zeta: [1, 'two', { deep: true, nil: null }], alpha: 'a"b\\c\nline' },
          unicode: `任务-${n}-🚀-é`,
          ...(n % 2 === 0 ? { token: `secret-${n}` } : {}),
        },
        result: n % 4 === 0 ? 'failure' : 'success',
        ts: 1_700_000_000_000 + n,
        ...(n % 3 === 0 ? { taskId: `task-${n}`, stepId: `step-${n}` } : {}),
        ...(n % 4 === 0 ? { errorCode: 'E_TEST' } : {}),
      }),
    );
  }
  return chain;
}

/** Recompute id + hash after patching an event, so only the intended check fails. */
function reseal(event: AuditEvent, patch: Partial<AuditEvent> = {}): AuditEvent {
  const next: AuditEvent = { ...event, ...patch };
  next.id = `aud-${String(next.seq).padStart(6, '0')}`;
  next.hash = coreChainHash(next.seq, next.prevHash, next);
  return next;
}

function writeJournal(file: string, events: readonly AuditEvent[], trailingNewline = true): void {
  const body = events.map((event) => JSON.stringify(event)).join('\n');
  writeFileSync(file, events.length === 0 ? '' : trailingNewline ? `${body}\n` : body, 'utf8');
}

function appendOk(journal: AuditJournal, event: unknown): { appended: boolean; count: number; lastSeq: number } {
  const result = journal.appendEvent(event);
  if (!result.ok) throw new Error(`expected append ok, got ${result.code}`);
  return result;
}

function readOk(journal: AuditJournal): { events: AuditEvent[]; verdict: JournalVerdict } {
  const result = journal.readAll();
  if (!result.ok) throw new Error(`expected read ok, got ${result.code}`);
  return result;
}

function expectCode(result: AppendResult, code: string): void {
  expect(result).toEqual({ ok: false, code });
}

/* -------------------------------------------------------------------- tests */

describe('shape/hash parity with core', () => {
  it('canonicalJson and sha256Hex match core byte for byte', () => {
    const samples: unknown[] = [
      null,
      true,
      false,
      0,
      -0,
      1,
      -1,
      1.5,
      1e21,
      1e-7,
      '',
      'plain',
      'quote" slash\\ newline\n tab\t',
      '任务🚀é',
      [1, 'two', null, true, { b: 2, a: 1 }],
      { b: [3, { z: 1, y: 2 }], a: 'x', c: { d: null } },
      { z: 'é', a: '🚀', '': 'empty-key' },
      { a: undefined, b: 1 },
      [undefined, 1],
      undefined,
    ];
    for (const sample of samples) {
      expect(cjsCanonicalJson(sample)).toBe(coreCanonicalJson(sample));
      expect(cjsSha256Hex(String(cjsCanonicalJson(sample)))).toBe(
        createHash('sha256').update(String(coreCanonicalJson(sample)), 'utf8').digest('hex'),
      );
    }
    expect(cjsSha256Hex('任务🚀')).toBe(createHash('sha256').update('任务🚀', 'utf8').digest('hex'));
    expect(journalModule.GENESIS_HASH).toBe(GENESIS_HASH);
  });

  it('chainHash matches core for generated events, including optional fields', () => {
    const chain = makeChain(6);
    for (const event of chain) {
      expect(cjsValidateEventShape(event)).toBeNull();
      expect(cjsChainHash(event.seq, event.prevHash, event)).toBe(coreChainHash(event.seq, event.prevHash, event));
      expect(cjsChainHash(event.seq, event.prevHash, event)).toBe(event.hash);
    }
    // An event with explicit `undefined` optional fields hashes like the persisted form.
    const explicitUndefined = appendAuditEvent([], {
      actor: 'you',
      agent: 'user',
      action: 'test.optional',
      resource: 'res',
      params: { a: 1 },
      result: 'success',
      ts: 5,
      taskId: undefined,
      stepId: undefined,
      errorCode: undefined,
    });
    expect(cjsValidateEventShape(explicitUndefined)).toBeNull();
    expect(cjsChainHash(explicitUndefined.seq, explicitUndefined.prevHash, explicitUndefined)).toBe(
      explicitUndefined.hash,
    );
  });

  it('accepts tricky nested/unicode/masked params built by core and round-trips them', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const journal = createAuditJournal(file);
    const tricky = appendAuditEvent([], {
      actor: 'you',
      agent: 'user',
      action: 'test.tricky',
      resource: 'r',
      params: {
        z: { b: [1, 2, { c: 'x', a: 'y' }], a: 'é' },
        a: 'line\nbreak "quote" \\ slash',
        token: 'do-not-store-this',
        ключ: '值🎯',
        n: 1.25,
      },
      result: 'pending',
      ts: 1,
      taskId: 't',
      stepId: 's',
      errorCode: 'E_NONE',
    });
    expect(tricky.paramsMasked.token).toMatch(/^redacted:/);
    expect(appendOk(journal, tricky)).toEqual({ ok: true, appended: true, count: 1, lastSeq: 1 });
    const read = readOk(journal);
    expect(read.events).toEqual([tricky]);
    expect(read.verdict).toEqual({ ok: true, checked: 1 });
    expect(verifyAuditChain(read.events)).toEqual({ ok: true, checked: 1 });
    expect(readFileSync(file, 'utf8')).not.toContain('do-not-store-this');
  });
});

describe('append and read round-trip', () => {
  it('creates missing directories, appends one line per event and verifies the chain', () => {
    const file = path.join(tempDir(), 'nested', 'profile', 'audit.jsonl');
    const chain = makeChain(4);
    const journal = createAuditJournal(file);

    expect(existsSync(file)).toBe(false);
    for (let i = 0; i < chain.length; i += 1) {
      expect(appendOk(journal, eventAt(chain, i))).toEqual({
        ok: true,
        appended: true,
        count: i + 1,
        lastSeq: i + 1,
      });
    }

    const text = readFileSync(file, 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    const lines = text.slice(0, -1).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines.map((line) => JSON.parse(line) as AuditEvent)).toEqual(chain);

    const read = readOk(journal);
    expect(read.events).toEqual(chain);
    expect(read.verdict).toEqual({ ok: true, checked: 4 });
    expect(verifyAuditChain(read.events)).toEqual({ ok: true, checked: 4 });
  });

  it('persists across instances and detects another instance appends', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const first = makeChain(2);
    const journalA = createAuditJournal(file);
    appendOk(journalA, eventAt(first, 0));
    appendOk(journalA, eventAt(first, 1));

    const reopened = createAuditJournal(file);
    expect(readOk(reopened).events).toEqual(first);

    const third = appendAuditEvent(first, {
      actor: 'you',
      agent: 'user',
      action: 'test.third',
      resource: 'res-3',
      params: { index: 3 },
      result: 'success',
      ts: 1_700_000_000_003,
    });
    expect(appendOk(reopened, third)).toEqual({ ok: true, appended: true, count: 3, lastSeq: 3 });

    // journalA's cache is stale but its size/mtime check reloads before deciding.
    const fourth = appendAuditEvent([...first, third], {
      actor: 'you',
      agent: 'user',
      action: 'test.fourth',
      resource: 'res-4',
      params: { index: 4 },
      result: 'success',
      ts: 1_700_000_000_004,
    });
    expect(appendOk(journalA, fourth)).toEqual({ ok: true, appended: true, count: 4, lastSeq: 4 });
    expect(readOk(reopened).events).toEqual([...first, third, fourth]);
    expect(readOk(journalA).events).toEqual([...first, third, fourth]);

    // A retry of an event another instance already persisted is idempotent.
    expect(appendOk(journalA, third)).toEqual({ ok: true, appended: false, count: 4, lastSeq: 4 });
  });

  it('status reports bounded summary and missing file state', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const journal = createAuditJournal(file);
    expect(journal.status()).toEqual({
      ok: true,
      exists: false,
      count: 0,
      lastSeq: 0,
      lastHash: GENESIS_HASH,
      verdict: { ok: true, checked: 0 },
    });
    const chain = makeChain(2);
    appendOk(journal, eventAt(chain, 0));
    appendOk(journal, eventAt(chain, 1));
    expect(journal.status()).toEqual({
      ok: true,
      exists: true,
      count: 2,
      lastSeq: 2,
      lastHash: eventAt(chain, 1).hash,
      verdict: { ok: true, checked: 2 },
    });
  });

  it('validates its own options and rejects an empty path', () => {
    expect(() => createAuditJournal('')).toThrow(TypeError);
    const file = path.join(tempDir(), 'audit.jsonl');
    expect(() => createAuditJournal(file, { maxLineBytes: 0 })).toThrow(TypeError);
    expect(() => createAuditJournal(file, { maxEvents: 1.5 })).toThrow(TypeError);
    expect(() => createAuditJournal(file, { maxReadBytes: -1 })).toThrow(TypeError);
  });
});

describe('idempotent retries and chain rejection', () => {
  it('accepts an identical seq+hash retry without touching the file', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(3);
    const journal = createAuditJournal(file);
    for (const event of chain) appendOk(journal, event);
    const before = readFileSync(file, 'utf8');

    expect(appendOk(journal, eventAt(chain, 0))).toEqual({ ok: true, appended: false, count: 3, lastSeq: 3 });
    expect(appendOk(journal, eventAt(chain, 2))).toEqual({ ok: true, appended: false, count: 3, lastSeq: 3 });
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(readOk(journal).events).toEqual(chain);
  });

  it('rejects a duplicate seq with different content, leaving the file unchanged', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(2);
    const journal = createAuditJournal(file);
    appendOk(journal, eventAt(chain, 0));
    appendOk(journal, eventAt(chain, 1));
    const before = readFileSync(file, 'utf8');

    const conflicting = reseal(eventAt(chain, 1), { action: 'test.replaced' });
    expect(conflicting.hash).not.toBe(eventAt(chain, 1).hash);
    expectCode(journal.appendEvent(conflicting), 'AUDIT_JOURNAL_CHAIN_MISMATCH');
    // Same hash claim as the stored line but different body: hash recomputation fails.
    expectCode(
      journal.appendEvent({ ...eventAt(chain, 1), action: 'test.replaced' }),
      'AUDIT_JOURNAL_CHAIN_MISMATCH',
    );
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('requires seq=1 with the genesis prevHash on an empty journal', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(2);
    const journal = createAuditJournal(file);

    expectCode(journal.appendEvent(eventAt(chain, 1)), 'AUDIT_JOURNAL_CHAIN_MISMATCH');
    expectCode(journal.appendEvent(reseal(eventAt(chain, 0), { prevHash: '1'.repeat(64) })), 'AUDIT_JOURNAL_CHAIN_MISMATCH');
    expect(existsSync(file)).toBe(false);

    expect(appendOk(journal, eventAt(chain, 0)).appended).toBe(true);
    const before = readFileSync(file, 'utf8');
    // Skipping seq 2 (seq 3 on top of seq 1) is a sequence gap.
    expectCode(journal.appendEvent(reseal(eventAt(chain, 1), { seq: 3 })), 'AUDIT_JOURNAL_CHAIN_MISMATCH');
    // Correct seq but a prevHash that does not match the last hash.
    expectCode(journal.appendEvent(reseal(eventAt(chain, 1), { prevHash: GENESIS_HASH })), 'AUDIT_JOURNAL_CHAIN_MISMATCH');
    // Valid hash over tampered bytes is still a broken link.
    expectCode(journal.appendEvent(reseal(eventAt(chain, 1), { prevHash: '2'.repeat(64) })), 'AUDIT_JOURNAL_CHAIN_MISMATCH');
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(readOk(journal).events).toEqual([eventAt(chain, 0)]);
  });

  it('rejects forged hashes and tampered params anywhere in the event', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(2);
    const journal = createAuditJournal(file);
    appendOk(journal, eventAt(chain, 0));
    const before = readFileSync(file, 'utf8');

    expectCode(journal.appendEvent({ ...eventAt(chain, 0), hash: 'f'.repeat(64) }), 'AUDIT_JOURNAL_CHAIN_MISMATCH');
    expectCode(
      journal.appendEvent({ ...eventAt(chain, 1), paramsMasked: { index: 999 } }),
      'AUDIT_JOURNAL_CHAIN_MISMATCH',
    );
    expectCode(
      journal.appendEvent({ ...eventAt(chain, 1), actor: 'somebody-else' }),
      'AUDIT_JOURNAL_CHAIN_MISMATCH',
    );
    expectCode(journal.appendEvent({ ...eventAt(chain, 1), ts: 1 }), 'AUDIT_JOURNAL_CHAIN_MISMATCH');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('rejects malformed event shapes without creating or changing the file', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const journal = createAuditJournal(file);
    const valid = eventAt(makeChain(1), 0);

    const cyclic: Record<string, unknown> = { ok: 'x' };
    cyclic.self = cyclic;
    const sparse: unknown[] = [];
    sparse[1] = 'x';
    const badInputs: unknown[] = [
      null,
      undefined,
      42,
      'event',
      [],
      {},
      { ...valid, seq: 0 },
      { ...valid, seq: 1.5 },
      { ...valid, seq: '1' },
      { ...valid, seq: Number.NaN },
      { ...valid, id: 'aud-999999' },
      { ...valid, prevHash: 'A'.repeat(64) },
      { ...valid, hash: 'abc' },
      { ...valid, result: 'ok' },
      { ...valid, actor: 1 },
      { ...valid, ts: Number.NaN },
      { ...valid, ts: Number.POSITIVE_INFINITY },
      { ...valid, paramsMasked: [] },
      { ...valid, paramsMasked: null },
      { ...valid, paramsMasked: { nested: { bad: Number.NaN } } },
      { ...valid, paramsMasked: { when: new Date() } },
      { ...valid, paramsMasked: { fn: () => 1 } },
      { ...valid, paramsMasked: { cyclic } },
      { ...valid, paramsMasked: { sparse } },
      { ...valid, taskId: 7 },
      // Extra fields are not covered by the hash, so they are never accepted.
      { ...valid, path: '/etc/passwd' },
    ];
    for (const [index, input] of badInputs.entries()) {
      expect(journal.appendEvent(input), `badInputs[${index}]`).toEqual({
        ok: false,
        code: 'AUDIT_JOURNAL_INVALID',
      });
    }
    expect(existsSync(file)).toBe(false);
  });
});

describe('bounds', () => {
  it('rejects a line over maxLineBytes and flags oversized stored lines', () => {
    const dir = tempDir();
    const file = path.join(dir, 'audit.jsonl');
    const first = eventAt(makeChain(1), 0);
    const second = appendAuditEvent([first], {
      actor: 'you',
      agent: 'user',
      action: 'test.large',
      resource: 'res-2',
      params: { blob: 'x'.repeat(2000) },
      result: 'success',
      ts: 1_700_000_000_002,
    });
    const firstBytes = Buffer.byteLength(JSON.stringify(first), 'utf8');
    const secondBytes = Buffer.byteLength(JSON.stringify(second), 'utf8');
    expect(secondBytes).toBeGreaterThan(firstBytes);

    const tooSmall = createAuditJournal(file, { maxLineBytes: firstBytes - 1 });
    expectCode(tooSmall.appendEvent(first), 'AUDIT_JOURNAL_INVALID');
    expect(existsSync(file)).toBe(false);

    // The boundary itself is allowed: maxLineBytes counts the JSON text, not the newline.
    const exact = createAuditJournal(file, { maxLineBytes: firstBytes });
    expect(appendOk(exact, first)).toEqual({ ok: true, appended: true, count: 1, lastSeq: 1 });
    expectCode(exact.appendEvent(second), 'AUDIT_JOURNAL_INVALID');
    expect(readOk(exact).events).toEqual([first]);

    // A stored oversized line fails verification and reports its line number.
    writeJournal(file, [first, second]);
    const limited = createAuditJournal(file, { maxLineBytes: firstBytes });
    const read = readOk(limited);
    expect(read.events).toEqual([first]);
    expect(read.verdict).toEqual({
      ok: false,
      checked: 1,
      reason: 'line-too-large',
      line: 2,
    });
    const next = appendAuditEvent([first, second], {
      actor: 'you',
      agent: 'user',
      action: 'test.next',
      resource: 'res-3',
      params: { index: 3 },
      result: 'success',
      ts: 1_700_000_000_003,
    });
    expectCode(limited.appendEvent(next), 'AUDIT_JOURNAL_INVALID');
  });

  it('enforces maxEvents and reports an already-full stored journal', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(4);
    const journal = createAuditJournal(file, { maxEvents: 2 });
    appendOk(journal, eventAt(chain, 0));
    appendOk(journal, eventAt(chain, 1));
    const before = readFileSync(file, 'utf8');

    expectCode(journal.appendEvent(eventAt(chain, 2)), 'AUDIT_JOURNAL_FULL');
    expect(readFileSync(file, 'utf8')).toBe(before);
    // A retry of an already-persisted event still succeeds when the journal is full.
    expect(appendOk(journal, eventAt(chain, 0))).toEqual({ ok: true, appended: false, count: 2, lastSeq: 2 });
    expect(readOk(journal).verdict).toEqual({ ok: true, checked: 2 });

    // A file with more lines than the configured maximum reports the prefix.
    const fullFile = path.join(tempDir(), 'full.jsonl');
    writeJournal(fullFile, [eventAt(chain, 0), eventAt(chain, 1), eventAt(chain, 2)]);
    const limited = createAuditJournal(fullFile, { maxEvents: 2 });
    const read = readOk(limited);
    expect(read.events).toEqual([eventAt(chain, 0), eventAt(chain, 1)]);
    expect(read.verdict).toEqual({
      ok: false,
      checked: 2,
      brokenAtSeq: 3,
      reason: 'too-many-events',
      line: 3,
    });
    expectCode(limited.appendEvent(eventAt(chain, 3)), 'AUDIT_JOURNAL_FULL');
    const expectedFull = [eventAt(chain, 0), eventAt(chain, 1), eventAt(chain, 2)]
      .map((event) => `${JSON.stringify(event)}\n`)
      .join('');
    expect(readFileSync(fullFile, 'utf8')).toBe(expectedFull);
  });

  it('refuses to read or append beyond maxReadBytes', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(2);
    writeJournal(file, chain);
    const tiny = createAuditJournal(file, { maxReadBytes: 10 });
    expect(tiny.readAll()).toEqual({ ok: false, code: 'AUDIT_JOURNAL_IO' });
    expect(tiny.status()).toEqual({ ok: false, code: 'AUDIT_JOURNAL_IO' });
    expectCode(tiny.appendEvent(eventAt(makeChain(1, chain), 2)), 'AUDIT_JOURNAL_IO');
  });
});

describe('readAll verdicts on corrupt files', () => {
  it('reports a malformed interior line and returns only the verified prefix', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(3);
    const text = `${JSON.stringify(eventAt(chain, 0))}\nnot-json\n${JSON.stringify(eventAt(chain, 1))}\n`;
    writeFileSync(file, text, 'utf8');
    const journal = createAuditJournal(file);

    const read = readOk(journal);
    expect(read.events).toEqual([eventAt(chain, 0)]);
    expect(read.verdict).toEqual({ ok: false, checked: 1, reason: 'malformed-line', line: 2 });
    // The journal is left byte-for-byte intact and further appends are refused.
    expectCode(journal.appendEvent(eventAt(chain, 2)), 'AUDIT_JOURNAL_INVALID');
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('treats an empty line as malformed', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(2);
    const text = `${JSON.stringify(eventAt(chain, 0))}\n\n${JSON.stringify(eventAt(chain, 1))}\n`;
    writeFileSync(file, text, 'utf8');
    const journal = createAuditJournal(file);
    const read = readOk(journal);
    expect(read.events).toEqual([eventAt(chain, 0)]);
    expect(read.verdict).toEqual({ ok: false, checked: 1, reason: 'malformed-line', line: 2 });
    expectCode(journal.appendEvent(eventAt(chain, 1)), 'AUDIT_JOURNAL_INVALID');
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('reports a truncated final line as partial-line and does not trust it', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(2);
    // No trailing newline: a crash could have interrupted this line even if it parses.
    writeJournal(file, [eventAt(chain, 0), eventAt(chain, 1)], false);
    const text = readFileSync(file, 'utf8');
    const journal = createAuditJournal(file);

    const read = readOk(journal);
    expect(read.events).toEqual([eventAt(chain, 0)]);
    expect(read.verdict).toEqual({ ok: false, checked: 1, reason: 'partial-line', line: 2 });
    // Even a retry of the event sitting in the untrusted final line is refused.
    expectCode(journal.appendEvent(eventAt(chain, 1)), 'AUDIT_JOURNAL_INVALID');
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('reports an invalid event shape with line info', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const first = eventAt(makeChain(1), 0);
    writeFileSync(file, `${JSON.stringify({ ...first, extra: 'not-covered-by-hash' })}\n`, 'utf8');
    const journal = createAuditJournal(file);
    const read = readOk(journal);
    expect(read.events).toEqual([]);
    expect(read.verdict).toEqual({
      ok: false,
      checked: 0,
      brokenAtSeq: 1,
      reason: 'invalid-event',
      line: 1,
    });
    expectCode(journal.appendEvent(first), 'AUDIT_JOURNAL_INVALID');
  });

  it('reports tampered params as a hash mismatch at the right seq', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    const chain = makeChain(3);
    const second = eventAt(chain, 1);
    const tampered: AuditEvent = { ...second, paramsMasked: { ...second.paramsMasked, index: 999 } };
    const text = `${JSON.stringify(eventAt(chain, 0))}\n${JSON.stringify(tampered)}\n${JSON.stringify(eventAt(chain, 2))}\n`;
    writeFileSync(file, text, 'utf8');
    const journal = createAuditJournal(file);

    const read = readOk(journal);
    expect(read.events).toEqual([eventAt(chain, 0)]);
    expect(read.verdict).toEqual({
      ok: false,
      checked: 1,
      brokenAtSeq: 2,
      reason: 'hash-mismatch',
      line: 2,
    });
    // Refuses to extend a broken chain, and leaves the evidence untouched.
    expectCode(journal.appendEvent(eventAt(chain, 2)), 'AUDIT_JOURNAL_CHAIN_MISMATCH');
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('distinguishes a sequence gap from a prevHash mismatch', () => {
    const dir = tempDir();
    const chain = makeChain(3);

    const gapFile = path.join(dir, 'gap.jsonl');
    writeJournal(gapFile, [eventAt(chain, 0), eventAt(chain, 2)]);
    const gap = readOk(createAuditJournal(gapFile));
    expect(gap.events).toEqual([eventAt(chain, 0)]);
    expect(gap.verdict).toEqual({
      ok: false,
      checked: 1,
      brokenAtSeq: 3,
      reason: 'sequence-gap',
      line: 2,
    });

    const prevFile = path.join(dir, 'prev.jsonl');
    writeJournal(prevFile, [eventAt(chain, 0), reseal(eventAt(chain, 1), { prevHash: '3'.repeat(64) })]);
    const prev = readOk(createAuditJournal(prevFile));
    expect(prev.events).toEqual([eventAt(chain, 0)]);
    expect(prev.verdict).toEqual({
      ok: false,
      checked: 1,
      brokenAtSeq: 2,
      reason: 'prev-mismatch',
      line: 2,
    });
  });

  it('treats an empty journal as valid and never crashes', () => {
    const file = path.join(tempDir(), 'audit.jsonl');
    writeFileSync(file, '', 'utf8');
    const journal = createAuditJournal(file);
    expect(journal.readAll()).toEqual({ ok: true, events: [], verdict: { ok: true, checked: 0 } });
    expect(journal.status()).toEqual({
      ok: true,
      exists: true,
      count: 0,
      lastSeq: 0,
      lastHash: GENESIS_HASH,
      verdict: { ok: true, checked: 0 },
    });
  });
});

describe('renderer audit journal port', () => {
  async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 100 && !check(); i += 1) await Promise.resolve();
    if (!check()) throw new Error('condition was not reached');
  }

  it('is undefined without the desktop auditAppend (browser preview stays localStorage-only)', () => {
    expect(createAuditJournalPort(undefined)).toBeUndefined();
    expect(createAuditJournalPort(null)).toBeUndefined();
    expect(createAuditJournalPort({ auditRead: async () => ({ ok: true, events: [] }) })).toBeUndefined();
    expect(createAuditJournalPort({ auditAppend: 'not-a-function' as unknown as () => Promise<AuditAppendResult> })).toBeUndefined();
  });

  it('serializes appends one in flight, in order, and counts confirmed/duplicate writes', async () => {
    const calls: AuditEvent[] = [];
    const resolvers: Array<() => void> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const port = createAuditJournalPort({
      auditAppend: async (event) => {
        const typed = event as AuditEvent;
        calls.push(typed);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => resolvers.push(resolve));
        inFlight -= 1;
        if (typed.seq === 2) return { ok: true, appended: false, count: 2, lastSeq: 2 };
        return { ok: true, appended: true, count: typed.seq, lastSeq: typed.seq };
      },
    });
    if (!port) throw new Error('port missing');
    const chain = makeChain(3);
    port.append(eventAt(chain, 0));
    port.append(eventAt(chain, 1));
    port.append(eventAt(chain, 2));

    expect(calls).toHaveLength(1);
    expect(port.diagnostics.queued).toBe(2);
    await until(() => resolvers.length === 1);
    resolvers.shift()?.();
    await until(() => calls.length === 2);
    expect(resolvers).toHaveLength(1);
    resolvers.shift()?.();
    await until(() => calls.length === 3);
    expect(resolvers).toHaveLength(1);
    resolvers.shift()?.();
    await port.whenIdle();

    expect(calls).toEqual(chain);
    expect(maxInFlight).toBe(1);
    expect(port.diagnostics).toEqual({ sent: 2, duplicates: 1, failed: 0, queued: 0 });
  });

  it('counts transport failures and rejected appends without throwing or stopping the queue', async () => {
    const outcomes: Array<AuditAppendResult | Error> = [
      new Error('ipc gone'),
      { ok: false, code: 'AUDIT_JOURNAL_CHAIN_MISMATCH' },
      { ok: true, appended: true, count: 1, lastSeq: 1 },
    ];
    let index = 0;
    const port = createAuditJournalPort({
      auditAppend: async () => {
        const next = outcomes[index];
        index += 1;
        if (!next) throw new Error('unexpected extra call');
        if (next instanceof Error) throw next;
        return next;
      },
    });
    if (!port) throw new Error('port missing');
    const chain = makeChain(3);
    for (const event of chain) port.append(event);
    await port.whenIdle();
    expect(port.diagnostics).toEqual({
      sent: 1,
      duplicates: 0,
      failed: 2,
      queued: 0,
      lastError: 'AUDIT_JOURNAL_CHAIN_MISMATCH',
    });
  });

  it('sheds new events past the pending bound and records it', () => {
    // Never resolves: the first event stays in flight and the queue fills behind it.
    const port = createAuditJournalPort({ auditAppend: () => new Promise<AuditAppendResult>(() => undefined) });
    if (!port) throw new Error('port missing');
    const event = eventAt(makeChain(1), 0);
    // One event is in flight, MAX_PENDING_APPENDS fill the queue, the next is shed.
    for (let i = 0; i < MAX_PENDING_APPENDS + 2; i += 1) port.append(event);
    expect(port.diagnostics.failed).toBe(1);
    expect(port.diagnostics.lastError).toBe('AUDIT_JOURNAL_BACKLOG');
    expect(port.diagnostics.queued).toBe(MAX_PENDING_APPENDS);
  });
});

describe('renderer boot reconciliation (loadAuditJournal)', () => {
  function fakeStore(outcome: { adopted: boolean; reason: 'adopted' | 'same' | 'local-ahead' | 'conflict' | 'invalid' | 'empty' } = { adopted: true, reason: 'adopted' }) {
    const calls: AuditEvent[][] = [];
    const store: AuditJournalAdopter = {
      adoptAuditJournal(events) {
        calls.push(events);
        return outcome;
      },
    };
    return { store, calls };
  }

  it('is a no-op when the bridge or auditRead is missing', async () => {
    const { store, calls } = fakeStore();
    expect(await loadAuditJournal(undefined, store)).toEqual({ ok: false, adopted: false, reason: 'unavailable' });
    expect(await loadAuditJournal({ auditAppend: async () => ({ ok: true, appended: true, count: 1, lastSeq: 1 }) }, store)).toEqual({
      ok: false,
      adopted: false,
      reason: 'unavailable',
    });
    expect(calls).toHaveLength(0);
  });

  it('adopts verified journal events and reports the store outcome', async () => {
    const chain = makeChain(2);
    const { store, calls } = fakeStore();
    const result = await loadAuditJournal({ auditRead: async () => ({ ok: true, events: chain, verdict: { ok: true, checked: 2 } }) }, store);
    expect(result).toEqual({ ok: true, adopted: true, reason: 'adopted', adoptedCount: 2 });
    expect(calls).toEqual([chain]);
  });

  it('lets the store keep a longer/divergent local chain', async () => {
    const chain = makeChain(1);
    const { store, calls } = fakeStore({ adopted: false, reason: 'local-ahead' });
    const result = await loadAuditJournal({ auditRead: async () => ({ ok: true, events: chain, verdict: { ok: true, checked: 1 } }) }, store);
    expect(result).toEqual({ ok: true, adopted: false, reason: 'local-ahead' });
    expect(calls).toEqual([chain]);
  });

  it('never adopts an empty journal, a corrupt verdict, or malformed events', async () => {
    const chain = makeChain(2);
    const empty = fakeStore();
    expect(await loadAuditJournal({ auditRead: async () => ({ ok: true, events: [], verdict: { ok: true, checked: 0 } }) }, empty.store)).toEqual({
      ok: true,
      adopted: false,
      reason: 'empty',
    });
    expect(empty.calls).toHaveLength(0);

    const corrupt = fakeStore();
    const corruptResult = await loadAuditJournal(
      {
        auditRead: async () => ({
          ok: true,
          events: [eventAt(chain, 0)],
          verdict: { ok: false, checked: 1, reason: 'hash-mismatch', line: 2 },
        }),
      },
      corrupt.store,
    );
    expect(corruptResult).toEqual({ ok: false, adopted: false, reason: 'invalid', error: 'hash-mismatch' });
    expect(corrupt.calls).toHaveLength(0);

    const malformed = fakeStore();
    const malformedResult = await loadAuditJournal(
      { auditRead: async () => ({ ok: true, events: [null] as unknown as AuditEvent[] }) },
      malformed.store,
    );
    expect(malformedResult).toEqual({ ok: false, adopted: false, reason: 'invalid', error: 'malformed-events' });
    expect(malformed.calls).toHaveLength(0);
  });

  it('handles read errors and store failures without throwing', async () => {
    const { store, calls } = fakeStore();
    const thrown = await loadAuditJournal(
      {
        auditRead: async () => {
          throw new Error('renderer gone');
        },
      },
      store,
    );
    expect(thrown).toEqual({ ok: false, adopted: false, reason: 'read-error', error: 'AUDIT_JOURNAL_IO' });

    const refused: AuditReadResult = { ok: false, code: 'AUDIT_JOURNAL_FORBIDDEN' };
    const denied = await loadAuditJournal({ auditRead: async () => refused }, store);
    expect(denied).toEqual({ ok: false, adopted: false, reason: 'read-error', error: 'AUDIT_JOURNAL_FORBIDDEN' });

    const throwingStore: AuditJournalAdopter = {
      adoptAuditJournal() {
        throw new Error('bad store');
      },
    };
    const chain = makeChain(1);
    const failed = await loadAuditJournal(
      { auditRead: async () => ({ ok: true, events: chain, verdict: { ok: true, checked: 1 } }) },
      throwingStore,
    );
    expect(failed).toEqual({ ok: false, adopted: false, reason: 'error', error: 'adopt-failed' });
    expect(calls).toHaveLength(0);
  });

  it('frames the result type as bounded', () => {
    const result: AuditJournalLoadResult = { ok: false, adopted: false, reason: 'read-error', error: 'AUDIT_JOURNAL_IO' };
    expect(Object.keys(result).sort()).toEqual(['adopted', 'error', 'ok', 'reason']);
  });
});

describe('I/O failures are structured', () => {
  it('returns AUDIT_JOURNAL_IO when the target path is a directory', () => {
    const dir = tempDir();
    const journal = createAuditJournal(dir);
    expect(journal.readAll()).toEqual({ ok: false, code: 'AUDIT_JOURNAL_IO' });
    expect(journal.status()).toEqual({ ok: false, code: 'AUDIT_JOURNAL_IO' });
    expectCode(journal.appendEvent(eventAt(makeChain(1), 0)), 'AUDIT_JOURNAL_IO');
  });

  it('returns AUDIT_JOURNAL_IO when a parent path component is a file', () => {
    const dir = tempDir();
    const blocker = path.join(dir, 'blocker');
    writeFileSync(blocker, 'not a directory', 'utf8');
    const journal = createAuditJournal(path.join(blocker, 'audit.jsonl'));
    expect(journal.readAll()).toEqual({ ok: false, code: 'AUDIT_JOURNAL_IO' });
    expectCode(journal.appendEvent(eventAt(makeChain(1), 0)), 'AUDIT_JOURNAL_IO');
  });
});
