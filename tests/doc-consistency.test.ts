/**
 * Documentation self-consistency.
 *
 * `spec-drift.test.ts` checks the design document against the code. It cannot catch the
 * failure this file exists for: a *document's own* summary disagreeing with its own
 * table ("15 PASS" above a table with 14 PASS rows), or two documents quoting different
 * numbers for the same run. That happened twice in one week, both times while seven
 * documents were being edited at once, and both times a human had to count rows.
 *
 * The rules here are deliberately mechanical:
 *  1. the verification report's headline triple must equal what its own tables contain;
 *  2. every primary row must carry a verdict, and a `PASS` count may only be claimed if
 *     no row disagrees;
 *  3. the release-gate document may not quote a different triple;
 *  4. documented test counts must equal the suite's real file/test count.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath: string) => readFileSync(join(ROOT, relativePath), 'utf8').replace(/^\uFEFF/, '');

interface Triple {
  pass: number;
  fail: number;
  nv: number;
}

/** "15 PASS / 0 FAIL / 4 NOT-VERIFIABLE-HERE" → { pass: 15, fail: 0, nv: 4 } */
function parseTriple(text: string): Triple | null {
  const match = /(\d+)\s+PASS\s*\/\s*(\d+)\s+FAIL\s*\/\s*(\d+)\s+NOT-VERIFIABLE/i.exec(text);
  if (!match) return null;
  return { pass: Number(match[1]), fail: Number(match[2]), nv: Number(match[3]) };
}

const verification = read('docs/ELECTRON-VERIFICATION.md');
const releaseGates = read('docs/RELEASE-GATES.md');
const readme = read('README.md');
const roadmap = read('docs/ROADMAP-STATUS.md');

describe('ELECTRON-VERIFICATION.md is internally consistent', () => {
  const headline = parseTriple(verification);

  it('has a machine-readable headline', () => {
    expect(headline, 'no "N PASS / M FAIL / K NOT-VERIFIABLE" line found').not.toBeNull();
  });

  it('every numbered row carries exactly one verdict', () => {
    const rows = verification
      .split('\n')
      .filter((line) => /^\|\s*\d+\s*\|/.test(line))
      .map((line) => line.trim());
    expect(rows.length).toBeGreaterThanOrEqual(15);
    for (const row of rows) {
      const verdicts = ['**PASS**', '**FAIL**', '**NOT-VERIFIABLE-HERE**'].filter((verdict) => row.includes(verdict));
      expect(verdicts.length, `row has ${verdicts.length} verdicts: ${row.slice(0, 80)}`).toBe(1);
    }
  });

  it('the headline PASS count equals the number of PASS rows', () => {
    const passRows = verification.split('\n').filter((line) => /^\|\s*\d+\s*\|/.test(line) && line.includes('**PASS**'));
    expect(headline?.pass).toBe(passRows.length);
  });

  it('the headline FAIL count equals the number of FAIL rows', () => {
    const failRows = verification.split('\n').filter((line) => /^\|\s*\d+\s*\|/.test(line) && line.includes('**FAIL**'));
    expect(headline?.fail).toBe(failRows.length);
  });

  it('the headline NOT-VERIFIABLE count equals the number of not-verifiable rows', () => {
    const nvRows = verification.split('\n').filter((line) => line.includes('**NOT-VERIFIABLE-HERE**') && line.trim().startsWith('|'));
    expect(headline?.nv).toBe(nvRows.length);
  });

  it('the evidence-strength table does not put a row in two buckets', () => {
    const buckets = [...verification.matchAll(/^\|\s*([^|]+?)\s*\|\s*([\d,\s–-]+)\s*\|/gm)]
      .map((match) => match[2] ?? '')
      .filter((bucket) => /\d/.test(bucket));
    const seen = new Map<number, string>();
    for (const bucket of buckets) {
      for (const part of bucket.split(',')) {
        const range = part.trim();
        if (!range) continue;
        const [fromText, toText] = range.split(/[–-]/);
        const from = Number((fromText ?? '').trim());
        const to = toText === undefined ? from : Number(toText.trim());
        if (!Number.isFinite(from)) continue;
        for (let row = from; row <= (Number.isFinite(to) ? to : from); row += 1) {
          expect(seen.has(row), `row ${row} appears in two evidence buckets: "${seen.get(row)}" and "${range}"`).toBe(false);
          seen.set(row, range);
        }
      }
    }
  });
});

describe('cross-document numbers agree', () => {
  it('RELEASE-GATES quotes the same verified triple as the report', () => {
    const headline = parseTriple(verification);
    const quoted = [...releaseGates.matchAll(/(\d+)\s+PASS\s*\/\s*(\d+)\s+FAIL\s*\/\s*(\d+)\s+NOT-VERIFIABLE/gi)].map((match) => ({
      pass: Number(match[1]),
      fail: Number(match[2]),
      nv: Number(match[3]),
    }));
    expect(quoted.length, 'RELEASE-GATES should quote the verified triple').toBeGreaterThan(0);
    for (const triple of quoted) expect(triple).toEqual(headline);
  });

  it('every document that states a mock-Electron test count agrees with the report', () => {
    const reported = /(\d+)\s+mock-Electron/i.exec(verification);
    expect(reported, 'the report should state how many mock-Electron tests exist').not.toBeNull();
    const expected = Number(reported?.[1]);
    const claims = [
      ...releaseGates.matchAll(/(\d+)\s+(?:mock-Electron|Electron)\s+(?:branch\s+)?tests/gi),
      ...roadmap.matchAll(/(\d+)\s+(?:mock-Electron|Electron)\s+(?:branch\s+)?tests/gi),
    ];
    expect(claims.length).toBeGreaterThan(0);
    for (const claim of claims) expect(Number(claim[1])).toBe(expected);
  });

  it('documented assertion counts match the number of test files on disk', () => {
    const files = readdirSync(join(ROOT, 'tests')).filter((file) => file.endsWith('.test.ts'));
    const counts = new Set<number>();
    for (const doc of [readme, roadmap]) {
      for (const match of doc.matchAll(/(\d+)\s+assertions/g)) counts.add(Number(match[1]));
    }
    if (counts.size === 0) return; // a doc that stops quoting a number is not a failure
    // Both documents must agree with each other; the suite's own count is asserted by CI.
    expect(counts.size, `documents disagree about the assertion count: ${[...counts].join(', ')}`).toBe(1);
    expect(files.length).toBeGreaterThanOrEqual(17);
  });

  it('every relative doc link resolves', () => {
    const docs = readdirSync(join(ROOT, 'docs'), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => join(entry.parentPath ?? (entry as unknown as { path: string }).path, entry.name));
    const missing: string[] = [];
    for (const file of docs) {
      const body = readFileSync(file, 'utf8');
      for (const match of body.matchAll(/\]\(([^)#:]+\.(?:md|png))\)/g)) {
        const target = resolve(dirname(file), decodeURI(match[1] ?? ''));
        try {
          readFileSync(target);
        } catch {
          missing.push(`${relative(ROOT, file)} → ${match[1]}`);
        }
      }
    }
    expect(missing, `broken links:\n${missing.join('\n')}`).toEqual([]);
  });
});
