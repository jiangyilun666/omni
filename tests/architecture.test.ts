/**
 * Architecture rules that a review would otherwise have to catch by eye.
 *
 * Each of these encodes a defect that actually shipped during the build (the stale
 * `useMemo`, the direct state write, a stray colour literal), so the test suite —
 * not a reviewer — is what stops them coming back.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasKey } from '../src/core/i18n';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const SRC = join(ROOT, 'src');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'release', 'tmp', 'coverage', '.vite']);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    // Skipping these is not an optimisation detail: recursing into node_modules made
    // the doc-encoding test take 5–7 s and blow the vitest timeout on Windows.
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = walk(SRC);
const source = (file: string) => readFileSync(file, 'utf8');

/**
 * Comments are prose, not code. Scanning them produced a false positive on the word
 * "fetch (" in a doc comment, so every rule below looks at stripped source.
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}
const code = (file: string) => stripComments(source(file));
const featureFiles = files.filter((file) => file.includes('/features/') || file.includes('\\features\\'));
const styleFiles = files.filter((file) => file.endsWith('.css'));
const codeFiles = files.filter((file) => /\.(ts|tsx)$/.test(file));

describe('architecture rules', () => {
  it('no feature calls fetch/XHR directly — only core/net/transport.ts may', () => {
    const offenders = codeFiles
      .filter((file) => !file.endsWith(join('core', 'net', 'transport.ts')))
      .filter((file) => /\bfetch\s*\(|XMLHttpRequest|new WebSocket/.test(code(file)))
      .map((file) => relative(ROOT, file));
    expect(offenders, `network calls outside the transport: ${offenders.join(', ')}`).toEqual([]);
  });

  it('no feature mutates store state directly', () => {
    const offenders = featureFiles
      .filter((file) => /store\.state\.[A-Za-z]+\s*=[^=]/.test(code(file)))
      .map((file) => relative(ROOT, file));
    expect(offenders, `direct state writes: ${offenders.join(', ')}`).toEqual([]);
  });

  /**
   * The store mutates one stable object, so `useMemo`/`useCallback` keyed on `state`
   * never re-runs. That shipped once (approvals inbox froze); it must not again.
   */
  it('no memo is keyed on the store state object itself (aliases included)', () => {
    const offenders: string[] = [];
    for (const file of codeFiles) {
      const text = code(file);
      // Any `const alias = useAppState((s) => s)` hands out the whole stable object.
      const aliases = new Set<string>(['state']);
      for (const match of text.matchAll(/(?:const|let)\s+(\w+)\s*=\s*useAppState\(\s*\(\s*\w+\s*\)\s*=>\s*\w+\s*\)/g)) {
        if (match[1]) aliases.add(match[1]);
      }
      const pattern = /use(?:Memo|Callback)\([\s\S]{0,2000}?\}\s*,\s*\[([^\]]*)\]\s*\)/g;
      for (const match of text.matchAll(pattern)) {
        const deps = (match[1] ?? '').split(',').map((dep) => dep.trim());
        const bad = deps.find((dep) => aliases.has(dep));
        if (bad) offenders.push(`${relative(ROOT, file)} :: dep "${bad}"`);
      }
    }
    expect(offenders, `memos keyed on the stable state object: ${offenders.join(' | ')}`).toEqual([]);
  });

  it('stylesheets use tokens only — no colour literals', () => {
    const offenders: string[] = [];
    for (const file of styleFiles) {
      // tokens.css *is* the palette; it is the one file allowed to hold literals.
      if (file.endsWith('tokens.css')) continue;
      const lines = source(file).split(/\r?\n/);
      lines.forEach((line, index) => {
        if (/#[0-9a-f]{3,8}\b/i.test(line) && !/^\s*\/\*|^\s*\*/.test(line)) {
          offenders.push(`${relative(ROOT, file)}:${index + 1} ${line.trim()}`);
        }
      });
    }
    // The one allowed exception is the white thumb of the switch primitive, which
    // must read the same in both themes.
    const filtered = offenders.filter((entry) => !/switch__thumb|^.*:\s*background:\s*#fff/.test(entry));
    expect(filtered, `colour literals in CSS:\n${filtered.join('\n')}`).toEqual([]);
  });

  /**
   * Docs must be UTF-8 **with BOM** and LF. Without the BOM, Windows viewers that fall
   * back to the legacy codepage render "—" as "тАФ" and Chinese as "ф╕╗чкЧхПг" — the
   * mojibake reported on DECISIONS.md. The bytes were fine; the signal was missing.
   */
  it('markdown docs are UTF-8 with BOM and LF endings', () => {
    const markdown = walk(ROOT).filter((file) => file.endsWith('.md') && !file.includes('node_modules'));
    const offenders: string[] = [];
    for (const file of markdown) {
      const raw = readFileSync(file, 'utf8');
      if (!raw.startsWith('\uFEFF')) offenders.push(`${relative(ROOT, file)}: no BOM`);
      if (raw.includes('\r\n')) offenders.push(`${relative(ROOT, file)}: CRLF`);
    }
    expect(markdown.length).toBeGreaterThan(8);
    expect(offenders, offenders.join(', ')).toEqual([]);
  });

  /**
   * The mirror image of the doc rule: a BOM belongs on markdown (it is the signal that
   * makes legacy Windows viewers decode UTF-8 correctly) and NOWHERE ELSE. A BOM in a
   * .ts/.tsx/.css file breaks bundlers, `#!/` scripts and diff tooling, so this asserts
   * it never spreads.
   */
  it('source files carry no BOM', () => {
    const sources = files.filter((file) => /\.(ts|tsx|css|cjs|mjs|json)$/.test(file));
    const offenders = sources.filter((file) => readFileSync(file, 'utf8').startsWith('\uFEFF')).map((file) => relative(ROOT, file));
    expect(sources.length).toBeGreaterThan(100);
    expect(offenders, `BOM in source: ${offenders.join(', ')}`).toEqual([]);
  });

  /**
   * Adding a navigation surface is a product decision, not a default. Every item must say
   * whether it belongs to the main path or to the power-user path; a missing `minMode`
   * would silently show a pro surface to a standard-mode user.
   */
  it('every nav item declares minMode, and standard mode keeps the main path', async () => {
    const nav = await import('../src/app/Sidebar');
    const standard = nav.visibleGroups('standard', false);
    const pro = nav.visibleGroups('pro', false);

    for (const group of nav.navGroups(false)) {
      for (const item of group.items) {
        expect(item.minMode, `nav item "${item.route}" has no minMode`).toMatch(/^(standard|pro)$/);
      }
    }

    const standardRoutes = standard.flatMap((group) => group.items.map((item) => item.route));
    const proRoutes = pro.flatMap((group) => group.items.map((item) => item.route));

    // The main path is exactly the loop the product is built around.
    expect(standardRoutes).toEqual(['chat', 'tasks', 'approvals', 'agents', 'help', 'settings']);
    // Pro is a superset: nothing disappears when the user upgrades.
    for (const route of standardRoutes) expect(proRoutes).toContain(route);
    expect(proRoutes.length).toBeGreaterThan(standardRoutes.length);
  });

  it('no emoji anywhere in the source (design language §5.1)', () => {
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
    const offenders = codeFiles.filter((file) => emoji.test(source(file))).map((file) => relative(ROOT, file));
    expect(offenders, `emoji found in: ${offenders.join(', ')}`).toEqual([]);
  });

  /**
   * §8.4 promises that every error code has an actionable message; §9.3 promises the
   * error states are operable. This checks the first half mechanically.
   */
  it('every documented error code has copy', () => {
    const documented = /^(PERM|NET|MODEL|CONN|APPR|ROLLBACK|SEC|FLOW)_[A-Z0-9_]+$/;
    // Upper-snake constants that are not error codes: an internal sentinel thrown by
    // the deterministic provider (it has no stream), reviewed during integration.
    const notAnErrorCode = new Set(['MODEL_PROVIDER_DETERMINISTIC']);
    const codes = new Set<string>();
    for (const file of codeFiles) {
      for (const match of source(file).matchAll(/'([A-Z][A-Z0-9]*_[A-Z0-9_]+)'/g)) {
        const code = match[1] as string;
        if (documented.test(code) && !notAnErrorCode.has(code)) codes.add(code);
      }
    }
    expect(codes.size, 'expected to find error codes in the source').toBeGreaterThan(10);
    const missing = [...codes].filter((code) => !hasKey('en', `error.${code}`) || !hasKey('zh', `error.${code}`));
    expect(missing, `error codes without copy: ${missing.join(', ')}`).toEqual([]);
  });

  it('every user-visible string goes through the dictionary', () => {
    // A crude but effective guard against JSX prose sneaking past i18n: a text node
    // of four or more Latin letters directly inside JSX is suspicious unless it is
    // inside a t() call, a comment, or a known proper noun.
    const suspicious: string[] = [];
    for (const file of codeFiles) {
      const text = code(file);
      const jsxText = text.match(/>\s*([A-Z][a-z]{3,}(?:\s+[a-z]{2,}){2,})\s*</g) ?? [];
      for (const fragment of jsxText) {
        if (/Omni|GitHub|Gmail|Notion|Gitea|OAuth|Post-V1|Q4_K_M/.test(fragment)) continue;
        suspicious.push(`${relative(ROOT, file)} :: ${fragment.trim()}`);
      }
    }
    expect(suspicious, `untranslated JSX prose:\n${suspicious.join('\n')}`).toEqual([]);
  });
});
