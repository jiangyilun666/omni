#!/usr/bin/env node
/**
 * Regenerates `docs/generated/machines.md` from the transition tables.
 *
 * The tables are TypeScript with bundler resolution, so the generation runs inside
 * the project's own test pipeline (vitest) instead of dragging in a second toolchain:
 * this script simply asks vitest to rewrite the file with UPDATE_MACHINES=1.
 * `tests/generated.test.ts` is the same code path with the comparison on, so a stale
 * file fails `pnpm test` in CI.
 *
 *   pnpm gen:machines            rewrite the file
 *   pnpm check:machines          fail if it is stale
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vitest = join(repo, 'node_modules', '.bin', process.platform === 'win32' ? 'vitest.cmd' : 'vitest');

if (!existsSync(vitest)) {
  console.error(`vitest not found at ${vitest} — run pnpm install first`);
  process.exit(2);
}

const checkOnly = process.argv.includes('--check');
const result = spawnSync(vitest, ['run', 'tests/generated.test.ts', '--reporter=basic'], {
  cwd: repo,
  stdio: 'inherit',
  // Without UPDATE_MACHINES the test compares instead of rewriting, which is the
  // check CI runs.
  env: checkOnly ? { ...process.env } : { ...process.env, UPDATE_MACHINES: '1' },
  shell: process.platform === 'win32',
});

process.exit(result.status ?? 1);
