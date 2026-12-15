/**
 * Performance gate for the §12 budgets.
 *
 * Measures what the document actually promises, in the environment the product
 * ships in (a real Chromium rendering the production bundle):
 *
 *   first interactive paint          < 800 ms  (§12 "对话首响 < 800ms，不含推理")
 *   route/interaction latency        < 100 ms  (§12 "界面交互 < 100ms")
 *   summon (key → mini visible)      < 300 ms  (§12 "全局键唤起 < 300ms")
 *
 * Numbers are printed even when they pass, because a budget with no measurement is
 * a wish. The script fails only on a gross breach (> 2×) so a loaded CI machine does
 * not produce false alarms; the raw numbers are the signal.
 */
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { requireChrome } = require('./chrome.cjs');
async function dismissSplash(page) {
  // The boot splash is a real DOM node that leaves after its 800ms beat (or as soon as
  // anything is pressed). Automation must dismiss it explicitly, otherwise every
  // screenshot is a picture of the splash.
  await page.evaluate(() => window.__omniSplashLeave?.()).catch(() => {});
  await page.waitForFunction(() => !document.getElementById('splash'), null, { timeout: 5000 }).catch(() => {});
}

const CHROME = requireChrome();
const BASE = process.env.OMNI_URL || 'http://127.0.0.1:4760';
const OUT = process.env.OMNI_SHOTS || path.resolve(__dirname, '../docs/shots');

const BUDGET = { firstPaint: 800, interaction: 100, firstVisit: 400, summon: 300 };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const rows = [];
  const problems = [];
  page.on('pageerror', (error) => problems.push(`[pageerror] ${error.message}`));

  const started = Date.now();
  await page.goto(BASE, { waitUntil: 'load' });
  await dismissSplash(page);
  await page.waitForSelector('.welcome__title', { timeout: 10_000 });
  const firstPaint = Date.now() - started;
  rows.push({ metric: 'first interactive paint (chat)', ms: firstPaint, budget: BUDGET.firstPaint });

  // Route transitions, measured twice: the first pass includes loading the lazy
  // chunk, the second is the pure re-render cost. Both matter — §12's "interaction"
  // budget is really about the warm case, but a cold first visit is what a user feels.
  const navs = await page.$$eval('.nav__item', (nodes) => nodes.map((node) => node.textContent?.trim() ?? ''));
  const measureRoute = async (label, pass) => {
    const ms = await page.evaluate(async (name) => {
      const button = [...document.querySelectorAll('.nav__item')].find((node) => node.textContent?.trim() === name);
      if (!button) return -1;
      const before = document.querySelector('.app__main')?.textContent ?? '';
      const t0 = performance.now();
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      // Wait until the main region actually shows different content.
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const now = document.querySelector('.app__main')?.textContent ?? '';
        if (now !== before && now.length > 0) return performance.now() - t0;
      }
      return -1;
    }, label);
    if (ms >= 0) rows.push({ metric: `route ${pass === 1 ? 'cold' : 'warm'}: ${label}`, ms, budget: pass === 1 ? BUDGET.firstVisit : BUDGET.interaction });
  };
  for (const label of navs.slice(0, 8)) await measureRoute(label, 1);
  for (const label of navs.slice(0, 8)) await measureRoute(label, 2);

  // Keystroke latency in the composer.
  const typing = await page.evaluate(async () => {
    const textarea = document.querySelector('.composer__input');
    if (!textarea) return -1;
    textarea.focus();
    const t0 = performance.now();
    textarea.value = 'a';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return performance.now() - t0;
  });
  if (typing >= 0) rows.push({ metric: 'composer keystroke → paint', ms: typing, budget: BUDGET.interaction });

  // Summon: minimise to the capsule, then ask for the mini window.
  const summon = await page.evaluate(async () => {
    window.__omni.minimizeMain();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const capsule = document.querySelector('.capsule');
    if (!capsule) return -1;
    const t0 = performance.now();
    window.__omni.globalKey();
    for (let attempt = 0; attempt < 120; attempt += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (document.querySelector('.mini')) return performance.now() - t0;
    }
    return -1;
  });
  if (summon >= 0) rows.push({ metric: 'summon: capsule → mini', ms: summon, budget: BUDGET.summon });
  await page.screenshot({ path: path.join(OUT, '50-perf-summon.png') });

  const format = (row) => `${String(row.ms.toFixed(1)).padStart(7)} ms  (budget ${String(row.budget).padStart(4)} ms)  ${row.metric}`;
  console.log('§12 performance budgets');
  for (const row of rows) console.log(' ', format(row));

  const breaches = rows.filter((row) => row.ms > row.budget * 2);
  for (const row of breaches) problems.push(`budget breach: ${row.metric} ${row.ms.toFixed(0)}ms > ${row.budget}ms`);
  if (rows.length < 12) problems.push(`only ${rows.length} measurements collected`);
  const warm = rows.filter((row) => row.metric.includes('warm:'));
  const warmOver = warm.filter((row) => row.ms > BUDGET.interaction);
  if (warmOver.length > 0) problems.push(`${warmOver.length} warm routes exceed ${BUDGET.interaction}ms`);

  console.log(problems.length === 0 ? 'PERF: within budget' : `PERF PROBLEMS:\n${problems.join('\n')}`);
  await browser.close();
  process.exit(problems.length === 0 ? 0 : 1);
})().catch((error) => {
  console.error('PERF_FAILED', error);
  process.exit(1);
});
