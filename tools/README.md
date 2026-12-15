# QA tooling

These three scripts drive the built app with a real Chromium and write the
screenshots in `docs/shots/`. They are development tools, not part of the app.

```
# 1. build + serve the app
cd .. && pnpm build && (cd dist && python -m http.server 4726 --bind 127.0.0.1)

# 2. playwright-core must be installed somewhere on NODE_PATH
#    (this repo stays dependency-free; the browser is a local Chromium)
# point NODE_PATH at any directory where playwright-core is installed
npm install --prefix "$TMPDIR/omni-pw" playwright-core
export NODE_PATH="$TMPDIR/omni-pw/node_modules"   # Windows: an absolute path, e.g. C:\Temp\omni-pw\node_modules
node tools/shoot.cjs
node tools/flow.cjs     # real clicks and typing
node tools/routes.cjs   # every route renders

# optional: point at another Chromium / URL
OMNI_CHROME=/path/to/chrome OMNI_URL=http://127.0.0.1:4726 node tools/shoot.cjs
```

* `shoot.cjs` — one screenshot per surface, plus capsule / mini / palette / dark / zh.
* `flow.cjs` — types a task, sends it, confirms the plan, opens an approval, engages
  e-stop, switches language, and asserts no horizontal overflow at 1024×768.
* `routes.cjs` — visits every route, fails on a blank page or a console error.

Both scripts fail on any `console.error` or uncaught page error, which is what makes
them useful as a smoke test rather than just a screenshot tool.

## Electron verification (real main process, real binary)

The preview-shell scripts above never touch Electron. `electron-verify.cjs` does:
it drives **the real app** through `playwright-core`'s `_electron`, clicks the
renderer's own title-bar / capsule / mini controls, screenshots every
`BrowserWindow` into `docs/shots/electron-*.png`, and probes the single-instance
lock, the global-key conflict, safeStorage and crash recovery. The evidence table
is written to `tmp/electron-verification.json`; the verdicts and every
NOT-VERIFIABLE row are explained in `docs/ELECTRON-VERIFICATION.md`.

```
# 1. build + serve on a free port (4726/4732 are the dev ports)
./node_modules/.bin/vite build
(cd dist && python -m http.server 4741 --bind 127.0.0.1)

# 2. playwright-core + a real Electron binary
#    Point both variables at your own installs; no path is hard-coded in the repo.
export NODE_PATH="<playwright-core-node_modules>"   # e.g. "$TMPDIR/omni-pw/node_modules"
export OMNI_ELECTRON="<electron-binary>"            # e.g. "$TMPDIR/omni-electron-real/electron.exe"
node tools/electron-verify.cjs
```

The run isolates itself: it passes its own `--user-data-dir`, and it starts a
throwaway second Electron process that holds a global shortcut so that conflict
detection is tested against the real OS registration instead of a mock. The unit
half of the same layer (mock `electron`, real `main.cjs`) is
`tests/electron-main.test.ts` and needs no display at all.

