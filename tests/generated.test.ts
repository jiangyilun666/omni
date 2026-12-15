/**
 * Freshness test for the generated lifecycle reference.
 *
 * The five transition tables are the single source; the mermaid diagrams and the
 * §14.3 migration matrix in `docs/generated/machines.md` are derived from them. This
 * test fails when the committed file is stale, which is what replaces the old
 * three-way hand maintenance (PRD diagram + §14.3 table + code).
 *
 *   pnpm gen:machines      # rewrite the file
 *   pnpm test              # fail if it is out of date
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitMachinesDocument, machineSummary } from '../src/core/machines/emit';
import { machineRegistry } from '../src/core/machines/registry';

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../docs/generated/machines.md');
const generated = emitMachinesDocument(machineRegistry);

describe('generated lifecycle reference', () => {
  it('is up to date with the transition tables', () => {
    if (process.env.UPDATE_MACHINES === '1') {
      mkdirSync(dirname(target), { recursive: true });
      // Written the same way `normalize-docs` writes every other markdown file.
      writeFileSync(target, `\uFEFF${generated.replace(/\r\n/g, '\n')}`);
    }
    // `tools/normalize-docs.mjs` owns the BOM (it is what makes Windows viewers decode
    // the file correctly), so the comparison is against the body, not the byte prefix.
    const committed = readFileSync(target, 'utf8').replace(/^\uFEFF/, '');
    expect(
      committed,
      'docs/generated/machines.md is stale — run: pnpm gen:machines',
    ).toBe(generated);
  });

  it('summarises the same shape the design document claims (5 machines / 6 diagrams)', () => {
    const summary = machineSummary(machineRegistry);
    expect(summary.machines).toBe(5);
    expect(summary.diagrams).toBe(6);
    expect(summary.transitions).toBeGreaterThan(100);
    expect(summary.extensions).toBeGreaterThanOrEqual(10);
  });

  it('keeps every machine deterministic (same input, same bytes)', () => {
    expect(emitMachinesDocument(machineRegistry)).toBe(emitMachinesDocument(machineRegistry));
  });

  it('documents every declared extension with a reason', () => {
    const text = emitMachinesDocument(machineRegistry);
    for (const entry of machineRegistry) {
      for (const extension of entry.extensions) {
        expect(text).toContain(`${extension.from} → ${extension.to}`);
      }
    }
  });
});
