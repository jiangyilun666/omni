/**
 * Search must match (and show) what the Chinese UI displays — seeded titles, employee
 * roles and skill names are localized at render time, so matching only the raw English
 * seed strings returned nothing for Chinese queries.
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';
import '../src/features/skills/strings';

const makeStore = () => {
  const store = new OmniStore({ persist: false, now: Date.now() });
  store.setLocale('zh');
  return store;
};

describe('localized search', () => {
  it('Chinese queries find seeded sessions and tasks and show localized titles', () => {
    const store = makeStore();
    const hits = store.search('收件箱');
    expect(hits.some((hit) => hit.kind === 'task' && hit.title === '整理收件箱')).toBe(true);
    expect(hits.some((hit) => hit.kind === 'session' && hit.title === '整理本周的收件箱')).toBe(true);
    const review = store.search('审查账单');
    expect(review.some((hit) => hit.kind === 'session' && hit.title === '审查账单相关的 PR')).toBe(true);
  });

  it('Chinese queries find employees by localized role and skills by localized name', () => {
    const store = makeStore();
    const ada = store.search('资深工程师');
    expect(ada.some((hit) => hit.kind === 'agent' && hit.title === 'Ada' && hit.subtitle === '资深工程师')).toBe(true);
    const skills = store.search('PR 评审助手');
    expect(skills.some((hit) => hit.kind === 'skill' && hit.title === 'PR 评审助手')).toBe(true);
  });

  it('Chinese queries find seeded flows by localized name', () => {
    const store = makeStore();
    const flows = store.search('晨间收件箱');
    expect(flows.some((hit) => hit.kind === 'flow' && hit.title === '晨间收件箱简报')).toBe(true);
  });

  it('English queries still work in English locale, and credentials remain unsearchable', () => {
    const store = new OmniStore({ persist: false, now: Date.now() });
    expect(store.search('Inbox triage').some((hit) => hit.kind === 'session')).toBe(true);
    expect(store.search('ghp_').length).toBe(0);
    expect(store.search('vault:').length).toBe(0);
  });
});
