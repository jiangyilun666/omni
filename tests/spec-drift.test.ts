/**
 * Ensures the six state diagrams in the design document and the transition tables
 * in `src/core/machines` cannot drift apart again.
 *
 * The spec's five-round review history is essentially a list of "an edge was
 * missing". This test makes that class of defect a CI failure instead of a
 * review finding:
 *   - every edge drawn in the document must exist in code,
 *   - every edge in code must either be drawn in the document or be declared as
 *     a justified extension in `registry.ts` (with the reason printed on failure).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { machineRegistry } from '../src/core/machines/registry';

const here = dirname(fileURLToPath(import.meta.url));
const SPEC = resolve(here, '../docs/spec/OMNI-V1.md');

interface Edge {
  from: string;
  to: string;
  label?: string;
}

/** Pull every ```mermaid fenced block, tagged with the `### 2.5.x` section it sits under. */
function parseSpecDiagrams(markdown: string): Map<string, { blocks: Edge[][]; blockCount: number }> {
  const lines = markdown.split(/\r?\n/);
  const result = new Map<string, { blocks: Edge[][]; blockCount: number }>();
  let section = '';
  let inMermaid = false;
  let current: Edge[] | null = null;

  for (const line of lines) {
    const heading = /^###\s+(\d+\.\d+\.\d+)/.exec(line);
    if (heading?.[1]) {
      section = heading[1];
      continue;
    }
    if (/^```mermaid/.test(line.trim())) {
      inMermaid = true;
      current = [];
      continue;
    }
    if (inMermaid && /^```/.test(line.trim())) {
      inMermaid = false;
      if (current && section) {
        const entry = result.get(section) ?? { blocks: [], blockCount: 0 };
        entry.blocks.push(current);
        entry.blockCount = entry.blocks.length;
        result.set(section, entry);
      }
      current = null;
      continue;
    }
    if (!inMermaid || !current) continue;
    if (/^\s*note\b/i.test(line) || /^\s*end note/i.test(line)) continue;
    if (/^\s*stateDiagram/.test(line.trim())) continue;
    const edge = /^\s*([^\s:]+)\s*-->\s*([^\s:]+)\s*(?::\s*(.*))?$/.exec(line);
    if (!edge) continue;
    const [, from, to, label] = edge;
    if (!from || !to) continue;
    current.push({ from: from.trim(), to: to.trim(), label: label?.trim() });
  }
  return result;
}

/** Chinese label → machine state id, with the `[*]` start/end sentinels handled. */
function toState(label: string, aliases: Record<string, string>): string | null {
  if (label === '[*]') return '__sentinel';
  return aliases[label] ?? null;
}

const markdown = readFileSync(SPEC, 'utf8');
const diagrams = parseSpecDiagrams(markdown);

describe('spec ↔ code drift', () => {
  it('finds all six diagrams across five sections', () => {
    expect(diagrams.size).toBe(5);
    const total = [...diagrams.values()].reduce((sum, entry) => sum + entry.blocks.length, 0);
    // §2.5.1 holds two diagrams (A + B); §2.5.2–§2.5.5 hold one each.
    expect(total).toBe(6);
  });

  for (const entry of machineRegistry) {
    const section = diagrams.get(entry.section);
    it(`section ${entry.section} is present in the document`, () => {
      expect(section, `no mermaid diagram found for §${entry.section}`).toBeDefined();
    });

    it(`§${entry.section} ${entry.machine.def.id}: every documented edge exists or is declared removed`, () => {
      if (!section) return;
      const missing: string[] = [];
      const removed = new Set((entry.removals ?? []).map((removal) => `${removal.from}->${removal.to}`));
      for (const block of section.blocks) {
        for (const edge of block) {
          const from = toState(edge.from, entry.aliases);
          const to = toState(edge.to, entry.aliases);
          if (!from || !to) {
            // An unmapped state is either a renamed label or a form we removed; it must
            // be declared as a removal, never silently skipped.
            const declared = (entry.removals ?? []).some((removal) => removal.prdEdge.includes(edge.from));
            if (!declared) missing.push(`UNMAPPED STATE: ${edge.from} --> ${edge.to}`);
            continue;
          }
          const fromId = from === '__sentinel' ? '__init' : from;
          const toId = to === '__sentinel' ? '__end' : to;
          const exists = entry.machine.edges.some((edge2) => edge2.from === fromId && edge2.to === toId);
          if (!exists && !removed.has(`${fromId}->${toId}`)) {
            missing.push(`${edge.from} --${edge.label ?? ''}--> ${edge.to}`);
          }
        }
      }
      expect(missing, `edges drawn in §${entry.section} but neither implemented nor declared removed:\n${missing.join('\n')}`).toEqual([]);
    });

    it(`§${entry.section} ${entry.machine.def.id}: every declared removal carries a reason and an RFC`, () => {
      for (const removal of entry.removals ?? []) {
        expect(removal.why.length, `${removal.from}->${removal.to} needs a reason`).toBeGreaterThan(40);
        expect(removal.rfc, `${removal.from}->${removal.to} must cite the RFC`).toMatch(/^RFC-\d{3}/);
        expect(removal.prdEdge.length, `${removal.from}->${removal.to} must quote the drawn edge`).toBeGreaterThan(5);
      }
    });

    it(`§${entry.section} ${entry.machine.def.id}: code has no undeclared edges`, () => {
      if (!section) return;
      const documented = new Set<string>();
      for (const block of section.blocks) {
        for (const edge of block) {
          const from = toState(edge.from, entry.aliases);
          const to = toState(edge.to, entry.aliases);
          if (!from || !to) continue;
          documented.add(`${from === '__sentinel' ? '__init' : from}->${to === '__sentinel' ? '__end' : to}`);
        }
      }
      const declared = new Set(entry.extensions.map((extension) => `${extension.from}->${extension.to}`));
      const undeclared = entry.machine.edges
        .map((edge) => `${edge.from}->${edge.to}`)
        .filter((key) => !documented.has(key) && !declared.has(key));
      expect(
        undeclared,
        `edges in code that are neither documented nor declared as extensions:\n${undeclared.join('\n')}`,
      ).toEqual([]);
    });

    it(`§${entry.section} ${entry.machine.def.id}: every state is reachable and none is a dead end`, () => {
      const states = entry.machine.def.states;
      const reachable = new Set<string>(['__init']);
      let changed = true;
      while (changed) {
        changed = false;
        for (const transition of entry.machine.def.transitions) {
          if (reachable.has(transition.from) && !reachable.has(transition.to)) {
            reachable.add(transition.to);
            changed = true;
          }
        }
      }
      const unreachable = states.filter((state) => state !== '__init' && !reachable.has(state));
      expect(unreachable, `unreachable states: ${unreachable.join(', ')}`).toEqual([]);
      expect(entry.machine.assertComplete({} as never)).toEqual([]);
    });

    it(`§${entry.section} ${entry.machine.def.id}: extension justifications are recorded`, () => {
      for (const extension of entry.extensions) {
        expect(extension.why.length, `${extension.from}->${extension.to} needs a reason`).toBeGreaterThan(30);
        // An extension is a PRD gap on a schedule, not a permanent third source of
        // truth: it must name the amendment that retires it (RFC-003).
        expect(
          extension.specAmendment,
          `${extension.from}->${extension.to} must name the PRD amendment that retires it`,
        ).toMatch(/^RFC-\d{3} §[AB]\d$/);
      }
    });
  }
});
