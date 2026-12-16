/**
 * History feature string table: both locales define every new key, Chinese entries are
 * actually translated, and the plural form renders as expected in each locale.
 */
import { describe, expect, it } from 'vitest';
import { dictionaryFor, translate } from '../src/core/i18n';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/history/strings';

const KEYS = [
  'history.select',
  'history.selectAll',
  'history.clearSelection',
  'history.selectedCount',
  'history.exportSelected',
  'history.exportFormat',
  'history.exportMarkdown',
  'history.exportJson',
  'history.messageMatches',
  'history.matchSnippet',
  'history.noMessageMatch',
  'history.noMessageMatchDesc',
  'history.clearSearch',
  'history.exportSaved',
  'history.exportDone',
  'history.exportCanceled',
  'history.exportFailed',
  'history.export.docHeading',
  'history.export.docMeta',
] as const;

describe('history feature strings', () => {
  it('registers every new key in English and Chinese with Han characters in zh', () => {
    const en = dictionaryFor('en');
    const zh = dictionaryFor('zh');
    for (const key of KEYS) {
      expect((en[key] ?? '').trim().length, `en: ${key}`).toBeGreaterThan(0);
      expect((zh[key] ?? '').trim().length, `zh: ${key}`).toBeGreaterThan(0);
      expect(/[\u4e00-\u9fff]/.test(zh[key] ?? ''), `zh lacks Han: ${key}`).toBe(true);
    }
  });

  it('renders the message-match plural correctly in both locales', () => {
    expect(translate('en', 'history.messageMatches', { count: 1 })).toBe('1 message matches');
    expect(translate('en', 'history.messageMatches', { count: 2 })).toBe('2 messages match');
    expect(translate('zh', 'history.messageMatches', { count: 2 })).toBe('2 条消息匹配');
  });

  it('interpolates placeholders used by the page and exporter', () => {
    expect(translate('en', 'history.noMessageMatch', { query: '周报' })).toContain('周报');
    expect(translate('en', 'history.select', { title: 'First talk' })).toContain('First talk');
    expect(translate('en', 'history.export.docMeta', { time: 'now', sessions: 2, messages: 5 })).toContain('2 sessions');
    expect(translate('en', 'history.export.docHeading')).toBe('# Omni sessions export');
  });
});
