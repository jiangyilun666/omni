#!/usr/bin/env node
/**
 * Crash-recovery check, without playwright.
 *
 * Playwright's `_electron` launcher cannot survive a hard kill of the process it is
 * attached to ("Target page, context or browser has been closed"), and in a fresh process
 * it also refused to launch here. The property being verified does not need playwright at
 * all — it is a statement about two files and two process lifetimes — so this check drives
 * the real binary with `child_process` and reads `window-state.json`.
 *
 * Verified:
 *  1. a hard kill (SIGKILL on the browser process) leaves `cleanExit: false`;
 *  2. the next launch rewrites the record and comes back to a visible main window
 *     (§2.6: a non-clean exit must never strand the user in a hidden state).
 *
 * Prints one JSON line: { ok, crashState, restarted, mainVisible }.
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON = process.env.OMNI_ELECTRON || '';
const RENDERER_URL = process.env.OMNI_RENDERER_URL || 'http://127.0.0.1:4741';

const readState = (profile) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(profile, 'window-state.json'), 'utf8'));
  } catch {
    return null;
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start(profile) {
  const env = { ...process.env, OMNI_RENDERER_URL: RENDERER_URL, OMNI_USER_DATA: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(ELECTRON, [path.join(ROOT, 'electron', 'main.cjs')], { env, stdio: 'ignore' });
  return child;
}

async function waitForState(profile, predicate, timeout = 25000) {
  const started = Date.now();
  for (;;) {
    const state = readState(profile);
    if (state && predicate(state)) return state;
    if (Date.now() - started > timeout) return readState(profile);
    await sleep(150);
  }
}

(async () => {
  if (!ELECTRON || !fs.existsSync(ELECTRON)) {
    console.log(JSON.stringify({ ok: false, reason: 'OMNI_ELECTRON is not set' }));
    return;
  }

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-electron-crash-'));

  // ---- 1. a live session writes cleanExit:false, then it is killed hard -------------
  const first = start(profile);
  const liveState = await waitForState(profile, (state) => typeof state.cleanExit === 'boolean');
  if (!liveState) {
    console.log(JSON.stringify({ ok: false, reason: 'the app never wrote window-state.json' }));
    try {
      first.kill();
    } catch {
      /* already gone */
    }
    return;
  }
  first.kill('SIGKILL');
  await sleep(1500);
  const crashState = readState(profile);

  // ---- 2. the next launch must come back visible -----------------------------------
  const second = start(profile);
  // Wait for the *relaunch* to write its own record: matching the stale file would prove
  // nothing about the restart.
  const before = crashState?.savedAt ?? 0;
  const restarted = await waitForState(
    profile,
    (state) => state.savedAt > before && state.lastState === 'mainShown',
  );
  const alive = second.exitCode === null;
  second.kill('SIGKILL');
  await sleep(300);

  console.log(
    JSON.stringify({
      ok: true,
      liveState,
      crashState,
      restarted,
      alive,
      dirtyExitRecorded: crashState?.cleanExit === false,
      cameBackVisible: restarted?.lastState === 'mainShown' && restarted.savedAt > (crashState?.savedAt ?? 0),
      restartedAt: restarted?.savedAt,
    }),
  );
})().catch((error) => {
  console.log(JSON.stringify({ ok: false, reason: error.message }));
});
