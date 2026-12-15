/**
 * Localized skill names for core (store search, etc.).
 *
 * The full copy table lives beside the Skills feature (`features/skills/builtin.ts`);
 * this small core module mirrors only the stable id → slug map (plus the fallback keys
 * for skill ids referenced by demo employees) so `core/` can show the same localized
 * names without importing from a feature.
 */
type Translate = (key: string, params?: Record<string, string | number>) => string;

export const BUILT_IN_SKILL_SLUGS: Record<string, string> = {
  'skill-pr-review': 'prReview',
  'skill-inbox-triage': 'inboxTriage',
  'skill-sql': 'warehouseQuery',
  'skill-backup': 'encryptedBackup',
  'skill-deploy': 'deployGuard',
  'skill-charts': 'chartMaker',
};

const SKILL_ID_FALLBACK_KEYS: Record<string, string> = {
  'skill-issue-triage': 'chat.skill.issueTriage',
  'skill-changelog': 'chat.skill.changelog',
  'skill-meeting-prep': 'chat.skill.meetingPrep',
  'skill-calendar': 'chat.skill.calendar',
  'skill-research': 'chat.skill.research',
  'skill-summarise': 'chat.skill.summarise',
};

export function localizeSkillName(skill: { id: string; name: string }, t: Translate): string {
  const slug = BUILT_IN_SKILL_SLUGS[skill.id];
  if (slug) {
    const key = `skills.builtin.${slug}.name`;
    const label = t(key);
    if (label && label !== key) return label;
  }
  return skill.name;
}

/** One label for a skill id wherever it is shown (installed, built-in or referenced-only). */
export function localizeSkillById(skillId: string, skills: readonly { id: string; name: string }[], t: Translate): string {
  const skill = skills.find((entry) => entry.id === skillId);
  if (skill) return localizeSkillName(skill, t);
  const key = SKILL_ID_FALLBACK_KEYS[skillId];
  if (key) {
    const label = t(key);
    if (label && label !== key) return label;
  }
  const base = skillId.replace(/^skill-/, '').replace(/[-_]+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : skillId;
}
