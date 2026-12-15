/**
 * Where the Chromium used by the QA scripts lives.
 *
 * Resolution order:
 *  1. `OMNI_CHROME` — an explicit path (CI, another machine, a different playwright);
 *  2. `playwright-core`'s own download location for this platform;
 *  3. a local `ms-playwright` install under the standard Windows user profile.
 *
 * Why this file exists: every script used to hard-code a pinned revision
 * (`chromium-1248/chrome-win64/chrome.exe`), which is both machine-specific and
 * version-fragile — it leaks a developer's directory layout into a public repository and
 * breaks the moment playwright updates its browsers.
 */
const fs = require('node:fs');
const path = require('node:path');

function candidateFromPlaywright() {
  try {
    // playwright-core exposes the resolved browser path only through the registry API,
    // which is not part of its public surface; the executable path is stable enough.
    const { chromium } = require('playwright-core');
    const resolved = typeof chromium.executablePath === 'function' ? chromium.executablePath() : '';
    return resolved && fs.existsSync(resolved) ? resolved : '';
  } catch {
    return '';
  }
}

function candidateFromProfile() {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local', 'ms-playwright') : '',
    process.env.HOME ? path.join(process.env.HOME, '.cache', 'ms-playwright') : '',
    process.env.HOME ? path.join(process.env.HOME, 'Library', 'Caches', 'ms-playwright') : '',
  ].filter(Boolean);

  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root).filter((entry) => entry.startsWith('chromium-'));
    } catch {
      continue;
    }
    for (const entry of entries.sort().reverse()) {
      for (const relative of [
        ['chrome-win64', 'chrome.exe'],
        ['chrome-win', 'chrome.exe'],
        ['chrome-linux', 'chrome'],
        ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
      ]) {
        const candidate = path.join(root, entry, ...relative);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return '';
}

const chromePath = process.env.OMNI_CHROME || candidateFromPlaywright() || candidateFromProfile() || '';

module.exports = {
  chromePath,
  requireChrome() {
    if (!chromePath) {
      throw new Error(
        'No Chromium found. Set OMNI_CHROME=/path/to/chrome (see tools/README.md), or install it with: npx playwright install chromium',
      );
    }
    return chromePath;
  },
};
