/**
 * Screenshot driver for the Omni preview shell.
 *
 * Uses the Chromium that already exists on this machine through playwright-core
 * installed in a scratch directory (the project itself stays dependency-free).
 * Output goes to omni/docs/shots/.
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

const shots = [
  { name: '01-chat-empty', route: null, wait: 900 },
  { name: '02-approvals', route: 'approvals', wait: 700 },
  { name: '03-tasks', route: 'tasks', wait: 700 },
  { name: '04-agents', route: 'agents', wait: 700 },
  { name: '05-flows', route: 'flows', wait: 700 },
  { name: '06-observability', route: 'observability', wait: 700 },
  { name: '07-memory', route: 'memory', wait: 700 },
  { name: '08-skills', route: 'skills', wait: 700 },
  { name: '09-credentials', route: 'credentials', wait: 700 },
  { name: '10-settings', route: 'settings', wait: 700 },
  { name: '11-history', route: 'history', wait: 700 },
  { name: '12-help', route: 'help', wait: 700 },
  { name: '13-task-detail', route: 'task', params: { id: 'task-0002' }, wait: 800 },
  { name: '14-workbench', route: 'workbench', params: { id: 'agent-ada' }, wait: 700 },
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(`[${message.type()}] ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`[pageerror] ${error.message}`));

  await page.goto(BASE, { waitUntil: 'load' });
  await dismissSplash(page);
  await page.waitForTimeout(1600);

  const booted = await page.evaluate(() => Boolean(window.__omni));
  console.log('booted:', booted);
  if (!booted) {
    console.log('console problems:', problems.slice(0, 20).join('\n'));
    await browser.close();
    process.exit(1);
  }

  for (const shot of shots) {
    if (shot.route) {
      await page.evaluate(
        ([route, params]) => window.__omni.navigate(route, params || {}),
        [shot.route, shot.params || null],
      );
    }
    await page.waitForTimeout(shot.wait);
    await page.screenshot({ path: path.join(OUT, `${shot.name}.png`) });
  }

  // Chat with a real conversation + a plan card in the middle of the flow.
  await page.evaluate(() => {
    window.__omni.navigate('chat');
    window.__omni.selectSession('session-b');
  });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '15-chat-thread.png') });

  await page.evaluate(() => {
    window.__omni.navigate('chat');
    window.__omni.sendPrompt('Review yesterday pull requests and leave comments', 'agent-ada');
  });
  await page.waitForTimeout(2400);
  await page.screenshot({ path: path.join(OUT, '16-chat-plan.png') });

  // Capsule: minimise the main window.
  await page.evaluate(() => window.__omni.minimizeMain());
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, '17-capsule.png') });

  // Mini window.
  await page.evaluate(() => window.__omni.globalKey());
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, '18-mini.png') });

  // Back to the main window, then the command palette.
  await page.evaluate(() => window.__omni.expandMini());
  await page.waitForTimeout(400);
  await page.evaluate(() => window.__omni.setUi({ commandOpen: true }));
  await page.waitForTimeout(400);
  await page.keyboard.type('apr');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '19-palette.png') });

  // Dark theme.
  await page.evaluate(() => {
    window.__omni.setUi({ commandOpen: false });
    window.__omni.setTheme('dark');
    window.__omni.navigate('chat');
  });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '20-dark-chat.png') });

  await page.evaluate(() => window.__omni.navigate('approvals'));
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '21-dark-approvals.png') });

  await page.evaluate(() => {
    window.__omni.setTheme('light');
    window.__omni.navigate('chat');
  });

  console.log('shots:', fs.readdirSync(OUT).length, 'in', OUT);
  console.log('PROBLEMS:', problems.length === 0 ? 'none' : `\n${problems.slice(0, 30).join('\n')}`);
  await browser.close();
})().catch((error) => {
  console.error('SHOOT_FAILED', error);
  process.exit(1);
});
