const { chromium } = require('playwright-core');
const { requireChrome } = require('./chrome.cjs');

const ROUTES = ['chat', 'tasks', 'approvals', 'agents', 'flows', 'observability', 'memory', 'skills', 'credentials', 'help', 'backups', 'settings'];
const URL = process.env.OMNI_URL || 'http://127.0.0.1:4726/';

(async () => {
  const b = await chromium.launch({ executablePath: requireChrome(), headless: true, args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 860 } });
  await p.goto(URL, { waitUntil: 'load' });
  await p.waitForFunction(() => Boolean(window.__omni));
  await p.evaluate(() => window.__omniSplashLeave?.());
  await p.evaluate(() => {
    window.__omni.setLocale('zh');
    window.__omni.setSettings({ appMode: 'pro' });
  });
  await p.waitForTimeout(500);
  for (const route of ROUTES) {
    await p.evaluate((r) => window.__omni.navigate(r), route);
    await p.waitForTimeout(450);
    const found = await p.evaluate(() => {
      const bad = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      const seen = new Set();
      let el;
      while ((el = walker.nextNode())) {
        if (seen.has(el)) continue;
        seen.add(el);
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (el.children.length > 0) continue; // leaf text only
        const text = (el.textContent || '').trim();
        if (text.length < 2) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const fs = parseFloat(style.fontSize) || 14;
        const lh = parseFloat(style.lineHeight) || fs * 1.4;
        const lines = rect.height / lh;
        // vertical-ish: many lines in a narrow box
        if (lines >= 2.5 && rect.width < 110) {
          bad.push({ kind: 'vertical', cls: el.className?.toString().slice(0, 40), w: Math.round(rect.width), h: Math.round(rect.height), lines: Math.round(lines * 10) / 10, text: text.slice(0, 24) });
        }
        // horizontal overflow (text clipped)
        if (el.scrollWidth > el.clientWidth + 3 && style.overflow !== 'visible' && style.textOverflow !== 'ellipsis') {
          bad.push({ kind: 'clip', cls: el.className?.toString().slice(0, 40), w: el.clientWidth, sw: el.scrollWidth, text: text.slice(0, 24) });
        }
        // tiny box holding a control label
        if (el.closest('button, .chip, [role=tab], .segmented__option, .nav__item') && rect.width < 34 && text.length > 1) {
          bad.push({ kind: 'tiny', cls: el.className?.toString().slice(0, 40), w: Math.round(rect.width), text: text.slice(0, 24) });
        }
      }
      return bad.slice(0, 12);
    });
    console.log(route, JSON.stringify(found));
  }
  await b.close();
})();
