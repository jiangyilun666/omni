/** Local skill helpers shared by the market grid and the detail/consent modals. */
import type { Skill } from '../../core/types';
import type { IconId } from '../../design/Icon';
import type { BadgeTone } from '../../design/ui';

export type SkillSort = 'rating' | 'installs' | 'newest';

/** Category → icon, so a card is recognisable before reading it. */
export function skillIcon(category: string): IconId {
  switch (category) {
    case 'engineering':
      return 'i-code';
    case 'productivity':
      return 'i-inbox';
    case 'data':
      return 'i-db';
    case 'ops':
      return 'i-server';
    default:
      return 'i-package';
  }
}

export function categoryKey(category: string): string {
  switch (category) {
    case 'engineering':
      return 'skills.categoryEngineering';
    case 'productivity':
      return 'skills.categoryProductivity';
    case 'data':
      return 'skills.categoryData';
    case 'ops':
      return 'skills.categoryOps';
    default:
      return 'skills.categoryOther';
  }
}

export function sourceKey(source: Skill['source']): string {
  switch (source) {
    case 'bundled':
      return 'skills.sourceBundled';
    case 'local':
      return 'skills.sourceLocal';
    default:
      return 'skills.sourcePrivateRepo';
  }
}

/** Release date of the newest listed version; 0 when the history is malformed. */
export function latestRelease(skill: Skill): number {
  const raw = skill.versions[0]?.date;
  const parsed = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

export interface ScanMeta {
  tone: BadgeTone;
  icon: IconId;
  labelKey: string;
  bodyKey: string;
}

export function scanMeta(result: Skill['scanResult']): ScanMeta {
  switch (result) {
    case 'clean':
      return {
        tone: 'success',
        icon: 'i-check',
        labelKey: 'skills.scanClean',
        bodyKey: 'skills.scanCleanBody',
      };
    case 'warnings':
      return {
        tone: 'warn',
        icon: 'i-alert',
        labelKey: 'skills.scanWarnings',
        bodyKey: 'skills.scanWarningsBody',
      };
    default:
      return {
        tone: 'danger',
        icon: 'i-stop',
        labelKey: 'skills.scanBlocked',
        bodyKey: 'skills.scanBlockedBody',
      };
  }
}

export interface PermissionDiff {
  added: string[];
  removed: string[];
  changed: boolean;
}

/**
 * §7.4: permissions must never be inherited silently. `previousPermissions` is
 * the set the user actually approved, so any difference is a fresh consent.
 */
export function permissionDiff(skill: Skill): PermissionDiff {
  const previous = skill.previousPermissions;
  if (!previous) return { added: [], removed: [], changed: false };
  const added = skill.permissions.filter((permission) => !previous.includes(permission));
  const removed = previous.filter((permission) => !skill.permissions.includes(permission));
  return { added, removed, changed: added.length > 0 || removed.length > 0 };
}

export function sortSkills(skills: readonly Skill[], sort: SkillSort): Skill[] {
  const copy = [...skills];
  copy.sort((a, b) => {
    switch (sort) {
      case 'installs':
        return b.installs - a.installs || a.name.localeCompare(b.name);
      case 'newest':
        return latestRelease(b) - latestRelease(a) || a.name.localeCompare(b.name);
      default:
        return b.rating - a.rating || b.installs - a.installs || a.name.localeCompare(b.name);
    }
  });
  return copy;
}

export function matchesQuery(skill: Skill, query: string, extra: readonly string[] = []): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  // Raw (seed) fields are kept so English keywords still match in the Chinese UI,
  // and `extra` carries the localized copy of the skill for the current locale.
  const haystack = [...extra, skill.name, skill.developer, skill.description, skill.category, ...skill.permissions]
    .join(' ')
    .toLowerCase();
  return haystack.includes(needle);
}
