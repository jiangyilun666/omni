#!/usr/bin/env node
/**
 * Normalises every Markdown file to UTF-8 **with BOM** and LF endings.
 *
 * Why: the docs were UTF-8 without a BOM and (because they were written through
 * Windows text mode) with CRLF endings. Windows viewers that fall back to the legacy
 * OEM/ANSI codepage when no BOM is present decoded "—" as "тАФ" and Chinese as
 * "ф╕╗чкЧхПг". The bytes were always valid UTF-8; the *signal* that they are UTF-8 was
 * missing. A BOM is that signal, and LF keeps diffs stable.
 *
 *   node tools/normalize-docs.mjs          # rewrite
 *   node tools/normalize-docs.mjs --check  # exit 1 if any file is not normalised
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const checkOnly = process.argv.includes('--check');
const BOM = '\uFEFF';

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'release' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith('.md')) out.push(full);
  }
  return out;
}

const files = walk(repo);
const dirty = [];
for (const file of files) {
  const raw = readFileSync(file, 'utf8');
  const body = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const normalised = BOM + body;
  if (normalised !== raw) {
    dirty.push(relative(repo, file));
    if (!checkOnly) writeFileSync(file, normalised, 'utf8');
  }
}

if (checkOnly) {
  if (dirty.length > 0) {
    console.error(`not normalised (run: pnpm normalize:docs):\n  ${dirty.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`docs ok (${files.length} markdown files, UTF-8 with BOM, LF)`);
} else {
  console.log(dirty.length === 0 ? 'already normalised' : `normalised ${dirty.length} file(s)`);
}
