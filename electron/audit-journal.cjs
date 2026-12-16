/**
 * Durable append-only audit journal (Electron main process, pure Node).
 *
 * The renderer's localStorage audit log is the default and remains authoritative for
 * policy. This module adds a second, crash-safe copy on disk: one `AuditEvent` JSON
 * object per line, UTF-8, append-only, hash-chained exactly as `src/core/security/audit.ts`
 * defines it. It is deliberately free of Electron imports so the tests can exercise it
 * against the real core code without a display.
 *
 * Trust boundary: the journal is written by the renderer through IPC, so every event
 * is re-validated here (shape, hash, sequence, previous hash) before a byte reaches
 * the file. `paramsMasked` is already masked by the store before it gets here; this
 * module never sees raw parameters and never logs event contents.
 *
 * Failure policy: a corrupt, unreadable or oversized journal is never reset or
 * truncated. `appendEvent` returns a structured error and leaves the file untouched;
 * `readAll` reports the longest *verified* prefix plus a verdict describing the first
 * broken line. There is no external anchoring (see `computeAnchor` in core).
 *
 * Durability limits (honest): each event is written with one `writeSync` of a complete
 * line followed by `fsyncSync` on the file descriptor. A crash between the write and
 * the fsync, or a partial write on a full disk, can still leave a final line without a
 * trailing newline; that line is reported as `partial-line` and is never trusted or
 * silently removed. Failed writes attempt to truncate back to the previous size.
 * On Windows a directory fsync is not available, so the file's directory entry is not
 * separately flushed; newly created files may lose their directory entry on a sudden
 * power loss even though the data blocks were synced.
 *
 * In-process cache: parsed state is cached and revalidated against the file's
 * size + mtime. `readAll()` always re-reads the file. An out-of-process rewrite that
 * keeps both size and mtime identical is not detected until a later reload.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const GENESIS_HASH = '0'.repeat(64);
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const RESULT_VALUES = new Set(['success', 'failure', 'blocked', 'pending']);
const EVENT_KEYS = new Set([
  'id',
  'seq',
  'prevHash',
  'hash',
  'actor',
  'agent',
  'action',
  'resource',
  'paramsMasked',
  'result',
  'ts',
  'taskId',
  'stepId',
  'errorCode',
]);

const DEFAULT_MAX_LINE_BYTES = 64 * 1024;
const DEFAULT_MAX_EVENTS = 5000;
const DEFAULT_MAX_READ_BYTES = 64 * 1024 * 1024;
const MAX_JSON_DEPTH = 64;

const CODES = Object.freeze({
  INVALID: 'AUDIT_JOURNAL_INVALID',
  CHAIN: 'AUDIT_JOURNAL_CHAIN_MISMATCH',
  FULL: 'AUDIT_JOURNAL_FULL',
  IO: 'AUDIT_JOURNAL_IO',
});

/** Must stay byte-for-byte identical to `canonicalJson` in src/core/lib/hash.ts. */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const record = value;
  const keys = Object.keys(record).sort();
  const body = keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',');
  return `{${body}}`;
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Must stay byte-for-byte identical to `chainHash` in src/core/security/audit.ts. */
function chainHash(seq, prevHash, payload) {
  return sha256Hex(
    canonicalJson({
      seq,
      prevHash,
      actor: payload.actor,
      agent: payload.agent,
      action: payload.action,
      resource: payload.resource,
      paramsMasked: payload.paramsMasked,
      result: payload.result,
      ts: payload.ts,
      taskId: payload.taskId ?? '',
      stepId: payload.stepId ?? '',
      errorCode: payload.errorCode ?? '',
    }),
  );
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Only JSON-compatible values are allowed inside `paramsMasked` (the one free-form
 * field). `undefined` is tolerated (core's canonicalJson drops it from objects and
 * turns it into `null` inside arrays, exactly like JSON.stringify), so an in-memory
 * event passed straight over IPC hashes the same as its persisted form. Functions,
 * symbols, bigints, class instances (Date/Map/...), non-finite numbers, sparse arrays
 * and cycles are rejected.
 */
function isJsonCompatible(value, depth, ancestors) {
  if (value === null) return true;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean' || kind === 'undefined') return true;
  if (kind === 'number') return Number.isFinite(value);
  if (kind !== 'object') return false;
  if (depth > MAX_JSON_DEPTH) return false;
  if (ancestors.has(value)) return false;
  ancestors.add(value);
  let ok = true;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      // A hole would make core's `Array.map` skip it and break canonical JSON.
      if (!(index in value) || !isJsonCompatible(value[index], depth + 1, ancestors)) {
        ok = false;
        break;
      }
    }
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (!isJsonCompatible(value[key], depth + 1, ancestors)) {
        ok = false;
        break;
      }
    }
  } else {
    ok = false;
  }
  ancestors.delete(value);
  return ok;
}

function canonicalEventId(seq) {
  return `aud-${String(seq).padStart(6, '0')}`;
}

/**
 * Validate the shape of one event. Returns null when valid, else a short reason tag
 * (never includes event content). Mirrors the fields `appendAuditEvent` produces, and
 * rejects unknown top-level keys because they would not be covered by the hash.
 */
function validateEventShape(event) {
  if (!isPlainObject(event)) return 'not-object';
  for (const key of Object.keys(event)) {
    if (!EVENT_KEYS.has(key)) return 'unknown-field';
  }
  const seq = event.seq;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) return 'bad-seq';
  if (typeof event.id !== 'string' || event.id !== canonicalEventId(seq)) return 'bad-id';
  if (typeof event.prevHash !== 'string' || !HASH_PATTERN.test(event.prevHash)) return 'bad-prev-hash';
  if (typeof event.hash !== 'string' || !HASH_PATTERN.test(event.hash)) return 'bad-hash';
  if (typeof event.actor !== 'string') return 'bad-actor';
  if (typeof event.agent !== 'string') return 'bad-agent';
  if (typeof event.action !== 'string') return 'bad-action';
  if (typeof event.resource !== 'string') return 'bad-resource';
  if (typeof event.result !== 'string' || !RESULT_VALUES.has(event.result)) return 'bad-result';
  if (typeof event.ts !== 'number' || !Number.isFinite(event.ts)) return 'bad-ts';
  if (!isPlainObject(event.paramsMasked)) return 'bad-params';
  let paramsOk = false;
  try {
    paramsOk = isJsonCompatible(event.paramsMasked, 0, new Set());
  } catch {
    paramsOk = false;
  }
  if (!paramsOk) return 'bad-params';
  for (const key of ['taskId', 'stepId', 'errorCode']) {
    const value = event[key];
    if (value !== undefined && typeof value !== 'string') return `bad-${key}`;
  }
  return null;
}

function positiveInteger(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError('audit-journal option must be a positive safe integer');
  }
  return value;
}

/**
 * Parse journal text into the longest verified prefix + a verdict.
 *
 * `events` contains only the contiguous, hash-verified prefix (never a line after the
 * first broken one). `verdict.line` is 1-based and points at the first bad line.
 */
function parseJournalText(text, limits) {
  const { maxLineBytes, maxEvents } = limits;
  if (text.length === 0) return { events: [], verdict: { ok: true, checked: 0 } };

  const endsWithNewline = text.endsWith('\n');
  const lines = text.split('\n');
  if (endsWithNewline) lines.pop();
  // Without a trailing newline the final segment is an incomplete write, even if its
  // text happens to parse: another writer may still have been mid-append. It is
  // reported as `partial-line` and never included in the verified prefix.
  const completeLines = endsWithNewline ? lines.length : lines.length - 1;

  const events = [];
  let expectedPrev = GENESIS_HASH;
  let expectedSeq = 1;

  const fail = (reason, line, extra) => ({
    events,
    verdict: {
      ok: false,
      checked: events.length,
      reason,
      line,
      ...(extra ?? {}),
    },
  });

  for (let index = 0; index < completeLines; index += 1) {
    const lineNo = index + 1;
    const line = lines[index];
    if (typeof line !== 'string' || line.length === 0) return fail('malformed-line', lineNo);
    if (Buffer.byteLength(line, 'utf8') > maxLineBytes) return fail('line-too-large', lineNo);

    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return fail('malformed-line', lineNo);
    }

    const shapeError = validateEventShape(parsed);
    if (shapeError !== null) {
      const seq =
        parsed && typeof parsed === 'object' && typeof parsed.seq === 'number' && Number.isSafeInteger(parsed.seq)
          ? parsed.seq
          : undefined;
      return fail('invalid-event', lineNo, seq === undefined ? {} : { brokenAtSeq: seq });
    }
    if (events.length >= maxEvents) return fail('too-many-events', lineNo, { brokenAtSeq: parsed.seq });
    if (parsed.seq !== expectedSeq) return fail('sequence-gap', lineNo, { brokenAtSeq: parsed.seq });
    if (parsed.prevHash !== expectedPrev) return fail('prev-mismatch', lineNo, { brokenAtSeq: parsed.seq });

    let expectedHash;
    try {
      expectedHash = chainHash(parsed.seq, parsed.prevHash, parsed);
    } catch {
      return fail('hash-mismatch', lineNo, { brokenAtSeq: parsed.seq });
    }
    if (expectedHash !== parsed.hash) return fail('hash-mismatch', lineNo, { brokenAtSeq: parsed.seq });

    events.push(parsed);
    expectedPrev = parsed.hash;
    expectedSeq += 1;
  }

  if (!endsWithNewline) return fail('partial-line', lines.length);
  return { events, verdict: { ok: true, checked: events.length } };
}

/** Existing-journal verdict → the append error code that refusal maps to. */
function appendErrorForVerdict(verdict) {
  if (!verdict || verdict.ok !== false) return null;
  switch (verdict.reason) {
    case 'hash-mismatch':
    case 'prev-mismatch':
    case 'sequence-gap':
      return CODES.CHAIN;
    case 'too-many-events':
      return CODES.FULL;
    default:
      return CODES.INVALID;
  }
}

/**
 * Create a journal bound to one absolute file path. No I/O happens until a method is
 * called, so constructing this in the main process has no side effects.
 */
function createAuditJournal(filePath, options = {}) {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    throw new TypeError('createAuditJournal requires a file path');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const maxLineBytes = positiveInteger(opts.maxLineBytes, DEFAULT_MAX_LINE_BYTES);
  const maxEvents = positiveInteger(opts.maxEvents, DEFAULT_MAX_EVENTS);
  const maxReadBytes = positiveInteger(opts.maxReadBytes, DEFAULT_MAX_READ_BYTES);

  /** @type {{ events: any[], verdict: any, size: number, mtimeMs: number } | null} */
  let cache = null;
  const stateOfCache = (entry) => {
    const last = entry.events.length > 0 ? entry.events[entry.events.length - 1] : undefined;
    return {
      events: entry.events,
      verdict: entry.verdict,
      lastSeq: last ? last.seq : 0,
      lastHash: last ? last.hash : GENESIS_HASH,
    };
  };

  /**
   * On some platforms (notably Windows) statting a path whose parent is a regular file
   * reports ENOENT instead of ENOTDIR. A missing file is only "an empty journal" when
   * its directory chain could actually hold it; otherwise the path is unusable.
   */
  function missingFileIsValid() {
    let dir = path.dirname(path.resolve(filePath));
    for (;;) {
      try {
        return fs.statSync(dir).isDirectory();
      } catch (error) {
        if (!error || error.code !== 'ENOENT') return false;
        const parent = path.dirname(dir);
        if (parent === dir) return true;
        dir = parent;
      }
    }
  }

  /**
   * Load the on-disk journal. Returns null on an I/O-class failure (unreadable,
   * not a regular file, larger than the read bound) — callers translate that into the
   * documented error shape. Missing file = empty, valid journal.
   */
  function load(force) {
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        if (!force && cache && cache.size === 0 && cache.mtimeMs === -1) return cache;
        if (!missingFileIsValid()) {
          cache = null;
          return null;
        }
        cache = { events: [], verdict: { ok: true, checked: 0 }, size: 0, mtimeMs: -1 };
        return cache;
      }
      cache = null;
      return null;
    }
    if (!stat || !stat.isFile() || stat.size > maxReadBytes) {
      cache = null;
      return null;
    }
    if (!force && cache && cache.mtimeMs !== -1 && cache.size === stat.size && cache.mtimeMs === stat.mtimeMs) {
      return cache;
    }
    let raw;
    let readStat;
    try {
      raw = fs.readFileSync(filePath);
      readStat = fs.statSync(filePath);
    } catch (error) {
      if (error && error.code === 'ENOENT' && missingFileIsValid()) {
        cache = { events: [], verdict: { ok: true, checked: 0 }, size: 0, mtimeMs: -1 };
        return cache;
      }
      cache = null;
      return null;
    }
    if (!readStat || !readStat.isFile() || raw.length > maxReadBytes) {
      cache = null;
      return null;
    }
    const text = raw.toString('utf8');
    let parsed;
    try {
      parsed = parseJournalText(text, { maxLineBytes, maxEvents });
    } catch {
      // Defensive: parsing is wrapped so a pathological file never throws into IPC.
      cache = null;
      return null;
    }
    const entry = { events: parsed.events, verdict: parsed.verdict, size: readStat.size, mtimeMs: readStat.mtimeMs };
    // Only cache when the bytes we parsed match the stat we recorded; a concurrent
    // rewrite between the two calls must force a fresh read next time.
    cache = raw.length === readStat.size ? entry : null;
    return entry;
  }

  /**
   * Append one event. Idempotent for a retry of an already-persisted (seq, hash).
   * Synchronous and therefore serialized on the JS thread.
   */
  function appendEvent(event) {
    let shapeError;
    try {
      shapeError = validateEventShape(event);
    } catch {
      shapeError = 'unreadable';
    }
    if (shapeError !== null) return { ok: false, code: CODES.INVALID };

    let expectedHash;
    try {
      expectedHash = chainHash(event.seq, event.prevHash, event);
    } catch {
      return { ok: false, code: CODES.INVALID };
    }
    if (expectedHash !== event.hash) return { ok: false, code: CODES.CHAIN };

    const state = load(false);
    if (!state) return { ok: false, code: CODES.IO };
    const denied = appendErrorForVerdict(state.verdict);
    if (denied) return { ok: false, code: denied };

    const { events, lastSeq, lastHash } = stateOfCache(state);

    // Retry of an event already in the journal: accept only the identical seq+hash.
    if (event.seq <= lastSeq) {
      const existing = events[event.seq - 1];
      if (existing && existing.seq === event.seq && existing.hash === event.hash) {
        return { ok: true, appended: false, count: events.length, lastSeq };
      }
      return { ok: false, code: CODES.CHAIN };
    }

    if (events.length >= maxEvents) return { ok: false, code: CODES.FULL };
    if (event.seq !== lastSeq + 1 || event.prevHash !== lastHash) {
      return { ok: false, code: CODES.CHAIN };
    }

    let line;
    try {
      line = JSON.stringify(event);
    } catch {
      return { ok: false, code: CODES.INVALID };
    }
    if (typeof line !== 'string') return { ok: false, code: CODES.INVALID };
    const payload = Buffer.from(`${line}\n`, 'utf8');
    if (Buffer.byteLength(line, 'utf8') > maxLineBytes) return { ok: false, code: CODES.INVALID };

    // Bytes already in the file before this append; used to roll back a failed write.
    let beforeSize = 0;
    let fd = null;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fd = fs.openSync(filePath, 'a');
      beforeSize = fs.fstatSync(fd).size;
      let offset = 0;
      while (offset < payload.length) {
        const written = fs.writeSync(fd, payload, offset, payload.length - offset);
        if (!(written > 0)) throw new Error('short write');
        offset += written;
      }
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
    } catch {
      if (fd !== null) {
        // Best effort: drop whatever fragment reached the file so the journal does not
        // end in a half line. If this fails too, the next read reports the corruption.
        try {
          fs.ftruncateSync(fd, beforeSize);
          fs.fsyncSync(fd);
        } catch {
          /* handled by the verdict on the next read */
        }
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
      cache = null;
      return { ok: false, code: CODES.IO };
    }

    events.push(event);
    try {
      const nextStat = fs.statSync(filePath);
      if (nextStat && nextStat.isFile()) {
        cache = {
          events,
          verdict: { ok: true, checked: events.length },
          size: nextStat.size,
          mtimeMs: nextStat.mtimeMs,
        };
      } else {
        cache = null;
      }
    } catch {
      cache = null;
    }
    return { ok: true, appended: true, count: events.length, lastSeq: event.seq };
  }

  /**
   * Read and verify the whole journal from disk (never cached). On a corrupt journal
   * the call still succeeds (`ok: true`) with the verified prefix and `verdict.ok: false`.
   * Only an I/O-class failure returns `{ok:false, code:'AUDIT_JOURNAL_IO'}`.
   */
  function readAll() {
    const state = load(true);
    if (!state) return { ok: false, code: CODES.IO };
    return {
      ok: true,
      events: state.events.slice(),
      verdict: { ...state.verdict },
    };
  }

  /** Bounded summary for diagnostics (no event contents, no path). */
  function status() {
    const state = load(true);
    if (!state) return { ok: false, code: CODES.IO };
    const { lastSeq, lastHash } = stateOfCache(state);
    return {
      ok: true,
      exists: state.mtimeMs !== -1,
      count: state.events.length,
      lastSeq,
      lastHash,
      verdict: { ...state.verdict },
    };
  }

  return {
    appendEvent,
    readAll,
    status,
    maxLineBytes,
    maxEvents,
  };
}

module.exports = {
  createAuditJournal,
  canonicalJson,
  chainHash,
  sha256Hex,
  validateEventShape,
  GENESIS_HASH,
  DEFAULT_MAX_LINE_BYTES,
  DEFAULT_MAX_EVENTS,
  DEFAULT_MAX_READ_BYTES,
};
