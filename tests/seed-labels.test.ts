/**
 * Seed demo names: localized in the Chinese interface, user-written names untouched.
 */
import { describe, expect, it } from 'vitest';
import { seedLabel } from '../src/core/i18n/seed';
import { translate } from '../src/core/i18n';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';
import '../src/features/settings/strings';
import '../src/features/agents/strings';
import '../src/features/tasks/strings';
import '../src/features/flows/messages';

const createTranslator = (locale: 'en' | 'zh') => (key: string, params?: Record<string, string | number>) => translate(locale, key, params);

describe('seed labels', () => {
  it('maps seeded flow, task and user names to Chinese in the zh locale', () => {
    const t = createTranslator('zh');
    for (const seed of ['Head of Platform', 'Review open pull requests', 'Triage the inbox', 'Morning inbox brief', 'Approval backlog reminder', 'Weekly report to Notion']) {
      expect(seedLabel(seed, t), seed).toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it('keeps English labels in English and passes user text through unchanged', () => {
    const t = createTranslator('en');
    expect(seedLabel('Morning inbox brief', t)).toBe('Morning inbox brief');
    expect(seedLabel('我自己的任务', createTranslator('zh'))).toBe('我自己的任务');
    expect(seedLabel('Custom flow', createTranslator('zh'))).toBe('Custom flow');
  });
});
