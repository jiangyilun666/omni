#!/usr/bin/env node
/**
 * Data-volume pressure test.
 *
 * The seed ships with a handful of tasks; a real workspace after a month has hundreds of
 * tasks and thousands of audit events. `docs/ARCHITECTURE.md` §6 says "lists are not
 * virtualised" — this script turns that comment into numbers, so the decision about when
 * persistence has to move off `localStorage` has a threshold instead of an opinion.
 *
 *   node tools/load-test.cjs                       # 500 tasks / 2000 audit events
 *   node tools/load-test.cjs --tasks 1000 --audit 5000
 *
 * It writes `docs/load/load-report.json` and prints a table. Every number below is
 * measured in the running app, not estimated.
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { requireChrome } = require('./chrome.cjs');

const ROOT = path.resolve(__dirname, '..');
const URL_BASE = process.env.OMNI_URL || 'http://127.0.0.1:4741';
const OUT = path.join(ROOT, 'docs/load');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? Number(argv[i + 1]) : fallback;
};
const TASKS = arg('tasks', 500);
const AUDIT = arg('audit', 2000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: requireChrome(), headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  await page.goto(URL_BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__omni), null, { timeout: 20000 });
  await page.evaluate(() => window.__omniSplashLeave?.());

  // ---- inject: clone real rows so every record has the shape the app expects ----------
  const injected = await page.evaluate(
    ([taskCount, auditCount]) => {
      const key = 'omni.workspace.v1';
      // Persistence is throttled (5 s), so a freshly opened app may not have written yet.
      // The live state is the authoritative copy; clone from it and write it ourselves.
      const persisted = localStorage.getItem(key);
      const state = persisted ? JSON.parse(persisted) : JSON.parse(JSON.stringify(window.__omni.state));
      if (!state || !state.tasks || !state.audit) return { ok: false, reason: 'no state to clone from' };

      const templateTask = state.tasks?.[state.tasks.length - 1];
      const templateAudit = state.audit?.[state.audit.length - 1];
      if (!templateTask || !templateAudit) return { ok: false, reason: 'no template rows to clone' };

      const now = Date.now();
      const tasks = [...state.tasks];
      for (let i = 0; i < taskCount; i += 1) {
        const id = `task-load-${String(i).padStart(5, '0')}`;
        tasks.push({
          ...templateTask,
          id,
          title: `Load test task ${i}`,
          createdAt: now - i * 60_000,
          updatedAt: now - i * 60_000,
          planId: `${templateTask.planId}-load-${i}`,
          steps: (templateTask.steps ?? []).map((step, index) => ({ ...step, id: `${id}-step-${index}`, taskId: id })),
        });
      }
      state.tasks = tasks;

      const audit = [...state.audit];
      for (let i = 0; i < auditCount; i += 1) {
        audit.push({
          ...templateAudit,
          id: `audit-load-${String(i).padStart(5, '0')}`,
          seq: (templateAudit.seq ?? 0) + 1 + i,
          action: 'load.test',
          resource: `load/${i}`,
          createdAt: now - i * 5_000,
          at: now - i * 5_000,
        });
      }
      state.audit = audit;

      const text = JSON.stringify(state);
      localStorage.setItem(key, text);
      return { ok: true, bytes: text.length, tasks: state.tasks.length, audit: state.audit.length };
    },
    [TASKS, AUDIT],
  );

  if (!injected.ok) {
    console.error('[load] injection failed:', injected.reason);
    await browser.close();
    process.exit(1);
  }
  console.log(`[load] injected → tasks ${injected.tasks}, audit ${injected.audit}, localStorage ${(injected.bytes / 1024).toFixed(1)} KB`);

  // ---- reload so the parse path and the first render include the data -----------------
  const bootStart = Date.now();
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__omni), null, { timeout: 30000 });
  await page.evaluate(() => window.__omniSplashLeave?.());
  const bootMs = Date.now() - bootStart;

  const measured = { tasks: injected.tasks, audit: injected.audit, bytes: injected.bytes, bootMs };

  // ---- frame timing while scrolling the task list -------------------------------------
  await page.evaluate(() => window.__omni.navigate('tasks'));
  await page.waitForTimeout(600);
  measured.tasksScroll = await page.evaluate(async () => {
    const el = document.querySelector('.page-enter > *');
    if (!el) return null;
    const frames = [];
    let last = performance.now();
    for (let i = 0; i < 90; i += 1) {
      el.scrollTop = (i / 90) * (el.scrollHeight - el.clientHeight);
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    const sorted = [...frames].sort((a, b) => a - b);
    return {
      frames: frames.length,
      p50: Number(sorted[Math.floor(sorted.length * 0.5)].toFixed(2)),
      p95: Number(sorted[Math.floor(sorted.length * 0.95)].toFixed(2)),
      worst: Number(sorted[sorted.length - 1].toFixed(2)),
      over16: frames.filter((f) => f > 16.7).length,
      rows: document.querySelectorAll('.table tbody tr, .listrow').length,
      scrollHeight: el.scrollHeight,
    };
  });

  // ---- audit timeline render ----------------------------------------------------------
  await page.evaluate(() => window.__omni.navigate('observability'));
  const auditStart = Date.now();
  await page.waitForFunction(() => (document.querySelector('.page-enter')?.innerText ?? '').length > 200, null, { timeout: 30000 }).catch(() => undefined);
  measured.auditRenderMs = Date.now() - auditStart;
  // The observability surface is a replay view, not a dump of every event: it renders the
  // selected task's steps. Counting its rows is how we prove the page cost is bounded.
  measured.auditRows = await page.evaluate(() => ({
    rendered: document.querySelectorAll('.table tbody tr, .listrow, [data-audit-row]').length,
    inState: window.__omni.state.audit.length,
    li: document.querySelectorAll('.page-enter li').length,
  }));

  // ---- search latency over the whole workspace ----------------------------------------
  await page.evaluate(() => window.__omni.navigate('search'));
  await page.waitForTimeout(400);
  const searchStart = Date.now();
  await page.evaluate(() => window.__omni.setUi({ searchQuery: 'load test task 4' }));
  await page.waitForFunction(() => (document.querySelector('.page-enter')?.innerText ?? '').includes('Load test task'), null, { timeout: 15000 }).catch(() => undefined);
  measured.searchMs = Date.now() - searchStart;

  // ---- localStorage headroom ----------------------------------------------------------
  measured.storage = await page.evaluate(() => {
    let used = 0;
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      used += (localStorage.getItem(key) ?? '').length + (key?.length ?? 0);
    }
    return { used, approxLimit: 5 * 1024 * 1024, percentOf5MB: Number(((used / (5 * 1024 * 1024)) * 100).toFixed(1)) };
  });

  // ---- verdicts ----------------------------------------------------------------------
  const verdict = {
    scroll: measured.tasksScroll
      ? measured.tasksScroll.p95 <= 16.7
        ? 'smooth (p95 ≤ 16.7ms)'
        : measured.tasksScroll.p95 <= 33
          ? 'acceptable (p95 ≤ 33ms, ~30fps)'
          : 'janky (p95 > 33ms)'
      : 'not measured',
    audit:
      measured.auditRows.inState > 0 && measured.auditRows.rendered < measured.auditRows.inState / 10
        ? `bounded (page renders ${measured.auditRows.rendered} rows, not ${measured.auditRows.inState} events)`
        : measured.auditRenderMs <= 500
          ? 'snappy (≤500ms)'
          : 'slow (>500ms)',
    search: measured.searchMs <= 300 ? 'instant (≤300ms)' : measured.searchMs <= 1000 ? 'acceptable (≤1s)' : 'slow (>1s)',
    storage: measured.storage.percentOf5MB < 50 ? 'plenty of headroom' : measured.storage.percentOf5MB < 80 ? 'getting close' : 'must move off localStorage',
  };

  fs.writeFileSync(path.join(OUT, 'load-report.json'), JSON.stringify({ at: new Date().toISOString(), ...measured, verdict }, null, 2));

  const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
  console.log('');
  console.log(`  dataset            ${measured.tasks} tasks / ${measured.audit} audit events`);
  console.log(`  localStorage       ${kb(measured.storage.used)}  (${measured.storage.percentOf5MB}% of a typical 5 MB quota)`);
  console.log(`  cold boot          ${measured.bootMs} ms`);
  console.log(`  task list scroll   p50 ${measured.tasksScroll?.p50} ms · p95 ${measured.tasksScroll?.p95} ms · worst ${measured.tasksScroll?.worst} ms · ${measured.tasksScroll?.over16}/90 frames over 16.7ms (${measured.tasksScroll?.rows} rows)`);
  console.log(`  audit surface      ${measured.auditRenderMs} ms (renders ${measured.auditRows.rendered} event rows of ${measured.auditRows.inState} in state)`);
  console.log(`  search             ${measured.searchMs} ms`);
  console.log('');
  console.log(`  verdicts: scroll ${verdict.scroll} · audit ${verdict.audit} · search ${verdict.search} · storage ${verdict.storage}`);
  console.log(`  report: docs/load/load-report.json`);

  await browser.close();
})().catch((error) => {
  console.error('[load] failed:', error.message);
  process.exit(1);
});
