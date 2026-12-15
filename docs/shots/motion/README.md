# Motion evidence

Each scenario is captured by `pnpm motion:capture` (`tools/motion-capture.cjs`), which
drives the built app through the CDP animation-playback lever (the DevTools Animations
panel, scripted). Two modes: **wall-clock** (samples at a fixed interval while the real
animation plays — good for pacing) and **paused timeline** (`document.getAnimations()` is
paused and each frame sets `currentTime` explicitly — the only way to prove a 250–400ms
effect, because a screenshot takes ~150ms).

Scenarios: `splash`, `splash-wallclock`, `splash-reduced`, `execution-step`,
`execution-full`, `rollback`, `estop`.

Why this file exists without the images: the PNGs and `samples.json` are generated
artifacts (git-ignored, see `.gitignore`), while this document is the *method* — it says
what to look for and what each measurement proves. Regenerate the evidence with:

```
node tools/motion-capture.cjs --scenario all
```

`tests/motion.test.ts` asserts the limits that can be asserted: no `box-shadow`
animation, the 300ms budget, reduced-motion coverage for every animated selector, the
splash geometry, and the reverse-order rewind rule.
