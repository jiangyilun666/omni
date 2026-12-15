/**
 * Built-in skill copy, resolved at render time.
 *
 * `SEED_SKILLS` (src/core/store/seed.ts) is the single source of skill data and
 * stays in English, keyed by a stable `id`. Locale-specific names, descriptions,
 * capabilities and release notes live in the feature's message table under
 * `skills.builtin.<slug>.*`; nothing here replaces or rewrites the seed record,
 * and ids are never translated. A skill that is not in this table (for example a
 * locally imported one) falls back to its own stored strings.
 */
import type { Skill } from '../../core/types';

type Translate = (key: string, params?: Record<string, string | number>) => string;

interface BuiltInSkillCopy {
  /** Key segment under `skills.builtin.` — stable, not derived from the name. */
  slug: string;
  /** Release version → localized note slot (`note1`, `note2`, …). */
  notes: Record<string, string>;
  /** How many `canN` capability lines this skill has. */
  capabilities: number;
}

const BUILT_IN: Record<string, BuiltInSkillCopy> = {
  'skill-pr-review': {
    slug: 'prReview',
    notes: { '2.4.0': 'note1', '2.3.1': 'note2' },
    capabilities: 3,
  },
  'skill-inbox-triage': {
    slug: 'inboxTriage',
    notes: { '1.9.2': 'note1' },
    capabilities: 3,
  },
  'skill-sql': {
    slug: 'warehouseQuery',
    notes: { '0.8.0': 'note1' },
    capabilities: 3,
  },
  'skill-backup': {
    slug: 'encryptedBackup',
    notes: { '3.0.1': 'note1', '2.9.0': 'note2' },
    capabilities: 3,
  },
  'skill-deploy': {
    slug: 'deployGuard',
    notes: { '1.2.0': 'note1' },
    capabilities: 3,
  },
  'skill-charts': {
    slug: 'chartMaker',
    notes: { '2.0.0': 'note1' },
    capabilities: 3,
  },
};

/**
 * Fallback labels for skill ids that are referenced by demo employees but are not in the
 * installed catalogue (so `localizeSkill` has no skill record to work from). Keys live in
 * the chat strings table, which is registered globally.
 */
const SKILL_ID_FALLBACK_KEYS: Record<string, string> = {
  'skill-issue-triage': 'chat.skill.issueTriage',
  'skill-changelog': 'chat.skill.changelog',
  'skill-meeting-prep': 'chat.skill.meetingPrep',
  'skill-calendar': 'chat.skill.calendar',
  'skill-research': 'chat.skill.research',
  'skill-summarise': 'chat.skill.summarise',
};

/** One label for a skill id wherever it is shown (installed, built-in or referenced-only). */
export function localizeSkillById(skillId: string, skills: Skill[], t: Translate): string {
  const skill = skills.find((entry) => entry.id === skillId);
  if (skill) return localizeSkill(skill, t).name;
  const key = SKILL_ID_FALLBACK_KEYS[skillId];
  if (key) {
    const label = t(key);
    if (label && label !== key) return label;
  }
  const base = skillId.replace(/^skill-/, '').replace(/[-_]+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : skillId;
}

/** `t()` returns the key when nothing is registered, so keep a safe fallback. */
function translated(t: Translate, key: string, fallback: string): string {
  const value = t(key);
  return value === key ? fallback : value;
}

export interface LocalizedSkill {
  name: string;
  developer: string;
  description: string;
  /** "What it can do" bullets for built-in skills; empty for unknown skills. */
  capabilities: string[];
}

export function localizeSkill(skill: Skill, t: Translate): LocalizedSkill {
  const meta = BUILT_IN[skill.id];
  if (!meta) {
    return { name: skill.name, developer: skill.developer, description: skill.description, capabilities: [] };
  }
  const capabilities: string[] = [];
  for (let index = 1; index <= meta.capabilities; index += 1) {
    const line = translated(t, `skills.builtin.${meta.slug}.can${index}`, '');
    if (line) capabilities.push(line);
  }
  return {
    name: translated(t, `skills.builtin.${meta.slug}.name`, skill.name),
    developer: translated(t, `skills.builtin.${meta.slug}.developer`, skill.developer),
    description: translated(t, `skills.builtin.${meta.slug}.description`, skill.description),
    capabilities,
  };
}

/** Localized release note for one version; falls back to the stored note. */
export function localizeVersionNote(skill: Skill, version: string, fallback: string, t: Translate): string {
  const meta = BUILT_IN[skill.id];
  const slot = meta?.notes[version];
  if (!meta || !slot) return fallback;
  return translated(t, `skills.builtin.${meta.slug}.${slot}`, fallback);
}
