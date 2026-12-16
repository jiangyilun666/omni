/**
 * Cross-session search: matches a query against session titles and message contents
 * (plus attachment names), returning bounded plain-text snippets. Pure projection over
 * state so it can be unit-tested and reused; the UI decides what to do with the results.
 *
 * Search is literal and case-insensitive: the query is trimmed and lowercased, then
 * matched with `String.includes` (never a regex built from user input, so `.*` and `(`
 * are ordinary characters and there is no ReDoS surface). CJK text works unchanged.
 */
import type { Message, Session } from '../types';

export const DEFAULT_SNIPPET_LENGTH = 120;

export interface SessionSearchOptions {
  /** Resolve a display title (e.g. a localized seed label); defaults to the stored title. */
  titleFor?: (session: Session) => string;
  /** Soft bound for a snippet in code points, excluding the leading/trailing ellipsis. */
  snippetLength?: number;
  /** Also match attachment file names (never their contents). Default true. */
  searchAttachments?: boolean;
}

export interface SessionMessageMatch {
  messageId: string;
  role: Message['role'];
  snippet: string;
}

export interface SessionSearchResult {
  sessionId: string;
  titleMatched: boolean;
  messageMatches: SessionMessageMatch[];
}

/** Trim and lowercase the query. An empty result means "no search" (see searchSessions). */
export function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase();
}

/**
 * Collapse control characters and whitespace so a snippet can be shown as one line of
 * plain text. No markup is generated here; React escapes it again when rendering.
 */
export function plainText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Build a snippet around the first literal match. The result is at most
 * `maxLength + 2` code points (the content window plus up to two ellipses), collapses
 * whitespace, and preserves the original casing of the matched text. Without a match
 * the leading `maxLength` code points are returned with a trailing ellipsis.
 */
export function buildSnippet(text: string, query: string, maxLength = DEFAULT_SNIPPET_LENGTH): string {
  const clean = plainText(text);
  const limit = Math.max(1, Math.floor(maxLength));
  const needle = normalizeSearchQuery(query);
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= limit) return clean;
  if (!needle) return `${chars.slice(0, limit).join('')}…`;

  const lower = clean.toLowerCase();
  const rawIndex = lower.indexOf(needle);
  if (rawIndex < 0) return `${chars.slice(0, limit).join('')}…`;

  // `rawIndex` is a UTF-16 offset; convert to a code-point offset so slicing never
  // splits a surrogate pair.
  const matchStart = Array.from(clean.slice(0, rawIndex)).length;
  const matchLength = Math.max(1, Array.from(needle).length);
  const lead = Math.floor((limit - Math.min(matchLength, limit)) / 3);
  const maxStart = chars.length - limit;
  const start = Math.max(0, Math.min(matchStart - lead, maxStart));
  const end = Math.min(chars.length, start + limit);

  let out = chars.slice(start, end).join('');
  if (start > 0) out = `…${out}`;
  if (end < chars.length) out = `${out}…`;
  return out;
}

/**
 * Search sessions across titles and messages.
 *
 * - An empty/whitespace query returns `[]`: it carries no filtering signal, and callers
 *   should show their unfiltered list instead.
 * - Only sessions in the supplied `sessions` array are considered; messages are grouped
 *   by `sessionId`, so stray messages never leak a result.
 * - A session is returned when its title matches OR at least one message matches.
 *   `titleMatched` and `messageMatches` report which. Message matches are in
 *   conversation order (createdAt ascending, id as tie-breaker).
 * - Results are ordered by `updatedAt` descending, then id ascending for determinism.
 */
export function searchSessions(
  sessions: readonly Session[],
  messages: readonly Message[],
  query: string,
  options: SessionSearchOptions = {},
): SessionSearchResult[] {
  const needle = normalizeSearchQuery(query);
  if (!needle) return [];

  const titleFor = options.titleFor ?? ((session: Session) => session.title);
  const snippetLength = options.snippetLength ?? DEFAULT_SNIPPET_LENGTH;
  const searchAttachments = options.searchAttachments !== false;

  const messagesBySession = new Map<string, Message[]>();
  for (const message of messages) {
    const bucket = messagesBySession.get(message.sessionId);
    if (bucket) bucket.push(message);
    else messagesBySession.set(message.sessionId, [message]);
  }

  const entries: { result: SessionSearchResult; updatedAt: number; id: string }[] = [];
  for (const session of sessions) {
    const titleMatched = titleFor(session).toLowerCase().includes(needle);
    const sessionMessages = [...(messagesBySession.get(session.id) ?? [])].sort(
      (left, right) => left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
    const messageMatches: SessionMessageMatch[] = [];
    for (const message of sessionMessages) {
      const attachmentNames = searchAttachments ? message.attachments.map((attachment) => attachment.name) : [];
      const searchable = attachmentNames.length > 0 ? `${message.content} ${attachmentNames.join(' ')}` : message.content;
      if (!searchable.toLowerCase().includes(needle)) continue;
      messageMatches.push({
        messageId: message.id,
        role: message.role,
        snippet: buildSnippet(searchable, needle, snippetLength),
      });
    }
    if (!titleMatched && messageMatches.length === 0) continue;
    entries.push({
      result: { sessionId: session.id, titleMatched, messageMatches },
      updatedAt: session.updatedAt,
      id: session.id,
    });
  }

  entries.sort(
    (left, right) => right.updatedAt - left.updatedAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
  return entries.map((entry) => entry.result);
}
