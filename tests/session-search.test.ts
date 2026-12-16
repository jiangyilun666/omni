/**
 * Cross-session search: title + message-content matching (English and CJK, case-insensitive),
 * bounded plain-text snippets, literal (non-regex) matching and deterministic ordering.
 */
import { describe, expect, it } from 'vitest';
import {
  buildSnippet,
  DEFAULT_SNIPPET_LENGTH,
  normalizeSearchQuery,
  plainText,
  searchSessions,
} from '../src/core/chat/session-search';
import type { Attachment, Message, Session } from '../src/core/types';

const makeSession = (id: string, title: string, updatedAt: number, archived = false): Session => ({
  id,
  title,
  source: 'main',
  createdAt: updatedAt - 10,
  updatedAt,
  archived,
  draft: '',
});

const makeMessage = (
  id: string,
  sessionId: string,
  role: Message['role'],
  content: string,
  createdAt: number,
  attachments: Attachment[] = [],
): Message => ({ id, sessionId, role, content, attachments, createdAt });

describe('searchSessions', () => {
  it('matches localized titles through titleFor and orders results by updatedAt desc', () => {
    const sessions = [
      makeSession('old', 'Inbox triage', 100),
      makeSession('new', 'seed.session.inbox', 300),
      makeSession('middle', 'Review the billing PRs', 200),
    ];
    const messages = [
      makeMessage('m-old', 'old', 'user', 'nothing relevant', 1),
      makeMessage('m-mid', 'middle', 'user', 'please review this', 2),
    ];
    const titles = new Map([
      ['old', '收件箱整理'],
      ['new', '收件箱'],
      ['middle', '审查账单 PR'],
    ]);
    const results = searchSessions(sessions, messages, '收件箱', {
      titleFor: (session) => titles.get(session.id) ?? session.title,
    });
    expect(results.map((result) => result.sessionId)).toEqual(['new', 'old']);
    expect(results[0]).toEqual({ sessionId: 'new', titleMatched: true, messageMatches: [] });
    expect(results[1]).toEqual({ sessionId: 'old', titleMatched: true, messageMatches: [] });
  });

  it('ranks title and message matches together by updatedAt, with message details', () => {
    const sessions = [
      makeSession('a', 'Alpha notes', 100),
      makeSession('b', 'Beta', 300),
      makeSession('c', 'Alpha plans', 200),
    ];
    const messages = [
      makeMessage('m-a', 'a', 'user', 'alpha in a message', 10),
      makeMessage('m-b', 'b', 'assistant', 'ALPHA in b message', 20),
    ];
    const results = searchSessions(sessions, messages, 'alpha');
    expect(results.map((result) => result.sessionId)).toEqual(['b', 'c', 'a']);
    expect(results[0]!.titleMatched).toBe(false);
    expect(results[0]!.messageMatches).toEqual([
      { messageId: 'm-b', role: 'assistant', snippet: 'ALPHA in b message' },
    ]);
    expect(results[1]!.titleMatched).toBe(true);
    expect(results[1]!.messageMatches).toEqual([]);
    expect(results[2]!.titleMatched).toBe(true);
    expect(results[2]!.messageMatches.map((match) => match.messageId)).toEqual(['m-a']);
  });

  it('finds message content in English and Chinese, case-insensitively', () => {
    const sessions = [makeSession('s1', 'Chat', 100), makeSession('s2', 'Weekly', 200), makeSession('s3', 'Quiet', 300)];
    const messages = [
      makeMessage('m1', 's1', 'user', 'Please review the Quarterly Report before Friday', 10),
      makeMessage('m2', 's1', 'assistant', 'I will review it.', 20),
      makeMessage('m3', 's2', 'user', '帮我写一份周报，重点讲本周进展', 30),
      makeMessage('m4', 's3', 'user', 'unrelated', 40),
    ];

    const en = searchSessions(sessions, messages, 'QUARTERLY REPORT');
    expect(en).toHaveLength(1);
    expect(en[0]!.sessionId).toBe('s1');
    expect(en[0]!.messageMatches).toHaveLength(1);
    expect(en[0]!.messageMatches[0]).toMatchObject({ messageId: 'm1', role: 'user' });
    expect(en[0]!.messageMatches[0]!.snippet).toContain('Quarterly Report');

    const zh = searchSessions(sessions, messages, '周报');
    expect(zh).toHaveLength(1);
    expect(zh[0]!.sessionId).toBe('s2');
    expect(zh[0]!.messageMatches[0]!.snippet).toContain('周报');

    // Both messages in s1 match "review", in conversation order.
    const review = searchSessions(sessions, messages, 'REVIEW');
    expect(review.map((result) => result.sessionId)).toEqual(['s1']);
    expect(review[0]!.messageMatches.map((match) => match.messageId)).toEqual(['m1', 'm2']);
  });

  it('returns no results for no match and treats an empty query as no filtering signal', () => {
    const sessions = [makeSession('s1', 'Chat', 100)];
    const messages = [makeMessage('m1', 's1', 'user', 'hello world', 1)];
    expect(searchSessions(sessions, messages, 'zzz-not-there')).toEqual([]);
    expect(searchSessions(sessions, messages, '')).toEqual([]);
    expect(searchSessions(sessions, messages, '   ')).toEqual([]);
  });

  it('treats regex metacharacters literally and never throws', () => {
    const sessions = [makeSession('s1', 'Chat', 100)];
    const messages = [makeMessage('m1', 's1', 'user', 'literal a.*b and (x [y] are text', 1)];
    expect(searchSessions(sessions, messages, 'a.*b')[0]!.messageMatches).toHaveLength(1);
    expect(searchSessions(sessions, messages, '(x')[0]!.messageMatches).toHaveLength(1);
    expect(searchSessions(sessions, messages, '^.*$')).toEqual([]);
  });

  it('searches attachment names but never attachment contents', () => {
    const sessions = [makeSession('s1', 'Chat', 100)];
    const messages = [
      makeMessage('m1', 's1', 'user', '', 1, [
        { id: 'att-1', name: 'quarterly-report.pdf', mime: 'application/pdf', size: 10, textPreview: 'SECRET_BODY_TEXT' },
      ]),
    ];
    const byName = searchSessions(sessions, messages, 'QUARTERLY');
    expect(byName).toHaveLength(1);
    expect(byName[0]!.messageMatches[0]!.snippet).toContain('quarterly-report.pdf');
    expect(searchSessions(sessions, messages, 'secret_body_text')).toEqual([]);
    expect(searchSessions(sessions, messages, 'quarterly', { searchAttachments: false })).toEqual([]);
  });

  it('ignores messages from sessions that were not supplied', () => {
    const sessions = [makeSession('s1', 'First', 100)];
    const messages = [
      makeMessage('m1', 's1', 'user', 'ordinary text', 1),
      makeMessage('m2', 'ghost', 'user', 'haunted text', 2),
    ];
    expect(searchSessions(sessions, messages, 'haunted')).toEqual([]);
    expect(searchSessions(sessions, messages, 'ordinary').map((result) => result.sessionId)).toEqual(['s1']);
  });
});

describe('snippets and normalization', () => {
  it('normalizes queries by trimming and lowercasing', () => {
    expect(normalizeSearchQuery('  Hello World  ')).toBe('hello world');
    expect(normalizeSearchQuery('周报')).toBe('周报');
  });

  it('collapses whitespace and control characters into one plain text line', () => {
    expect(plainText('a\u0000\u0007b\n\tc  d')).toBe('a b c d');
  });

  it('bounds snippets around the match, adds ellipses and preserves original case', () => {
    const long = `${'A'.repeat(400)}\n\nNEEDLE   in\ttext${'B'.repeat(400)}`;
    const snippet = buildSnippet(long, 'needle');
    expect(snippet).toContain('NEEDLE');
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect(Array.from(snippet).length).toBeLessThanOrEqual(DEFAULT_SNIPPET_LENGTH + 2);
    expect(snippet).not.toMatch(/[\n\t]/);
  });

  it('keeps short text unchanged and never throws on empty input', () => {
    expect(buildSnippet('short text', 'SHORT')).toBe('short text');
    expect(buildSnippet('', 'anything')).toBe('');
    expect(buildSnippet('x'.repeat(300), '')).toContain('…');
    expect(Array.from(buildSnippet('x'.repeat(300), '')).length).toBeLessThanOrEqual(DEFAULT_SNIPPET_LENGTH + 2);
    expect(buildSnippet('x'.repeat(300), 'not-there').startsWith('xxx')).toBe(true);
  });

  it('never splits a surrogate pair at the snippet boundary', () => {
    const emoji = '😀'.repeat(200) + ' needle ' + '😀'.repeat(200);
    const snippet = buildSnippet(emoji, 'needle');
    expect(snippet).toContain('needle');
    // No lone surrogates: every code unit belongs to a valid pair or is plain ASCII.
    for (let index = 0; index < snippet.length; index += 1) {
      const code = snippet.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = snippet.charCodeAt(index + 1);
        expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
        index += 1;
      } else {
        expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
      }
    }
  });
});
