/**
 * Real user-flow driver: types into the UI, clicks buttons, and screenshots the
 * result. Complements shoot.cjs (which drives the store directly) by proving the
 * wiring works through actual DOM events.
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
const BASE = process.env.OMNI_URL || 'http://127.0.0.1:4732';
const OUT = process.env.OMNI_SHOTS || path.resolve(__dirname, '../docs/shots');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`[error] ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));

  const step = async (name, fn) => {
    try {
      await fn();
      console.log('ok  ', name);
    } catch (error) {
      console.log('FAIL', name, '-', error.message.split('\n')[0]);
      problems.push(`${name}: ${error.message.split('\n')[0]}`);
    }
  };

  await page.goto(BASE, { waitUntil: 'load' });
  await dismissSplash(page);
  await page.waitForTimeout(1200);

  await step('composer accepts typing and sends on Enter', async () => {
    const textarea = page.locator('.composer__input').first();
    await textarea.click();
    await textarea.fill('Triage the new issues please');
    await page.screenshot({ path: path.join(OUT, '30-typed.png') });
    await textarea.press('Enter');
    await page.waitForTimeout(600);
    const stillThere = await textarea.inputValue();
    if (stillThere !== '') throw new Error('composer was not cleared after send');
  });

  await step('plan card appears', async () => {
    await page.waitForSelector('.plan', { timeout: 8000 });
    await page.waitForTimeout(1400);
    await page.screenshot({ path: path.join(OUT, '31-plan-card.png') });
  });

  await step('confirm runs the plan', async () => {
    const confirm = page.getByRole('button', { name: /confirm and run|确认并执行/i }).first();
    if (await confirm.count()) {
      await confirm.click();
      await page.waitForTimeout(2600);
      await page.screenshot({ path: path.join(OUT, '32-executing.png') });
    } else {
      // High-risk plans go straight to the approvals centre instead.
      await page.screenshot({ path: path.join(OUT, '32-awaiting-approval.png') });
    }
  });

  await step('sidebar navigates to approvals', async () => {
    await page.getByRole('button', { name: /approvals|审批/i }).first().click();
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(OUT, '33-approvals-live.png') });
  });

  await step('approval detail exposes the decision', async () => {
    const hasApprove = await page.getByRole('button', { name: /^approve$|^批准$/i }).count();
    if (hasApprove === 0) {
      // open the first row first
      const row = page.locator('.appr-row, [data-approval-row], .list-row').first();
      if (await row.count()) await row.click();
      await page.waitForTimeout(700);
    }
    const approve = page.getByRole('button', { name: /^approve$|^批准$/i }).first();
    const box = await approve.boundingBox();
    console.log('    approve button box:', JSON.stringify(box));
    await page.screenshot({ path: path.join(OUT, '34-approval-detail.png') });
  });

  await step('a new approval appears without leaving the page (no stale memo)', async () => {
    const before = await page.evaluate(() => ({
      rows: document.querySelectorAll('.appr-row, .appr-list__row, .list-row').length,
      tabs: document.querySelector('.tab')?.textContent ?? '',
    }));
    await page.evaluate(() => {
      window.__omni.sendPrompt('Clean up my inbox and send the drafts', 'agent-maya');
      for (let i = 0; i < 8; i += 1) window.__omni.tick(Date.now() + i * 1200);
    });
    await page.waitForTimeout(900);
    const after = await page.evaluate(() => ({
      rows: document.querySelectorAll('.appr-row, .appr-list__row, .list-row').length,
      tabs: document.querySelector('.tab')?.textContent ?? '',
      approvals: window.__omni.state.approvals.filter((a) => ['pending', 'reviewing', 'frozen', 'redline'].includes(a.status)).length,
    }));
    if (after.approvals < 2) throw new Error(`expected a second approval, got ${after.approvals}`);
    if (after.rows !== after.approvals) {
      throw new Error(`row count ${after.rows} disagrees with approval count ${after.approvals} (before: ${before.rows})`);
    }
    if (before.rows === after.rows) throw new Error('the list did not update after a new approval arrived');
  });

  await step('command palette opens with the keyboard', async () => {
    await page.keyboard.press('Control+k');
    await page.waitForSelector('.cmd', { timeout: 3000 });
    await page.keyboard.type('maya');
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, '35-palette-search.png') });
    await page.keyboard.press('Escape');
  });

  await step('e-stop engages from the title bar', async () => {
    await page.getByRole('button', { name: /stop everything|全部停止/i }).first().click();
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: /pause all employees|暂停所有员工/i }).first().click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, '36-estop.png') });
  });

  await step('language switch re-renders in Chinese', async () => {
    await page.evaluate(() => window.__omni.setLocale('zh'));
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__omni.navigate('chat'));
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, '37-zh-chat.png') });
    await page.evaluate(() => window.__omni.navigate('approvals'));
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUT, '38-zh-approvals.png') });
    await page.evaluate(() => {
      window.__omni.setLocale('en');
      window.__omni.releaseEStop();
    });
  });

  await step('1024x768 layout does not scroll horizontally', async () => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => window.__omni.navigate('agents'));
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, '39-1024-agents.png') });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 2) throw new Error(`horizontal overflow ${overflow}px`);
  });

  console.log(problems.length === 0 ? 'PROBLEMS: none' : `PROBLEMS:\n${problems.join('\n')}`);
  await browser.close();
  process.exit(problems.length === 0 ? 0 : 1);
})().catch((error) => {
  console.error('FLOW_FAILED', error);
  process.exit(1);
});
