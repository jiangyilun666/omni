#!/usr/bin/env node
/**
 * Accessibility audit over every route, with axe-core.
 *
 * Why this exists: contrast is enforced numerically by the token tests and the layout is
 * covered by screenshots, but nothing has ever machine-checked the semantic layer —
 * headings, labels, ARIA, focus order, duplicate ids. `axe` does that, and it is the only
 * check in this repository that can find a class of bug no human review found.
 *
 *   node tools/a11y.cjs            # report
 *   node tools/a11y.cjs --block    # exit 1 on any serious/critical violation (CI gate)
 *   node tools/a11y.cjs --route settings
 *
 * Output: docs/a11y/report.json + a summary grouped by impact.
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { AxeBuilder } = require('@axe-core/playwright');
const { requireChrome } = require('./chrome.cjs');

const ROOT = path.resolve(__dirname, '..');
const URL_BASE = process.env.OMNI_URL || 'http://127.0.0.1:4741';
const OUT_DIR = path.join(ROOT, 'docs/a11y');
const args = process.argv.slice(2);
const BLOCK = args.includes('--block');
const only = args.includes('--route') ? args[args.indexOf('--route') + 1] : null;

// Same 18 surfaces as tools/routes.cjs. Kept here rather than extracted so the route
// sweep keeps working if this file is deleted — a duplicated list is easier to notice
// than an import that silently changes shape.
const ROUTES = [
  ['chat', {}],
  ['history', {}],
  ['search', {}],
  ['tasks', {}],
  ['task', { id: 'task-0001' }],
  ['approvals', {}],
  ['agents', {}],
  ['workbench', { id: 'agent-maya' }],
  ['flows', {}],
  ['observability', {}],
  ['memory', {}],
  ['skills', {}],
  ['credentials', {}],
  ['settings', {}],
  ['help', {}],
  ['backups', {}],
  ['developer', {}],
  ['org', {}],
];

const IMPACT_ORDER = { critical: 0, serious: 1, moderate: 2, minor: 3, null: 4 };

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({ executablePath: requireChrome(), headless: true, args: ['--no-sandbox'] });
  // axe-core/playwright requires a context created through `newContext()`.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(URL_BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__omni), null, { timeout: 20000 });
  // The boot splash is a real overlay: leaving it up means axe audits the splash, not the
  // surface under test.
  await page.evaluate(() => window.__omniSplashLeave?.()).catch(() => undefined);
  await page.waitForFunction(() => !document.getElementById('splash'), null, { timeout: 5000 }).catch(() => undefined);

  const report = [];
  for (const [route, params] of ROUTES) {
    if (only && route !== only) continue;
    await page.evaluate(([name, query]) => window.__omni.navigate(name, query), [route, params]);
    await page.waitForTimeout(350);
    const { violations, passes } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    report.push({
      route,
      passes: passes.length,
      violations: violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        nodes: violation.nodes.length,
        targets: violation.nodes.slice(0, 3).map((node) => node.target.join(' ')),
      })),
    });
    const counts = violations.reduce((acc, violation) => ({ ...acc, [violation.impact ?? 'null']: (acc[violation.impact ?? 'null'] ?? 0) + 1 }), {});
    console.log(`[a11y] ${route.padEnd(14)} ${violations.length} violations ${JSON.stringify(counts)}`);
  }

  await browser.close();

  const all = report.flatMap((entry) => entry.violations.map((violation) => ({ route: entry.route, ...violation })));
  const byRule = new Map();
  for (const violation of all) {
    const existing = byRule.get(violation.id) ?? { id: violation.id, impact: violation.impact, help: violation.help, routes: new Set(), nodes: 0 };
    existing.routes.add(violation.route);
    existing.nodes += violation.nodes;
    byRule.set(violation.id, existing);
  }
  const summary = [...byRule.values()]
    .map((rule) => ({ ...rule, routes: [...rule.routes] }))
    .sort((a, b) => (IMPACT_ORDER[a.impact ?? 'null'] ?? 4) - (IMPACT_ORDER[b.impact ?? 'null'] ?? 4) || b.nodes - a.nodes);

  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify({ at: new Date().toISOString(), url: URL_BASE, routes: report, summary }, null, 2));

  console.log(`\n[a11y] ${all.length} violation instances across ${report.length} routes, ${summary.length} distinct rules`);
  for (const rule of summary) console.log(`  ${(rule.impact ?? 'null').padEnd(9)} ${rule.id.padEnd(28)} ${String(rule.nodes).padStart(3)} nodes  ${rule.routes.join(', ')}`);
  console.log(`[a11y] report: docs/a11y/report.json`);

  const blocking = summary.filter((rule) => rule.impact === 'critical' || rule.impact === 'serious');
  if (BLOCK && blocking.length > 0) {
    console.error(`[a11y] BLOCKING: ${blocking.length} serious/critical rules`);
    process.exit(1);
  }
})().catch((error) => {
  console.error('[a11y] failed:', error.message);
  process.exit(1);
});
