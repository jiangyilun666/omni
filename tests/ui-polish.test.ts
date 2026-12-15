/**
 * Layout invariants that have already regressed once.
 *
 * These are cheap CSS assertions, not pixel tests: the point is that the specific rule
 * that caused a user-visible defect (labels clipped into a column when the sidebar is
 * collapsed; a segmented control squeezing its label into one character per line) cannot
 * silently come back.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shellCss = readFileSync(join(ROOT, 'src/app/shell.css'), 'utf8');
const uiCss = readFileSync(join(ROOT, 'src/design/ui.css'), 'utf8');

describe('collapsed sidebar', () => {
  it('hides labels instead of giving them a 36px box', () => {
    const block = /\.app--collapsed \.nav__label[\s\S]*?\{([^}]*)\}/.exec(shellCss)?.[1] ?? '';
    expect(block).toContain('display: none');
    expect(block).not.toContain('width:');
  });

  it('keeps the collapsed new-chat button sized like a square', () => {
    expect(shellCss).toMatch(/\.app--collapsed \.nav__newchat--icon\s*\{[^}]*width:\s*var\(--newchat-h\)/);
  });
});

describe('horizontal controls never stack their label vertically', () => {
  it('segmented items refuse to wrap and refuse to shrink', () => {
    const block = /\.segmented__item\s*\{([^}]*)\}/.exec(uiCss)?.[1] ?? '';
    expect(block).toContain('white-space: nowrap');
    expect(block).toContain('flex: none');
  });

  it('chips are nowrap too', () => {
    const block = /\.chip\s*\{([^}]*)\}/.exec(uiCss)?.[1] ?? '';
    expect(block).toContain('white-space: nowrap');
  });
});

describe('capability chips use the accessible ink colour', () => {
  it('agents.css does not put --accent on --accent-weak', () => {
    const agentsCss = readFileSync(join(ROOT, 'src/features/agents/agents.css'), 'utf8');
    const block = /\.ag-abil\s*\{([^}]*)\}/.exec(agentsCss)?.[1] ?? '';
    expect(block).toContain('color: var(--accent-ink)');
  });
});
