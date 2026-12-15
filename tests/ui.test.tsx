/**
 * UI-level invariants that the design document states as hard requirements:
 * exactly 71 icons (§5.6) and a complete second locale (global-product decision).
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ICON_IDS, Icon } from '../src/design/Icon';
import { allKeys, dictionaryFor } from '../src/core/i18n';

// Importing every string table registers it, which is how the app behaves too.
const tables = import.meta.glob('../src/{app,features}/**/strings.ts', { eager: true });
// Side-effect modules only; the value is unused.
void tables;

const PLURAL = /\{\w+,\s*plural,\s*(?:[^{}]|\{[^{}]*\})*\}/g;
const PLACEHOLDER = /\{(\w+)\}/g;

/** Collapse ICU plural blocks to a bare `{name}` before comparing placeholders. */
function placeholders(template: string): string[] {
  const flattened = template.replace(PLURAL, (block) => `{${(/^\{(\w+)/.exec(block)?.[1]) ?? 'x'}}`);
  return [...flattened.matchAll(PLACEHOLDER)].map((match) => match[1] as string).sort();
}

describe('icon set (§5.6)', () => {
  it('ships exactly 71 unique ids', () => {
    expect(ICON_IDS.length).toBe(71);
    expect(new Set(ICON_IDS).size).toBe(71);
  });

  it('has no duplicate or wildcard ids', () => {
    for (const id of ICON_IDS) {
      expect(id).toMatch(/^i-[a-z]+(-[a-z]+)*$/);
    }
  });

  it('uses ids that the removed/renamed list requires', () => {
    expect(ICON_IDS).toContain('i-at');
    expect(ICON_IDS).toContain('i-arrow-right');
    expect(ICON_IDS).not.toContain('i-chev');
  });

  it.each(ICON_IDS)('%s renders linear geometry with no fill and no emoji', (id) => {
    const markup = renderToStaticMarkup(<Icon name={id} size={20} />);
    expect(markup).toContain('viewBox="0 0 24 24"');
    expect(markup).toContain('stroke="currentColor"');
    expect(markup).toMatch(/<(path|circle|rect|ellipse|line|polyline)/);
    expect(markup).not.toContain('fill="url(');
    // Crude but effective emoji guard.
    expect(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(markup)).toBe(false);
  });
});

describe('localisation completeness', () => {
  const en = dictionaryFor('en');
  const zh = dictionaryFor('zh');

  it('registers feature tables', () => {
    expect(allKeys().length).toBeGreaterThan(150);
  });

  it('has identical key sets in English and Simplified Chinese', () => {
    const enKeys = new Set(Object.keys(en));
    const zhKeys = new Set(Object.keys(zh));
    const missingZh = [...enKeys].filter((key) => !zhKeys.has(key));
    const missingEn = [...zhKeys].filter((key) => !enKeys.has(key));
    expect(missingZh, `missing Chinese translations: ${missingZh.join(', ')}`).toEqual([]);
    expect(missingEn, `missing English translations: ${missingEn.join(', ')}`).toEqual([]);
  });

  it('has no empty strings', () => {
    for (const [key, value] of Object.entries(en)) {
      expect(value.trim().length, `empty English string: ${key}`).toBeGreaterThan(0);
    }
    for (const [key, value] of Object.entries(zh)) {
      expect(value.trim().length, `empty Chinese string: ${key}`).toBeGreaterThan(0);
    }
  });

  it('keeps interpolation placeholders consistent across locales', () => {
    const mismatched: string[] = [];
    for (const key of Object.keys(en)) {
      const a = placeholders(en[key] ?? '');
      const b = placeholders(zh[key] ?? '');
      if (a.join(',') !== b.join(',')) mismatched.push(`${key}: en{${a.join(',')}} zh{${b.join(',')}}`);
    }
    expect(mismatched).toEqual([]);
  });

  it('translates Chinese to actual Han characters (no copy-paste English)', () => {
    const suspicious: string[] = [];
    for (const [key, value] of Object.entries(zh)) {
      if (/[\u4e00-\u9fff]/.test(value)) continue;
      // Strip placeholders, URLs, emails, hosts and known proper nouns, then see
      // whether any prose is left over. Placeholders and hosts are not prose.
      const stripped = value
        .replace(/\{[^}]*\}/g, ' ')
        .replace(/#[0-9a-f]{3,8}\b/gi, ' ')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/\S+@\S+/g, ' ')
        .replace(/\b[\w.-]+\.(com|internal|io|dev|org|net)\b/gi, ' ')
        .replace(/\b(Omni|GitHub|Gmail|Notion|Gitea|OAuth|API|Q4_K_M|MB|GB|SSO|MCP|A2A|JSON|URL|id|p0|P0)\b/g, ' ')
        .replace(/[\s·:;,./|()\-–—]+/g, ' ')
        .trim();
      if (stripped.length >= 4) suspicious.push(`${key} = ${value}`);
    }
    expect(suspicious, `untranslated Chinese entries: ${suspicious.join(' | ')}`).toEqual([]);
  });
});
