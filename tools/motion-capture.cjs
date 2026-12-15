#!/usr/bin/env node
/**
 * Motion evidence.
 *
 * The product deliberately has no slow-motion switch: that would add a state users must
 * never see. This tool is the acceptance instrument instead — it drives the built app in
 * Chromium, slows the *compositor* down with CDP (`Animation.setPlaybackRate`, the same
 * lever as DevTools' Animations panel), captures frames, and composes a contact sheet.
 *
 *   node tools/motion-capture.cjs                 # splash @ 0.25x → contact sheet
 *   node tools/motion-capture.cjs --scenario all  # splash + reduced-motion variant
 *   node tools/motion-capture.cjs --rate 0.1 --frames 16
 *
 * Output: docs/shots/motion/<scenario>/frame-XX.png + <scenario>.png (contact sheet).
 * The frames are real captures at a fixed wall-clock interval, so a reviewer can measure
 * "did the ring finish drawing by 400ms" rather than trusting the CSS.
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { requireChrome } = require('./chrome.cjs');

const ROOT = path.resolve(__dirname, '..');
const URL_BASE = process.env.OMNI_URL || 'http://127.0.0.1:4741';
const OUT_ROOT = process.env.OMNI_SHOTS ? path.join(process.env.OMNI_SHOTS, 'motion') : path.join(ROOT, 'docs/shots/motion');

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? Number(args[index + 1]) : fallback;
};
const scenarioArg = args.includes('--scenario') ? args[args.indexOf('--scenario') + 1] : 'splash';
const RATE = flag('rate', 0.25);
const FRAMES = flag('frames', 12);
const INTERVAL_MS = flag('interval', 80);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function capture({ browser, name, url, reduced, frames, interval, rate, prepare, steps, keepSplash }) {
  const dir = path.join(OUT_ROOT, name);
  // Keep the hand-made 100% crops (`*-100.png`): they are evidence too, and re-recording a
  // scenario should not silently delete the files other documents link to.
  const kept = fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith('-100.png')) : [];
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const file of kept) fs.renameSync(path.join(OUT_ROOT, name, file), path.join(dir, file));

  const context = await browser.newContext({
    viewport: { width: 900, height: 600 },
    reducedMotion: reduced ? 'reduce' : 'no-preference',
  });
  if (keepSplash) {
    // The splash is removed by the app's own timer ~700ms after the bundle runs, which is
    // far longer than a paused-timeline capture takes. Blocking the bundle leaves the
    // inline splash on screen with nothing to tear it down, so every frame is pure splash.
    await context.route('**/assets/*.js', (route) => route.abort());
  }
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'commit' });
  if (!keepSplash) await page.waitForFunction(() => Boolean(window.__omni), null, { timeout: 20000 }).catch(() => undefined);
  // The splash is a real overlay that would sit on top of every frame.
  await page.evaluate(() => window.__omniSplashLeave?.()).catch(() => undefined);
  // Slow the compositor down *before* the scenario starts, exactly like
  // DevTools → Animations → playback rate. Setting it afterwards only affects animations
  // that have not started yet, which is why the first rollback sheets looked static.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Animation.enable').catch(() => undefined);
  await cdp.send('Animation.setPlaybackRate', { playbackRate: rate }).catch(() => undefined);

  // `prepare` drives the store, so it can only run once the app is loaded.
  if (prepare) await prepare(page);

  const files = [];
  const shoot = async (index) => {
    const file = path.join(dir, `frame-${String(index).padStart(2, '0')}.png`);
    await page.screenshot({ path: file });
    files.push(file);
  };

  if (steps && steps.length > 0) {
    // Frame-accurate mode. Screenshot latency and CDP playback-rate quirks make
    // wall-clock sampling unreliable for a 250–400ms animation, so the animation is
    // paused and its `currentTime` is set explicitly. Each frame is then exactly
    // `steps[i]` milliseconds into the effect.
    const paused = await page.evaluate(() => {
      const animations = document.getAnimations();
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = 0;
      }
      return animations.length;
    });
    const samples = [];
    for (let index = 0; index < steps.length; index += 1) {
      const sample = await page.evaluate((time) => {
        for (const animation of document.getAnimations()) animation.currentTime = time;
        // Numbers beat pixels for the things a reviewer would have to squint at:
        // the per-step opacity *is* the reverse-order evidence.
        const stepsEls = [...document.querySelectorAll('.plan__step')];
        return {
          t: time,
          opacity: stepsEls.map((el) => Number(getComputedStyle(el).opacity).toFixed(2)),
        };
      }, steps[index]);
      samples.push(sample);
      await shoot(index);
    }
    if (samples.some((sample) => sample.opacity.length > 0)) {
      const rows = samples.map((sample) => `t=${String(sample.t).padStart(3)}ms  ${sample.opacity.join('  ')}`);
      console.log(`[motion] ${name}: per-step opacity\n  ${rows.join('\n  ')}`);
      fs.writeFileSync(path.join(dir, 'samples.json'), JSON.stringify(samples, null, 2));
    }
    console.log(`[motion] ${name}: ${steps.length} frames on a paused timeline (${paused} animations)`);
  } else {
    for (let index = 0; index < frames; index += 1) {
      await shoot(index);
      await sleep(interval);
    }
  }

  await page.evaluate(() => window.__omniSplashLeave?.()).catch(() => undefined);
  await context.close();
  return files;
}

async function contactSheet(frames, outFile, columns) {
  // Pillow is available in the bundled Python; composing here keeps the tool free of
  // an image dependency on the Node side.
  const { spawnSync } = require('node:child_process');
  const script = path.join(ROOT, 'tools/motion-sheet.py');
  const result = spawnSync('python', [script, outFile, String(columns), ...frames], { encoding: 'utf8' });
  if (result.status !== 0) {
    console.warn('[motion] contact sheet skipped:', (result.stderr || result.stdout || '').trim().split('\n')[0]);
    return false;
  }
  console.log(result.stdout.trim());
  return true;
}

(async () => {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const browser = await chromium.launch({ executablePath: requireChrome(), headless: true, args: ['--no-sandbox'] });
  const scenarios = [];

  /**
   * Drives one low-risk task into execution. The step-level transition
   * (pending → running → done) is where the whole "it is working" language lives, so it
   * gets its own slow capture; the full run gets a real-time one.
   */
  /**
   * Drives one low-risk task to a named state and returns its id. Shared by every
   * execution-family scenario: the only thing that differs between them is what happens
   * once the state is reached.
   */
  const runToState = async (page, prompt, state, agentId = 'agent-nova') => {
    const taskId = await page.evaluate(([text, agent]) => window.__omni.sendPrompt(text, agent), [prompt, agentId]);
    await page.waitForSelector('.plan__step[data-state="running"]', { timeout: 20000 });
    if (state === 'succeeded') {
      await page.waitForSelector('.plan[data-outcome="succeeded"]', { timeout: 40000 });
    }
    return taskId;
  };

  const runTask = async (page, prompt, agentId = 'agent-nova') => {
    // `agent-nova` carries the policy that lets a low-risk plan run unattended; the
    // default agent denies these services (PERM_DENIED) and the task would never start.
    await page.evaluate(([text, agent]) => window.__omni.sendPrompt(text, agent), [prompt, agentId]);
    await page.waitForSelector('.plan__step[data-state="running"]', { timeout: 20000 });
    // Start the capture at the *beginning* of the step, not wherever it happened to be.
    await page.waitForTimeout(120);
  };

  if (scenarioArg === 'splash' || scenarioArg === 'all') {
    // Paused timeline: 0–720ms in 40ms steps. A 200ms expo-out fly-in and a 2px spring
    // overshoot are invisible in wall-clock frames, so the splash is stepped, not sampled.
    scenarios.push({
      name: 'splash',
      url: `${URL_BASE}/`,
      frames: 19,
      interval: INTERVAL_MS,
      rate: RATE,
      keepSplash: true,
      steps: Array.from({ length: 19 }, (_, index) => index * 40),
    });
    scenarios.push({ name: 'splash-wallclock', url: `${URL_BASE}/`, frames: FRAMES, interval: INTERVAL_MS, rate: RATE });
  }

  if (scenarioArg === 'execution' || scenarioArg === 'all') {
    // Timing evidence: 0.25× playback, one step's worth of frames.
    scenarios.push({
      name: 'execution-step',
      url: `${URL_BASE}/`,
      frames: 24,
      interval: 150,
      rate: 0.25,
      prepare: (page) => runTask(page, 'Back up the workspace'),
    });
    // Rollback: finish the run, then undo it and film the reverse sequence.
    // The whole rewind is 3 × 80ms + 150ms ≈ 390ms, so it needs a far deeper slowdown
    // than the splash to be caught frame by frame (0.02 = 50x).
    scenarios.push({
      name: 'rollback',
      url: `${URL_BASE}/`,
      frames: 20,
      interval: 250,
      rate: 0.02,
      steps: Array.from({ length: 20 }, (_, index) => 8 + index * 24),
      prepare: async (page) => {
        const taskId = await runToState(page, 'Back up the workspace', 'succeeded');
        await page.evaluate((id) => window.__omni.undoTask(id), taskId);
        await page.waitForSelector('.plan[data-rewinding="true"]', { timeout: 15000 });
      },
    });

    // Emergency stop: film the freeze while a run is actually in flight.
    scenarios.push({
      name: 'estop',
      url: `${URL_BASE}/`,
      frames: 16,
      interval: 200,
      rate: 0.02,
      steps: Array.from({ length: 16 }, (_, index) => 4 + index * 22),
      prepare: async (page) => {
        await runToState(page, 'Back up the workspace', 'executing');
        await page.evaluate(() => window.__omni.engageEStop());
        await page.waitForSelector('.estop-veil', { timeout: 10000 });
      },
    });

    // Review evidence: real time, the whole run.
    scenarios.push({
      name: 'execution-full',
      url: `${URL_BASE}/`,
      frames: 30,
      interval: 300,
      rate: 1,
      prepare: (page) => runTask(page, 'Back up the workspace'),
    });
  }
  if (scenarioArg === 'reduced' || scenarioArg === 'all') {
    scenarios.push({ name: 'splash-reduced', url: `${URL_BASE}/`, frames: 6, interval: 120, rate: RATE, reduced: true, keepSplash: true });
  }

  for (const scenario of scenarios) {
    const frames = await capture({ browser, ...scenario });
    console.log(`[motion] ${scenario.name}: ${frames.length} frames @ ${scenario.interval}ms (playback ${scenario.rate}x)`);
    await contactSheet(frames, path.join(OUT_ROOT, `${scenario.name}.png`), Math.min(4, frames.length));
  }

  await browser.close();
  console.log(`[motion] evidence in ${path.relative(ROOT, OUT_ROOT)}`);
})().catch((error) => {
  console.error('[motion] failed:', error.message);
  process.exit(1);
});
