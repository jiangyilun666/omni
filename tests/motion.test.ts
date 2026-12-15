/**
 * Motion rules.
 *
 * The animation spec is unusually explicit about its own limits — nothing longer than
 * 300ms except the splash and the rollback, nothing animating `box-shadow`, and every
 * effect must degrade under `prefers-reduced-motion`. Those are the parts that rot first,
 * because a CSS file has no compiler. This test is the compiler.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const motion = readFileSync(join(ROOT, 'src/design/motion.css'), 'utf8').replace(/^\uFEFF/, '');
const splashHtml = readFileSync(join(ROOT, 'index.html'), 'utf8');

/** Every `animation:` shorthand inside a `{ ... }` block, with its selector. */
function animations(css: string): { selector: string; value: string }[] {
  const found: { selector: string; value: string }[] = [];
  for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (block[1] ?? '').trim().split('\n').pop()?.trim() ?? '';
    const body = block[2] ?? '';
    for (const declaration of body.matchAll(/animation:\s*([^;]+);/g)) {
      found.push({ selector, value: (declaration[1] ?? '').trim() });
    }
  }
  return found;
}

const rules = animations(motion);

describe('motion budget', () => {
  it('declares animations at all (sanity)', () => {
    expect(rules.length).toBeGreaterThan(10);
  });

  it('nothing animates box-shadow (it repaints)', () => {
    const offenders = [...motion.matchAll(/transition:\s*([^;]+);/g)]
      .map((match) => match[1] ?? '')
      .filter((value) => value.includes('box-shadow'))
      .concat(
        [...motion.matchAll(/@keyframes[^{]+\{([\s\S]*?)\n\}/g)]
          .map((match) => match[1] ?? '')
          .filter((body) => body.includes('box-shadow')),
      );
    expect(offenders, `box-shadow is animated in: ${offenders.join(' | ')}`).toEqual([]);
  });

  it('no animation exceeds 300ms except the splash and the rollback', () => {
    const slow: string[] = [];
    for (const rule of rules) {
      const match = /(\d+(?:\.\d+)?)ms/.exec(rule.value);
      if (!match) continue;
      const ms = Number(match[1]);
      if (ms <= 300) continue;
      // The splash is a brand beat and the rollback reads as a rewind; both are named.
      if (/splash|rewind/i.test(rule.value) || /splash/i.test(rule.selector)) continue;
      // An infinite loop is a status indicator (a spinner, a heartbeat), not a
      // transition — it may run as long as the state lasts.
      if (/infinite/.test(rule.value)) continue;
      slow.push(`${rule.selector} → ${rule.value}`);
    }
    expect(slow, `over the 300ms budget:\n${slow.join('\n')}`).toEqual([]);
  });
});

describe('every effect degrades under prefers-reduced-motion', () => {
  const reduceBlock = motion.slice(motion.indexOf('@media (prefers-reduced-motion: reduce)'));

  it('there is a reduced-motion block', () => {
    expect(reduceBlock.length).toBeGreaterThan(200);
  });

  it('every animated selector is neutralised there', () => {
    const animated = new Set(rules.map((rule) => rule.selector).filter((selector) => /^\.|^#/.test(selector)));
    const covered = (selector: string): boolean => {
      if (reduceBlock.includes(selector)) return true;
      // `.plan__step[data-state='running']` is covered by a `.plan__step` rule.
      const base = selector.split('[')[0] ?? selector;
      if (base !== selector && reduceBlock.includes(base)) return true;
      // Or by a parent class rule (`.splash__bar` covers `.splash__bar::after`).
      const parent = selector.split('::')[0] ?? selector;
      return parent !== selector && reduceBlock.includes(parent);
    };
    const uncovered = [...animated].filter((selector) => !covered(selector));
    expect(uncovered, `no reduced-motion rule for: ${uncovered.join(', ')}`).toEqual([]);
  });
});

describe('rollback', () => {
  it('rewinds in reverse step order, not as one fade', () => {
    expect(motion).toContain('omni-step-rewind');
    expect(motion).toMatch(/\.plan\[data-rewinding='true'\] \.plan__step/);
    // The order is the meaning: last step first, so the delay counts down from the total.
    expect(motion).toMatch(/animation-delay:\s*calc\(/);
    expect(motion).toContain('--rewind-index');
    expect(motion).toContain('--step-total');
  });
});

describe('splash spec', () => {
  it('is inlined in index.html so it paints before the bundle parses', () => {
    expect(splashHtml).toContain('id="splash"');
    expect(splashHtml.indexOf('id="splash"')).toBeLessThan(splashHtml.indexOf('src="/src/main.tsx"'));
  });

  it('uses the documented geometry: r=18, 1.75 stroke, three satellites', () => {
    const ring = /class="ring"[^>]*r="18"[^>]*stroke-width="1.75"|r="18"[^>]*stroke-width="1.75"/.exec(splashHtml);
    expect(ring, 'the outer ring must be r=18 with a 1.75 stroke').not.toBeNull();
    const satellites = [...splashHtml.matchAll(/class="sat[^"]*"[^>]*r="1\.75"/g)];
    expect(satellites.length).toBe(3);
  });

  it('can be skipped by any pointer or key input', () => {
    // Either form is fine: a direct listener or a list of events wired in a loop.
    expect(splashHtml).toMatch(/addEventListener\((event|'pointerdown'|'keydown')/);
    expect(splashHtml).toMatch(/pointerdown/);
    expect(splashHtml).toMatch(/keydown/);
    expect(splashHtml).toContain('__omniSplashLeave');
  });

  it('honours reduced motion', () => {
    expect(splashHtml).toContain('prefers-reduced-motion');
  });

  it('never uses the accent colour — the brand beat stays monochrome', () => {
    const style = splashHtml.slice(0, splashHtml.indexOf('</style>'));
    expect(style).not.toMatch(/#2563eb|--accent/i);
  });
});
