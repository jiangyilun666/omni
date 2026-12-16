/**
 * Renderer side of the durable audit journal.
 *
 * The Electron main process owns the file (one JSONL line per hashed audit event,
 * validated and fsynced there). This module is browser-safe: it only talks to the
 * optional `auditRead` / `auditAppend` methods of the desktop bridge, so the browser
 * preview (no `window.omni`) keeps localStorage-only audit exactly as before.
 *
 * Design constraints:
 *  - a failing journal must never break a user action; appends are serialized through
 *    a queue (one IPC call in flight, in order — the journal rejects out-of-order seq)
 *    and every failure is counted in diagnostics instead of thrown;
 *  - boot reconciliation never blocks the first render and never rejects;
 *  - a corrupt journal (verdict.ok === false) is not adopted, even partially.
 */
import type { AuditEvent } from '../core/types';
import type { AuditJournalPort } from '../core/store/store';

export interface AuditJournalVerdict {
  ok: boolean;
  checked: number;
  brokenAtSeq?: number;
  /** 'hash-mismatch' | 'prev-mismatch' | 'sequence-gap' | 'malformed-line' | ... */
  reason?: string;
  /** 1-based line number of the first bad line, when known. */
  line?: number;
}

export interface AuditReadSuccess {
  ok: true;
  /** Longest verified prefix when the journal is corrupt; empty for a missing file. */
  events: AuditEvent[];
  verdict?: AuditJournalVerdict;
}

export interface AuditReadFailure {
  ok: false;
  code: string;
}

export type AuditReadResult = AuditReadSuccess | AuditReadFailure;

export interface AuditAppendSuccess {
  ok: true;
  /** false for an idempotent retry of an event that is already persisted. */
  appended: boolean;
  count: number;
  lastSeq: number;
}

export interface AuditAppendFailure {
  ok: false;
  code: string;
}

export type AuditAppendResult = AuditAppendSuccess | AuditAppendFailure;

/** The subset of the desktop bridge this module needs. */
export interface AuditJournalApi {
  auditRead?: () => Promise<AuditReadResult>;
  auditAppend?: (event: unknown) => Promise<AuditAppendResult>;
}

export interface AuditJournalDiagnostics {
  /** Events the main process confirmed as newly persisted. */
  sent: number;
  /** Retries the main process recognised as already persisted. */
  duplicates: number;
  /** Appends rejected by the journal (bounded error code, never event content). */
  failed: number;
  /** Events waiting to be sent. */
  queued: number;
  lastError?: string;
}

export interface RendererAuditJournalPort extends AuditJournalPort {
  readonly diagnostics: AuditJournalDiagnostics;
  /** Resolves once all currently queued appends have settled (for diagnostics/tests). */
  whenIdle: () => Promise<void>;
}

/** Upper bound on events waiting for IPC; a wedged shell must not grow memory forever. */
export const MAX_PENDING_APPENDS = 2000;

function safeCode(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 64) : undefined;
}

/**
 * Create the store's journal port from the desktop bridge. Returns undefined when the
 * bridge or its `auditAppend` is absent (browser preview, tests), which makes the store
 * fall back to localStorage only.
 *
 * Appends are queued and sent strictly one at a time: the journal's hash chain only
 * accepts seq = lastSeq + 1, so parallel IPC calls could race. Duplicates/rejections are
 * swallowed and counted in `diagnostics`; the returned port never rejects.
 */
export function createAuditJournalPort(
  api: AuditJournalApi | undefined | null,
): RendererAuditJournalPort | undefined {
  if (!api || typeof api.auditAppend !== 'function') return undefined;
  const send = api.auditAppend.bind(api);

  const diagnostics: AuditJournalDiagnostics = { sent: 0, duplicates: 0, failed: 0, queued: 0 };
  const queue: AuditEvent[] = [];
  let pumping: Promise<void> | null = null;

  const pump = async (): Promise<void> => {
    while (queue.length > 0) {
      const event = queue.shift();
      if (!event) break;
      diagnostics.queued = queue.length;
      try {
        const result = await send(event);
        if (result && result.ok === true) {
          if (result.appended) diagnostics.sent += 1;
          else diagnostics.duplicates += 1;
        } else {
          diagnostics.failed += 1;
          diagnostics.lastError = safeCode(result && (result as { code?: unknown }).code) ?? 'AUDIT_JOURNAL_IO';
        }
      } catch {
        // Transport failure (window closing, handler gone): count it, keep the chain.
        diagnostics.failed += 1;
        diagnostics.lastError = 'AUDIT_JOURNAL_IO';
      }
    }
    diagnostics.queued = 0;
  };

  const startPump = (): void => {
    if (pumping) return;
    pumping = pump()
      .catch(() => undefined)
      .finally(() => {
        pumping = null;
        // An event appended while the final loop check was running starts a new pump.
        if (queue.length > 0) startPump();
      });
  };

  return {
    diagnostics,
    append(event: AuditEvent): void {
      if (queue.length >= MAX_PENDING_APPENDS) {
        // Shed the newest event rather than memory. The resulting gap is refused by the
        // main process (AUDIT_JOURNAL_CHAIN_MISMATCH) and counted, never hidden.
        diagnostics.failed += 1;
        diagnostics.lastError = 'AUDIT_JOURNAL_BACKLOG';
        return;
      }
      queue.push(event);
      diagnostics.queued = queue.length;
      startPump();
    },
    async whenIdle(): Promise<void> {
      while (pumping) {
        try {
          await pumping;
        } catch {
          /* pump never rejects; guard anyway */
        }
      }
    },
  };
}

/** Result of the boot-time journal read + reconciliation (never thrown to the caller). */
export interface AuditJournalLoadResult {
  ok: boolean;
  adopted: boolean;
  reason:
    | 'unavailable'
    | 'read-error'
    | 'invalid'
    | 'empty'
    | 'same'
    | 'local-ahead'
    | 'conflict'
    | 'adopted'
    | 'error';
  adoptedCount?: number;
  /** Bounded code/reason tag; never contains event content. */
  error?: string;
}

/** The slice of OmniStore the boot loader needs (kept structural for easy testing). */
export interface AuditJournalAdopter {
  adoptAuditJournal(events: AuditEvent[]): {
    adopted: boolean;
    reason: 'empty' | 'invalid' | 'same' | 'local-ahead' | 'conflict' | 'adopted';
  };
}

function isEventLike(value: unknown): value is AuditEvent {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Boot reconciliation: read the durable journal and let the store adopt it when local
 * audit is empty / identical / a prefix. The store enforces that rule itself (a longer
 * valid local chain is never replaced, and two divergent chains are never spliced).
 *
 * Returns a bounded outcome and never rejects. The journal is only adopted when its
 * verdict is ok: a malformed or broken journal is reported as `invalid` and left for
 * the user/forensics, rather than having a partial prefix promoted to the source of truth.
 */
export async function loadAuditJournal(
  api: AuditJournalApi | undefined | null,
  store: AuditJournalAdopter,
): Promise<AuditJournalLoadResult> {
  if (!api || typeof api.auditRead !== 'function') {
    return { ok: false, adopted: false, reason: 'unavailable' };
  }

  let result: AuditReadResult;
  try {
    result = await api.auditRead();
  } catch {
    return { ok: false, adopted: false, reason: 'read-error', error: 'AUDIT_JOURNAL_IO' };
  }
  if (!result || result.ok !== true) {
    return {
      ok: false,
      adopted: false,
      reason: 'read-error',
      error: safeCode(result && (result as { code?: unknown }).code) ?? 'AUDIT_JOURNAL_IO',
    };
  }

  const events: unknown[] = Array.isArray(result.events) ? result.events : [];
  if (!events.every(isEventLike)) {
    return { ok: false, adopted: false, reason: 'invalid', error: 'malformed-events' };
  }
  if (result.verdict && result.verdict.ok === false) {
    return { ok: false, adopted: false, reason: 'invalid', error: safeCode(result.verdict.reason) ?? 'invalid' };
  }
  if (events.length === 0) return { ok: true, adopted: false, reason: 'empty' };

  let outcome: ReturnType<AuditJournalAdopter['adoptAuditJournal']>;
  try {
    outcome = store.adoptAuditJournal(events);
  } catch {
    return { ok: false, adopted: false, reason: 'error', error: 'adopt-failed' };
  }
  if (!outcome || typeof outcome !== 'object') {
    return { ok: false, adopted: false, reason: 'error', error: 'adopt-failed' };
  }
  const adopted = Boolean(outcome.adopted);
  return {
    ok: true,
    adopted,
    reason: outcome.reason,
    ...(adopted ? { adoptedCount: events.length } : {}),
  };
}
