/**
 * Omni desktop shell (Electron main process).
 *
 * Owns exactly the platform capabilities the design document assigns to the
 * desktop layer (§11.1, §12): single-instance lock, tray/menu-bar entry, the
 * global summon key with conflict reporting, the four window forms, close
 * interception, startup restore and autostart.
 *
 * The renderer is the same application verified in the preview shell; the two
 * communicate over the small, explicitly enumerated IPC surface below. Chat
 * state, policy and the state machines stay in the renderer so that the desktop
 * wrapper cannot bypass the trust model.
 *
 * NOTE: the lifecycle below lives in `bootstrap()` and is exercised by
 * `tests/electron-main.test.ts` against a mock `electron` module; the real binary
 * is driven end to end by `tools/electron-verify.cjs`. Requiring this file has no
 * side effects — `require.main === module` is the only thing that starts the app.
 */
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  screen,
  nativeImage,
  shell,
  safeStorage,
  dialog,
  clipboard,
  Notification,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { verifyModelFile } = require('./model-trust.cjs');
const { downloadModel } = require('./model-download.cjs');
const { createAuditJournal } = require('./audit-journal.cjs');

const isDev = !app.isPackaged;

// Chromium's sandbox cannot start in this Windows session (the process exits with
// 0x80000003 before any of our code runs). `--no-sandbox` is the documented workaround;
// set OMNI_SANDBOX=1 to keep it on. Checked explicitly so the flag is passed through.
// A black window with no paint is the classic GPU-process failure in a Windows
// session that has no usable acceleration (RDP, a restricted desktop, some drivers).
// The UI is text and CSS, so software rendering costs nothing visible. OMNI_GPU=1 opts out.
if (process.env.OMNI_GPU !== '1' && typeof app?.disableHardwareAcceleration === 'function') {
  app.disableHardwareAcceleration();
}

const canConfigureSandbox = typeof app?.commandLine?.appendSwitch === 'function';
if (canConfigureSandbox && process.env.OMNI_SANDBOX !== '1' && !process.argv.includes('--no-sandbox')) {
  app.commandLine.appendSwitch('no-sandbox');
}
const RENDERER_URL = process.env.OMNI_RENDERER_URL || 'http://127.0.0.1:4726';
const RENDERER_FILE = path.join(__dirname, '../dist/index.html');
/**
 * Which renderer to load.
 *
 *   OMNI_RENDERER_URL set   → that URL (the harness, and `pnpm dev` + `pnpm desktop`)
 *   OMNI_LOAD_BUILD=1       → the production build in `dist/` (what the launcher sets)
 *   otherwise               → the dev server URL
 *
 * It is explicit rather than "prefer dist when it exists", because an implicit rule made
 * the behaviour depend on whether the machine running the tests had built lately.
 */
// A packaged build never talks to a dev server: it carries its own `dist/`. Without this
// the installed app tries http://127.0.0.1:4726 and shows ERR_CONNECTION_REFUSED.
const useDevServer =
  !app.isPackaged && (Boolean(process.env.OMNI_RENDERER_URL) || process.env.OMNI_LOAD_BUILD !== '1');

const DEFAULT_HOTKEY = 'Control+Alt+O';
const CAPSULE_SIZE = { width: 236, height: 44 };
const MINI_SIZE = { width: 380, height: 520 };

/** Persisted window bookkeeping — the input for §2.5.1 diagram B. */
/**
 * An explicit profile directory (portable installs, and the verification harness).
 * Electron 33 rejects `--user-data-dir` when it arrives through a launcher's argument
 * list, so the profile is selected here instead, before anything reads it.
 */
if (process.env.OMNI_USER_DATA) {
  try {
    app.setPath('userData', path.resolve(process.env.OMNI_USER_DATA));
  } catch {
    /* an unwritable path falls back to the default profile */
  }
} else {
  // %APPDATA%\Omni is not writable in every Windows session (Chromium then fails with
  // "Lock file can not be created! Error code: 5" and the app exits silently). %LOCALAPPDATA%
  // is per-user and always writable, so it is the default profile location.
  try {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      const dir = path.join(local, 'Omni');
      fs.mkdirSync(dir, { recursive: true });
      app.setPath('userData', dir);
    }
  } catch {
    /* fall back to Electron's default */
  }
}

const statePath = () => path.join(app.getPath('userData'), 'window-state.json');

function readWindowState() {
  try {
    return JSON.parse(fs.readFileSync(statePath(), 'utf8'));
  } catch {
    return null;
  }
}

function writeWindowState(state) {
  try {
    fs.mkdirSync(path.dirname(statePath()), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify(state));
  } catch {
    /* a read-only profile must not crash the app */
  }
}

/**
 * §2.6: if the previous session ended with no visible entry point (hard kill),
 * the next start must show the main window. We treat "cleanExit: false" as the
 * abnormal-termination signal.
 */
function resolveStartup(previous) {
  const emergency = Boolean(previous) && previous.cleanExit === false;
  return {
    emergency,
    lastState: previous && typeof previous.lastState === 'string' ? previous.lastState : 'mainShown',
  };
}

let mainWindow = null;
let miniWindow = null;
let tray = null;
let trayAvailable = false;
let quitting = false;
let currentHotkey = DEFAULT_HOTKEY;
/** Last-known renderer window state, so a restart can restore it. */
let rendererState = 'mainShown';
let pendingQuit = false;
/** Window states the renderer may report (mirrors src/core/machines/window.ts). */
const WINDOW_STATES = new Set([
  'startupRestore',
  'mainShown',
  'mainHidden',
  'miniShown',
  'miniFocused',
  'miniHiddenKept',
  'miniClosed',
  'quitConfirm',
  '__end',
]);

/** What the previous session left behind: 'main' | 'hidden'. */
let startupIntent = 'main';

const preloadPath = path.join(__dirname, 'preload.cjs');
// Brand assets generated from the ShellMark geometry by electron/make-icons.py.
// `tray.png` is the 32px mark for the notification area; `icon.png` is the 256px
// window/taskbar icon. Both are committed, so a fresh clone has a visible tray.
const trayIconPath = path.join(__dirname, 'tray.png');
const windowIconPath = path.join(__dirname, 'icon.png');

/** Load the first usable icon file, or null. An empty NativeImage is never installed. */
function loadIcon(candidates) {
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const image = nativeImage.createFromPath(candidate);
      if (image && !image.isEmpty()) return image;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/** The window icon: the 256px brand tile, falling back to the tray mark. */
function windowIcon() {
  for (const candidate of [windowIconPath, trayIconPath]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function rendererUrl(hash) {
  if (useDevServer) return `${RENDERER_URL}/#${hash || ''}`;
  return `${RENDERER_FILE}#${hash || ''}`;
}

function baseWindowOptions(extra) {
  return {
    show: false,
    backgroundColor: '#FAFAF9',
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
    ...extra,
  };
}

function loadInto(win, hash) {
  if (useDevServer) return win.loadURL(rendererUrl(hash));
  return win.loadFile(RENDERER_FILE, { hash: hash || '' });
}

/* ------------------------------------------------------------------ windows */

function createMainWindow() {
  if (mainWindow) return mainWindow;
  // Splash visibility (issue 14): the window used to be created `show: false` and shown
  // only on `ready-to-show`, by which time the inline splash in index.html had already
  // played (or been removed) behind a hidden window. Show at creation with the same
  // #fafaf9 background as the document, so the first frame the user sees is the splash.
  // A session that ended hidden in the tray still starts hidden (startupIntent).
  const startVisible = startupIntent !== 'hidden';
  mainWindow = new BrowserWindow(
    baseWindowOptions({
      show: startVisible,
      width: 1320,
      height: 860,
      minWidth: 960,
      minHeight: 640,
      title: 'Omni',
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
      // Without this the window is white between creation and the renderer's first
      // paint — which is exactly the flash the splash exists to avoid.
      backgroundColor: '#fafaf9',
      trafficLightPosition: { x: 14, y: 14 },
      icon: windowIcon(),
    }),
  );

  loadInto(mainWindow, 'main');

  // F5: the renderer only has listeners once its document has loaded; a tray action
  // fired during startup used to be dropped. Queue it and flush on the first load.
  mainWindow.webContents.on('did-finish-load', () => flushPendingToRenderer());
  mainWindow.webContents.on('did-fail-load', () => {
    rendererReady = false;
  });

  mainWindow.once('ready-to-show', () => {
    // F3: a session that ended hidden comes back hidden (in the tray), except after a
    // non-clean exit, where §2.6 requires the main window (§2.5.1 diagram B).
    if (startupIntent === 'hidden') {
      mainWindow.hide();
      rendererState = 'mainHidden';
      persistState();
      return;
    }
    // Already visible from creation; show() here is a no-op in Electron unless the
    // window was hidden, and keeps the old "come to front on first paint" behaviour.
    mainWindow.show();
  });

  // §2.2 rule 9: closing the main window is not quitting.
  mainWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    // §2.2 rule 9 — closing is not quitting; the tray keeps the process alive. With
    // no tray there is no way back, so the close is allowed to proceed (§2.6).
    if (!hideMainToTray()) {
      quitting = true;
      app.quit();
      return;
    }
  });

  mainWindow.on('minimize', () => {
    // RFC-004: a normal native minimise to the taskbar. The renderer tracks no state
    // for it, so there is nothing to get out of sync.
    rendererState = 'mainShown';
    persistState();
  });

  mainWindow.on('show', () => {
    hideMini();
    rendererState = 'mainShown';
    persistState();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Anything the renderer tries to open goes to the system browser, never to a
    // privileged Electron window.
    shell.openExternal(url).catch(() => undefined);
    return { action: 'deny' };
  });

  return mainWindow;
}

function createMiniWindow() {
  if (miniWindow) return miniWindow;
  const display = screen.getPrimaryDisplay();
  const { x, y, width } = display.workArea;
  miniWindow = new BrowserWindow(
    baseWindowOptions({
      ...MINI_SIZE,
      x: Math.round(x + (width - MINI_SIZE.width) / 2),
      y: Math.round(y + 72),
      frame: false,
      resizable: true,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'Omni',
    }),
  );
  miniWindow.setAlwaysOnTop(true, 'floating');
  loadInto(miniWindow, 'mini');
  miniWindow.on('blur', () => {
    // "点击外部隐藏" is opt-in; the renderer owns the preference, so we only report.
    miniWindow.webContents.send('omni:mini-blur');
  });
  miniWindow.on('closed', () => {
    miniWindow = null;
  });
  return miniWindow;
}

function showMain() {
  const win = createMainWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  // The renderer's window state may still describe a surface that is no longer the
  // one on screen (it was hidden while the mini was up); tell it so it reconciles.
  sendWhenReady('omni:show-main');
}

/**
 * Tray left-click: toggle the mini window.
 *
 * The mini is the primary daily surface, so one click opens it and the same click
 * dismisses it (the tray icon behaves like the summon key). Double-click opens the
 * main window; "Open Omni" in the context menu always does too.
 */
function toggleMini() {
  if (miniWindow && miniWindow.isVisible()) hideMini();
  else showMini();
}

/**
 * RFC-004: the capsule form is gone. Minimise is a native taskbar minimise and close
 * hides to the tray; there is no floating anchor window to create, position or hide.
 */
function hideMainToTray() {
  if (!trayAvailable || !mainWindow) return false;
  mainWindow.hide();
  rendererState = 'mainHidden';
  persistState();
  return true;
}

function showMini() {
  const win = createMiniWindow();
  win.show();
  win.focus();
}

function hideMini() {
  if (miniWindow && miniWindow.isVisible()) miniWindow.hide();
}

function persistState() {
  writeWindowState({ lastState: rendererState, cleanExit: false, savedAt: Date.now() });
}

/* --------------------------------------------------------------------- tray */

/**
 * The tray is the only main-process surface with words on it, so it follows the
 * interface language: the renderer reports `settings.locale` and the menu/tooltip are
 * rebuilt in that language (no OS-level language change is attempted).
 */
const TRAY_TEXT = {
  en: {
    openMini: 'Open mini window',
    openMain: 'Open Omni',
    pauseAll: 'Pause all employees',
    settings: 'Settings',
    quit: 'Quit Omni',
    idle: 'Omni',
    running: (n) => `Omni — ${n} ${n === 1 ? 'task' : 'tasks'} running`,
  },
  zh: {
    openMini: '打开迷你窗口',
    openMain: '打开 Omni',
    pauseAll: '暂停所有数字员工',
    settings: '设置',
    quit: '退出 Omni',
    idle: 'Omni',
    running: (n) => `Omni — ${n} 个任务运行中`,
  },
};
let trayLocale = 'en';
const trayText = () => TRAY_TEXT[trayLocale] ?? TRAY_TEXT.en;

function applyTrayLocale(locale) {
  // Ignore anything other than the supported pair; the reply is the locale in effect.
  if (locale !== 'en' && locale !== 'zh') return trayLocale;
  const next = locale;
  if (next === trayLocale) return trayLocale;
  trayLocale = next;
  try {
    tray?.setToolTip(trayTooltip());
    tray?.setContextMenu(buildTrayMenu());
  } catch {
    /* the tray may be gone on shutdown */
  }
  return trayLocale;
}

function buildTrayMenu() {
  const text = trayText();
  return Menu.buildFromTemplate([
    { label: text.openMini, click: () => showMini() },
    { label: text.openMain, click: () => showMain() },
    { type: 'separator' },
    {
      label: text.pauseAll,
      click: () => {
        showMain();
        sendWhenReady('omni:estop');
      },
    },
    { label: text.settings, click: () => openRoute('settings') },
    { type: 'separator' },
    {
      label: text.quit,
      click: () => {
        pendingQuit = true;
        // A quit confirmation rendered inside a hidden window was invisible, which is
        // why tray → Quit looked dead. Show the main window first, then ask the
        // renderer for the prompt (it always answers: prompt or immediate quit).
        showMain();
        sendWhenReady('omni:quit-request');
      },
    },
  ]);
}

/**
 * The tray tooltip is the quiet status line: what the app is doing right now, visible on
 * hover without opening anything. The renderer owns the count (it knows the real task
 * statuses), the shell only renders it.
 */
let runningCount = 0;
function trayTooltip() {
  const text = trayText();
  if (!Number.isFinite(runningCount) || runningCount <= 0) return text.idle;
  return text.running(runningCount);
}

function setRunningCount(value) {
  const next = typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  if (next === runningCount) return;
  runningCount = next;
  try {
    tray?.setToolTip(trayTooltip());
  } catch {
    /* the tray may be gone on shutdown */
  }
}

function createTray() {
  try {
    // Issue 4: the tray icon path pointed at a file that did not exist, so the tray was
    // created with an EMPTY NativeImage — an invisible tray icon. Load a real asset and
    // refuse to install a tray that would be invisible: without a tray the shell
    // degrades to "close quits" (§2.6) instead of leaving an unreachable process.
    const image = loadIcon([trayIconPath, windowIconPath]);
    if (!image) throw new Error('no usable tray icon asset');
    trayLocale = 'en';
    tray = new Tray(image);
    tray.setToolTip(trayTooltip());
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', () => toggleMini());
    tray.on('double-click', () => showMain());
    tray.on('right-click', () => tray.setContextMenu(buildTrayMenu()));
    trayAvailable = true;
  } catch {
    // §2.6: no tray (some Linux desktops, or a missing icon asset) — the renderer
    // forbids hiding the window: the tray/menu entry stays as the way out.
    trayAvailable = false;
  }
}

/**
 * F5: a tray/menu action fired while the renderer was still loading was dropped
 * (no listener yet). Events are now queued until `did-finish-load` and flushed in
 * order, so "Open Omni → Settings" from a cold tray click always lands.
 */
const pendingToRenderer = [];
let rendererReady = false;

function sendWhenReady(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingToRenderer.push([channel, payload]);
    return;
  }
  if (rendererReady && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send(channel, payload);
    return;
  }
  pendingToRenderer.push([channel, payload]);
}

function flushPendingToRenderer() {
  rendererReady = true;
  while (pendingToRenderer.length > 0) {
    const [channel, payload] = pendingToRenderer.shift();
    try {
      mainWindow?.webContents.send(channel, payload);
    } catch {
      /* the window went away mid-flush; the next action re-queues */
    }
  }
}

function openRoute(route) {
  showMain();
  sendWhenReady('omni:navigate', route);
}

/* ------------------------------------------------------------- global key */

/** The three-state reaction to the physical key; shared by every registration. */
function onHotkeyPressed() {
  // §2.3 three-state logic is enforced by the renderer's window machine; the shell
  // only reports the physical key press.
  if (miniWindow && miniWindow.isVisible()) {
    if (miniWindow.isFocused()) {
      miniWindow.webContents.send('omni:hide-mini');
    } else {
      miniWindow.focus();
    }
    return;
  }
  if (mainWindow && mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.webContents.send('omni:hide-mini');
    return;
  }
  showMini();
}

/**
 * Register the summon key.
 *
 * F4: this used to `unregisterAll()` first, so a failed re-registration (unsupported
 * accelerator, a key another app grabbed) silently left the user with **no** summon
 * key at all. The new accelerator is now probed first and the old binding is kept
 * unless the new one actually took.
 */
function registerHotkey(accelerator) {
  if (typeof accelerator !== 'string' || accelerator.trim().length === 0) return false;
  if (accelerator === currentHotkey && globalShortcut.isRegistered(accelerator)) return true;

  // Electron can throw out of `register` for an unparsable accelerator
  // ("conversion failure from …"), so a bad user-configured key is a `false`
  // return, never an exception escaping the IPC handler.
  let ok = false;
  try {
    ok = globalShortcut.register(accelerator, onHotkeyPressed);
  } catch {
    ok = false;
  }
  if (!ok) {
    // The previous binding is still active; report the failure so the UI can say
    // "this combination is taken" and offer another.
    return false;
  }
  const previous = currentHotkey;
  currentHotkey = accelerator;
  if (previous && previous !== accelerator) {
    try {
      globalShortcut.unregister(previous);
    } catch {
      /* a leftover binding is harmless: the new one already works */
    }
  }
  return true;
}

/* ---------------------------------------------------------------------- ipc */

/** The BrowserWindow that owns an IPC sender, or null when it cannot be resolved. */
function senderWindow(event) {
  try {
    return BrowserWindow.fromWebContents(event.sender) || null;
  } catch {
    return null;
  }
}

/**
 * Durable audit journal (append-only JSONL in the profile directory). The path is
 * always derived from `app.getPath('userData')` here — the renderer can never choose
 * or learn it. Created lazily so requiring this module stays side-effect free and the
 * file only appears once the renderer actually journals something.
 */
let auditJournal = null;

function getAuditJournal() {
  if (!auditJournal) {
    auditJournal = createAuditJournal(path.join(app.getPath('userData'), 'audit.jsonl'));
  }
  return auditJournal;
}

/**
 * Only our own two renderer windows may read or append the journal (same rule as
 * `omni:window`; the browser preview has no bridge at all). The mini window runs the
 * same store and may record actions, so it is allowed too.
 */
function auditSenderAllowed(event) {
  const sender = senderWindow(event);
  if (!sender) return false;
  return Boolean((mainWindow && sender.id === mainWindow.id) || (miniWindow && sender.id === miniWindow.id));
}

function registerIpc() {
  ipcMain.handle('omni:platform', () => ({
    platform: process.platform,
    trayAvailable,
    hotkey: currentHotkey,
    version: app.getVersion(),
    safeStorageAvailable: safeStorage.isEncryptionAvailable(),
    isDev,
  }));

  ipcMain.handle('omni:register-hotkey', (_event, accelerator) => registerHotkey(accelerator));

  // F6: any string used to be accepted and persisted, so a corrupt value could put
  // the next cold start into a state the machine does not know. The list mirrors
  // `windowStates` in src/core/machines/window.ts (asserted by the Electron test).
  ipcMain.handle('omni:state', (_event, nextState) => {
    if (typeof nextState !== 'string' || !WINDOW_STATES.has(nextState)) return false;
    rendererState = nextState;
    persistState();
    return true;
  });

  ipcMain.handle('omni:tray-available', () => trayAvailable);

  /**
   * Durable audit journal. The renderer supplies only the event (never a path); the
   * main process validates the shape + hash chain, deduplicates retries and appends.
   * Results are bounded structured objects and nothing throws across IPC.
   */
  ipcMain.handle('omni:audit-read', (event) => {
    if (!auditSenderAllowed(event)) return { ok: false, code: 'AUDIT_JOURNAL_FORBIDDEN' };
    try {
      return getAuditJournal().readAll();
    } catch {
      return { ok: false, code: 'AUDIT_JOURNAL_IO' };
    }
  });

  ipcMain.handle('omni:audit-append', (event, input) => {
    if (!auditSenderAllowed(event)) return { ok: false, code: 'AUDIT_JOURNAL_FORBIDDEN' };
    try {
      return getAuditJournal().appendEvent(input ?? {});
    } catch {
      return { ok: false, code: 'AUDIT_JOURNAL_IO' };
    }
  });

  // The tray menu / tooltip follow the interface language ("en" | "zh"). Any other value
  // is ignored rather than stored; the reply is the locale actually in effect.
  ipcMain.handle('omni:locale', (_event, locale) => applyTrayLocale(locale));

  // A mini-window action that needs a page the mini cannot show (settings, approval
  // decision, task detail) asks the main window to open it: show main, then navigate it.
  ipcMain.handle('omni:open-in-main', (_event, route) => {
    const allowed = ['chat', 'tasks', 'approvals', 'agents', 'settings', 'credentials', 'skills', 'memory', 'flows', 'history', 'help'];
    if (typeof route !== 'string' || !allowed.includes(route)) return false;
    openRoute(route);
    return true;
  });

  // Quiet status for the tray tooltip: "Omni — 2 tasks running". Renderer-reported because
  // only the renderer knows which task statuses are active; the shell just formats it.
  ipcMain.handle('omni:activity', (_event, count) => {
    setRunningCount(count);
    return trayTooltip();
  });

  /**
   * Window commands are sender-aware (issues 6/13). `omni:window` used to act on the
   * main window no matter which renderer called it, so a mini title-bar control could
   * hide or close the MAIN window (and the mini's own close sent `hide-main`). The
   * sender now decides whose window is touched, and a mini window can never hide,
   * close or blank the main window:
   *
   *   main sender : show/hide/minimize/maximize the main window; show/hide the mini.
   *   mini sender : show/hide/close/pin the mini itself; "show-main" (expand) is the
   *                 one main-window command a mini may issue, and it also hides the mini.
   */
  ipcMain.handle('omni:window', (event, action) => {
    const sender = senderWindow(event);
    const fromMini = Boolean(sender && miniWindow && sender.id === miniWindow.id);
    const fromMain = Boolean(sender && mainWindow && sender.id === mainWindow.id);
    // Only our own two windows may drive window state (no devtools / foreign frame).
    if (!fromMini && !fromMain) return false;

    switch (action) {
      case 'show-main':
        // Expand from the mini is the only main-window command a mini may issue.
        showMain();
        if (fromMini) hideMini();
        return true;
      case 'hide-main':
        // Never let the mini hide (blank) the main window.
        if (fromMini) return false;
        // F7 (still true after RFC-004): with no tray/menu-bar entry, hiding the
        // window would leave no way back, so the shell refuses (§2.6).
        return hideMainToTray();
      case 'minimize-main':
        // "minimise own": the mini is frameless and not minimisable, so its minimise
        // control dismisses (hides) the mini; the main control minimises the main.
        if (fromMini) {
          hideMini();
          return true;
        }
        if (!mainWindow) return false;
        mainWindow.minimize();
        return true;
      case 'toggle-maximize':
        // A mini window is a 380×520 popup, not a maximisable form; only main toggles.
        if (fromMini || !mainWindow) return false;
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        else mainWindow.maximize();
        return true;
      case 'show-mini':
        showMini();
        return true;
      case 'hide-mini':
        hideMini();
        return true;
      // The mini's own minimise/close controls. Named explicitly so the mini renderer
      // never has to say "main": these only ever touch the mini window.
      case 'minimize-mini':
      case 'close-mini':
        hideMini();
        return true;
      case 'focus-mini':
        if (!miniWindow) return false;
        miniWindow.focus();
        return true;
      case 'toggle-mini-pin':
        if (!miniWindow) return false;
        // Always-on-top is the mini's pin control (issue 6); return the new state so
        // the button can reflect it.
        miniWindow.setAlwaysOnTop(!miniWindow.isAlwaysOnTop(), 'floating');
        return miniWindow.isAlwaysOnTop();
      default:
        return false;
    }
  });

  ipcMain.handle('omni:quit', () => {
    quitting = true;
    writeWindowState({ lastState: rendererState, cleanExit: true, savedAt: Date.now() });
    app.quit();
    return true;
  });

  /** OS keychain-backed secret storage (§6.10 / §7.13). */
  ipcMain.handle('omni:keychain', (_event, operation, payload) => {
    if (!safeStorage.isEncryptionAvailable()) return { ok: false, code: 'KEYCHAIN_UNAVAILABLE' };
    const file = path.join(app.getPath('userData'), 'vault.bin');
    if (operation === 'seal') {
      const encrypted = safeStorage.encryptString(String(payload));
      fs.writeFileSync(file, encrypted);
      return { ok: true };
    }
    if (operation === 'open') {
      try {
        return { ok: true, value: safeStorage.decryptString(fs.readFileSync(file)) };
      } catch {
        return { ok: false, code: 'KEYCHAIN_LOCKED' };
      }
    }
    return { ok: false, code: 'UNKNOWN_OPERATION' };
  });

  // Save exported text (chat transcripts) through a native save dialog. Bounded size,
  // sanitized file name; the renderer only receives {ok, path} or a bounded error code.
  ipcMain.handle('omni:save-text-file', async (_event, input) => {
    const content = input && typeof input === 'object' && typeof input.content === 'string' ? input.content : null;
    const rawName = input && typeof input === 'object' && typeof input.defaultName === 'string' ? input.defaultName : 'omni-export.md';
    if (content === null || content.length > 2_000_000) return { ok: false, code: 'EXPORT_INVALID' };
    const defaultName = rawName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120) || 'omni-export.md';
    if (!dialog || typeof dialog.showSaveDialog !== 'function') return { ok: false, code: 'EXPORT_UNAVAILABLE' };
    let picked;
    try {
      const owner = (BrowserWindow.getFocusedWindow && BrowserWindow.getFocusedWindow()) || mainWindow || undefined;
      let documents = '';
      try {
        documents = app.getPath('documents');
      } catch {
        documents = '';
      }
      picked = await dialog.showSaveDialog(owner, {
        title: 'Export',
        defaultPath: documents ? path.join(documents, defaultName) : defaultName,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
    } catch {
      return { ok: false, code: 'EXPORT_FAILED' };
    }
    if (!picked || picked.canceled || typeof picked.filePath !== 'string' || !picked.filePath) {
      return { ok: false, canceled: true };
    }
    try {
      fs.writeFileSync(picked.filePath, content, 'utf8');
      return { ok: true, path: picked.filePath };
    } catch {
      return { ok: false, code: 'EXPORT_WRITE_FAILED' };
    }
  });

  // Clipboard write for the WeChat draft helper: plain text only, bounded length,
  // no read API exposed. The renderer receives just a boolean.
  ipcMain.handle('omni:clipboard-write', (_event, text) => {
    if (typeof text !== 'string' || text.length === 0 || text.length > 4000) return false;
    try {
      clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  });

  // Native OS notification (task done / approval needed / failure). Title and body are
  // bounded plain text supplied by the renderer; nothing is read back from the OS.
  ipcMain.handle('omni:notify', (_event, input) => {
    const title = input && typeof input === 'object' && typeof input.title === 'string' ? input.title.trim() : '';
    const body = input && typeof input === 'object' && typeof input.body === 'string' ? input.body.trim() : '';
    if (!title || title.length > 120 || body.length > 300) return { ok: false, code: 'NOTIFY_INVALID' };
    try {
      if (typeof Notification !== 'function') return { ok: false, code: 'NOTIFY_UNSUPPORTED' };
      if (typeof Notification.isSupported === 'function' && !Notification.isSupported()) {
        return { ok: false, code: 'NOTIFY_UNSUPPORTED' };
      }
      const notification = new Notification({ title, ...(body ? { body } : {}), silent: false });
      if (!notification || typeof notification.show !== 'function') return { ok: false, code: 'NOTIFY_UNSUPPORTED' };
      notification.show();
      return { ok: true, shown: true };
    } catch {
      return { ok: false, code: 'NOTIFY_FAILED' };
    }
  });

  // Open a whitelisted desktop app through its registered protocol handler. Only two
  // fixed protocols exist; nothing is spawned from a path or a shell string.
  const APP_PROTOCOLS = { wechat: 'weixin://', qq: 'tencent://' };
  ipcMain.handle('omni:open-app', async (_event, app) => {
    const protocol = APP_PROTOCOLS[app];
    if (!protocol) return false;
    try {
      await shell.openExternal(protocol);
      return true;
    } catch {
      return false;
    }
  });

  // Local model trust: hash a file on disk and verify an optional detached signature
  // (tools/sign-model.mjs writes `<file>.sig`). No model bytes ever leave the main
  // process; the renderer gets only the digest, size and verdict.
  // Real model download: the user supplies an https URL (e.g. a GGUF from the model
  // provider) plus an optional SHA-256; the file lands in ~/Omni/models after the hash
  // is checked, and an existing file is never overwritten. The renderer only ever gets
  // a bounded result object — no stream is relayed through the renderer.
  ipcMain.handle('omni:model-download', async (_event, input) => {
    if (!input || typeof input !== 'object') return { ok: false, code: 'MODEL_URL_INVALID' };
    const url = typeof input.url === 'string' ? input.url : '';
    const fileName = typeof input.fileName === 'string' ? input.fileName : undefined;
    const expectedSha256 = typeof input.expectedSha256 === 'string' ? input.expectedSha256 : undefined;
    const result = await downloadModel({
      url,
      fileName,
      expectedSha256,
      destDir: path.join(os.homedir(), 'Omni', 'models'),
    });
    return result;
  });

  ipcMain.handle('omni:model-verify', async (_event, input) => {
    let target = input && typeof input === 'object' && typeof input.path === 'string' ? input.path : null;
    if (!target) {
      if (!dialog || typeof dialog.showOpenDialog !== 'function') {
        return { ok: false, canceled: false, code: 'MODEL_PICK_UNAVAILABLE' };
      }
      const owner = (BrowserWindow.getFocusedWindow && BrowserWindow.getFocusedWindow()) || mainWindow || undefined;
      let picked;
      try {
        picked = await dialog.showOpenDialog(owner, {
          title: 'Choose a model file',
          properties: ['openFile'],
          filters: [{ name: 'Model files', extensions: ['gguf', 'bin', 'safetensors', 'omni'] }],
        });
      } catch {
        return { ok: false, canceled: true };
      }
      if (!picked || picked.canceled || !Array.isArray(picked.filePaths) || !picked.filePaths[0]) {
        return { ok: false, canceled: true };
      }
      target = picked.filePaths[0];
    }
    try {
      return await verifyModelFile(target);
    } catch {
      return { ok: false, canceled: false, code: 'MODEL_VERIFY_FAILED' };
    }
  });

  ipcMain.handle('omni:open-external', (_event, url) => {
    try {
      const parsed = new URL(url);
      // F8: plain http hands the token-bearing OAuth redirect and any user content to
      // a network attacker. Only https may leave the app.
      if (parsed.protocol !== 'https:') return false;
      shell.openExternal(parsed.href).catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  });

  // Autostart (§11.1) — the renderer owns the preference and calls this.
  ipcMain.handle('omni:autostart', (_event, enabled) => {
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
    return app.getLoginItemSettings().openAtLogin;
  });
}

/* --------------------------------------------------------------- lifecycle */

/**
 * The whole lifecycle in one function, so `tests/electron-main.test.ts` can drive
 * the real branching with a mock `electron` module. Requiring this file must have
 * no side effects; the entry-point guard at the bottom of the file is what keeps
 * `pnpm desktop` (and the packaged app) behaving exactly as before.
 *
 * Resolves once the "ready" half has run. A second instance resolves
 * `{ started: false }` — it quits instead of opening windows.
 */
function bootstrap() {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    // A second launch must never open a second window: the first instance is
    // notified through `second-instance`, this process just exits.
    app.quit();
    return Promise.resolve({ started: false, reason: 'second-instance' });
  }

  app.on('second-instance', () => showMain());

  const ready = app.whenReady().then(() => {
    const previous = readWindowState();
    const startup = resolveStartup(previous);
    rendererState = startup.lastState;
    startupIntent = startup.emergency ? 'main' : startup.lastState === 'mainHidden' ? 'hidden' : 'main';
    registerIpc();
    createTray();
    createMainWindow();
    registerHotkey(DEFAULT_HOTKEY);
    if (startup.emergency) {
      mainWindow.webContents.once('did-finish-load', () => {
        mainWindow.webContents.send('omni:emergency-recovered');
      });
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
      else showMain();
    });

    return { started: true, trayAvailable };
  });

  app.on('before-quit', () => {
    quitting = true;
    writeWindowState({ lastState: rendererState, cleanExit: true, savedAt: Date.now() });
  });

  // The app must keep running when every visible window is hidden: that is the
  // whole point of the tray model (§2.2 rule 10).
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !trayAvailable) app.quit();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (pendingQuit) writeWindowState({ lastState: rendererState, cleanExit: true, savedAt: Date.now() });
  });

  return ready;
}

/** Read-only introspection used by the tests (and useful in a bug report). */
function inspectState() {
  return {
    quitting,
    trayAvailable,
    currentHotkey,
    rendererState,
    pendingQuit,
    windows: {
      main: Boolean(mainWindow),
      mini: Boolean(miniWindow),
    },
  };
}

module.exports = {
  bootstrap,
  resolveStartup,
  readWindowState,
  writeWindowState,
  rendererUrl,
  inspectState,
};

// Only the real entry point starts the lifecycle. Requiring the module (tests,
// tooling) must never touch `app`.
//
// `require.main === module` is NOT enough: Electron ≥ 28 loads the app entry
// through its own loader, so `require.main` is undefined there (verified against
// Electron 33.4.11: the classic guard silently produces a zero-window process).
// The app entry also has no `module.parent`, while a required module always does.
const isEntryPoint =
  require.main === module || (Boolean(process.versions.electron) && !module.parent);
if (isEntryPoint) bootstrap();
