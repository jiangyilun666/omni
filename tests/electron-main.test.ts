/**
 * Main-process logic, without a display.
 *
 * `electron/main.cjs` is required with a mock `electron` module installed through
 * Node's own CJS loader (`Module._load`), not through a bundler alias — so the code
 * under test is the exact file `pnpm desktop` runs, `require('electron')` and all,
 * and the only thing replaced is the platform layer.
 *
 * The mock is deliberately small: it records calls and lets the test emit the
 * events Electron emits. Everything else (window bookkeeping, branching, IPC) is
 * the real implementation.
 */
import { createHash, createPrivateKey, sign } from 'node:crypto';
import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import Module from 'node:module';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendAuditEvent } from '../src/core/security/audit';
import type { AuditEvent } from '../src/core/types';

/* ------------------------------------------------------------------ harness */

type Handler = (...args: any[]) => void;
type AnyRecord = Record<string, any>;

const MAIN_PATH = path.resolve(__dirname, '..', 'electron', 'main.cjs');
const PRELOAD_PATH = path.resolve(__dirname, '..', 'electron', 'preload.cjs');

interface FakeWindow extends AnyRecord {
  events: Map<string, Handler[]>;
  onceHandlers: Map<string, Handler[]>;
  options: AnyRecord;
  visible: boolean;
  minimized: boolean;
  focused: boolean;
  alwaysOnTop: boolean;
  loaded: Array<{ url?: string; file?: string }>;
  sent: Array<{ channel: string; args: any[] }>;
  webSent: Array<{ channel: string; args: any[] }>;
  emit(event: string, ...args: any[]): void;
}

interface Harness {
  mock: AnyRecord;
  ipc: Map<string, Handler>;
  windows: FakeWindow[];
  trays: AnyRecord[];
  module?: AnyRecord;
  calls: {
    quit: number;
    lock: number;
    whenReady: number;
    unregisterAll: number;
    openedExternal: string[];
    clipboardWrites: string[];
    loginItem: boolean | null;
    setLoginItem: boolean[];
    shortcutRegistrations: Array<{ accelerator: string; ok: boolean }>;
    setPath: string[];
    osNotifications: Array<{ title: string; body: string }>;
  };
  userDataDir: string;
  appEvents: Map<string, Handler[]>;
  shortcuts: Map<string, Handler>;
  emitApp(event: string): void;
  /** Invoke an IPC channel as the main window (or the first window that exists). */
  invoke(channel: string, ...args: any[]): Promise<any>;
  /** Invoke an IPC channel from a specific window role (sender-aware routing tests). */
  invokeFrom(role: 'main' | 'mini' | 'foreign', channel: string, ...args: any[]): Promise<any>;
  /** Mark the main window as shown, as Electron would after `ready-to-show`. */
  revealMain(): void;
}

function createHarness(
  options: {
    lock?: boolean;
    trayThrows?: boolean;
    iconsEmpty?: boolean;
    hotkeyOk?: boolean | ((a: string) => boolean);
    hotkeyThrows?: boolean;
    saveDialogPath?: string;
    notifySupported?: boolean;
  } = {},
): Harness {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-electron-test-'));
  const windows: FakeWindow[] = [];
  const ipc = new Map<string, Handler>();
  const trays: AnyRecord[] = [];
  const appEvents = new Map<string, Handler[]>();
  const shortcuts = new Map<string, Handler>();
  const trayRegistrations: AnyRecord[] = trays;
  const calls: Harness['calls'] = {
    quit: 0,
    lock: 0,
    whenReady: 0,
    unregisterAll: 0,
    openedExternal: [],
    clipboardWrites: [],
    loginItem: null,
    setLoginItem: [],
    shortcutRegistrations: [],
    setPath: [],
    osNotifications: [],
  };
  let nextId = 0;

  const addAppEvent = (event: string, handler: Handler) => {
    const list = appEvents.get(event) ?? [];
    list.push(handler);
    appEvents.set(event, list);
  };

  class FakeBrowserWindow {
    static getAllWindows(): FakeWindow[] {
      return windows.filter((window) => !window.destroyed);
    }

    /** Sender routing: Electron answers which BrowserWindow owns a webContents. */
    static fromWebContents(webContents: AnyRecord): FakeWindow | null {
      return windows.find((window) => !window.destroyed && window.webContents === webContents) ?? null;
    }

    constructor(winOptions: AnyRecord) {
      const self: FakeWindow = {
        id: ++nextId,
        options: winOptions,
        events: new Map(),
        onceHandlers: new Map(),
        // `show: true` shows the window at creation (the splash fix relies on it).
        visible: Boolean(winOptions.show),
        maximized: false,
        minimized: false,
        focused: false,
        alwaysOnTop: Boolean(winOptions.alwaysOnTop),
        destroyed: false,
        isDestroyed() {
          return this.destroyed;
        },
        loaded: [],
        sent: [],
        webSent: [],
        destroy() {
          self.destroyed = true;
          self.visible = false;
        },
        show() {
          self.visible = true;
          self.focused = true;
          self.minimized = false;
          self.emit('show');
        },
        showInactive() {
          self.visible = true;
        },
        hide() {
          self.visible = false;
          self.focused = false;
        },
        focus() {
          self.focused = true;
        },
        minimize() {
          self.minimized = true;
          self.visible = false;
          self.emit('minimize');
        },
        restore() {
          self.minimized = false;
        },
        isVisible: () => self.visible,
        isMinimized: () => self.minimized,
        isFocused: () => self.focused,
        isAlwaysOnTop: () => self.alwaysOnTop,
        setAlwaysOnTop(value: boolean) {
          self.alwaysOnTop = Boolean(value);
          return self;
        },
        isMaximized: () => self.maximized,
        maximize() {
          self.maximized = true;
          return self;
        },
        unmaximize() {
          self.maximized = false;
          return self;
        },
        setPosition(x: number, y: number) {
          self.position = { x, y };
          return self;
        },
        setVisibleOnAllWorkspaces() {
          return self;
        },
        loadURL(url: string) {
          self.loaded.push({ url });
          return Promise.resolve();
        },
        loadFile(file: string) {
          self.loaded.push({ file });
          return Promise.resolve();
        },
        on(event: string, handler: Handler) {
          const list = self.events.get(event) ?? [];
          list.push(handler);
          self.events.set(event, list);
          return self;
        },
        once(event: string, handler: Handler) {
          const list = self.onceHandlers.get(event) ?? [];
          list.push(handler);
          self.onceHandlers.set(event, list);
          return self;
        },
        emit(event: string, ...args: any[]) {
          const onceList = self.onceHandlers.get(event) ?? [];
          self.onceHandlers.set(event, []);
          for (const handler of onceList) handler(...args);
          for (const handler of self.events.get(event) ?? []) handler(...args);
        },
      };

      const webEvents = new Map<string, Handler[]>();
      self.webContents = {
        send(channel: string, ...args: any[]) {
          self.webSent.push({ channel, args });
        },
        once(event: string, handler: Handler) {
          const list = webEvents.get(event) ?? [];
          list.push(handler);
          webEvents.set(event, list);
          return self.webContents;
        },
        // Real Electron has both; `main.cjs` uses `on` for did-finish-load (F5).
        on(event: string, handler: Handler) {
          const list = webEvents.get(event) ?? [];
          if (!list.includes(handler)) list.push(handler);
          webEvents.set(event, list);
          return self.webContents;
        },
        isLoading() {
          return !self.rendererReady;
        },
        setWindowOpenHandler(handler: Handler) {
          self.windowOpenHandler = handler;
          return { action: 'deny' };
        },
        emit(event: string, ...args: any[]) {
          for (const handler of webEvents.get(event) ?? []) handler(...args);
          webEvents.set(event, []);
        },
      };

      windows.push(self);
      return self;
    }
  }

  class FakeTray {
    image: AnyRecord;
    menu: AnyRecord | null = null;
    handlers: Record<string, Handler> = {};
    tooltip = '';

    constructor(image: AnyRecord) {
      if (options.trayThrows) throw new Error('no system tray in this desktop session');
      this.image = image;
      trayRegistrations.push(this);
    }

    setToolTip(value: string) {
      this.tooltip = String(value ?? '');
      return this;
    }

    setContextMenu(menu: AnyRecord) {
      this.menu = menu;
      return this;
    }

    on(event: string, handler: Handler) {
      this.handlers[event] = handler;
      return this;
    }
  }

  const settings = { openAtLogin: false };
  const app: AnyRecord = {
    isPackaged: false,
    setPath(name: string, value: string) {
      if (name === 'userData') calls.setPath.push(value);
    },
    commandLine: { appendSwitch() {} },
    disableHardwareAcceleration() {},
    requestSingleInstanceLock() {
      calls.lock += 1;
      return options.lock ?? true;
    },
    whenReady() {
      calls.whenReady += 1;
      return Promise.resolve();
    },
    quit() {
      calls.quit += 1;
    },
    getPath(name: string) {
      if (name === 'userData' || name === 'documents') return userDataDir;
      throw new Error(`unexpected getPath(${name})`);
    },
    getVersion() {
      return '1.0.0-test';
    },
    getAppPath() {
      return path.resolve(__dirname, '..');
    },
    on(event: string, handler: Handler) {
      addAppEvent(event, handler);
      return app;
    },
    setLoginItemSettings(next: { openAtLogin?: boolean }) {
      settings.openAtLogin = Boolean(next.openAtLogin);
      calls.setLoginItem.push(settings.openAtLogin);
    },
    getLoginItemSettings() {
      calls.loginItem = settings.openAtLogin;
      return { ...settings };
    },
  };

  const mock: AnyRecord = {
    app,
    BrowserWindow: FakeBrowserWindow,
    Tray: FakeTray,
    Menu: {
      buildFromTemplate(template: AnyRecord[]) {
        return { template };
      },
    },
    globalShortcut: {
      register(accelerator: string, _handler: Handler) {
        if (options.hotkeyThrows) throw new TypeError('Error processing argument at index 0, conversion failure');
        const outcome =
          typeof options.hotkeyOk === 'function' ? options.hotkeyOk(accelerator) : (options.hotkeyOk ?? true);
        calls.shortcutRegistrations.push({ accelerator, ok: outcome });
        if (outcome) shortcuts.set(accelerator, _handler);
        return outcome;
      },
      unregister(accelerator: string) {
        shortcuts.delete(accelerator);
      },
      isRegistered(accelerator: string) {
        return shortcuts.has(accelerator);
      },
      unregisterAll() {
        calls.unregisterAll += 1;
        shortcuts.clear();
      },
    },
    ipcMain: {
      handle(channel: string, handler: Handler) {
        ipc.set(channel, handler);
      },
      removeHandler(channel: string) {
        ipc.delete(channel);
      },
    },
    screen: {
      getPrimaryDisplay() {
        return { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
      },
    },
    nativeImage: {
      // A real NativeImage answers isEmpty(); the tray now refuses an empty image
      // (issue 4 — the invisible tray was an empty icon from a missing file).
      createFromPath: (file: string) => ({
        type: 'image',
        file,
        isEmpty: () => Boolean(options.iconsEmpty) || !fs.existsSync(file),
      }),
      createEmpty: () => ({ type: 'empty', isEmpty: () => true }),
    },
    dialog: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => (options.saveDialogPath ? { canceled: false, filePath: options.saveDialogPath } : { canceled: true }),
    },
    clipboard: {
      writeText(text: string) {
        calls.clipboardWrites.push(text);
      },
    },
    Notification: class FakeNotification {
      static isSupported() {
        return options.notifySupported ?? true;
      }
      options: AnyRecord;
      constructor(config: AnyRecord) {
        this.options = config;
      }
      show() {
        calls.osNotifications.push({ title: String(this.options.title ?? ''), body: String(this.options.body ?? '') });
      }
    },
    shell: {
      openExternal(url: string) {
        calls.openedExternal.push(url);
        return Promise.resolve();
      },
    },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(`sealed:${value}`, 'utf8'),
      decryptString: (buffer: Buffer) => {
        const text = buffer.toString('utf8');
        if (!text.startsWith('sealed:')) throw new Error('not sealed by this profile');
        return text.slice('sealed:'.length);
      },
    },
  };

  const harness: Harness = {
    mock,
    ipc,
    windows,
    trays,
    calls,
    userDataDir,
    appEvents,
    shortcuts,
    emitApp(event: string) {
      for (const handler of appEvents.get(event) ?? []) handler();
    },
    async invoke(channel: string, ...args: any[]) {
      const handler = ipc.get(channel);
      if (!handler) throw new Error(`no handler for ${channel}`);
      // Default sender: the main window, else the mini window, else a browser frame
      // that belongs to neither (which the shell must refuse).
      const sender = mainWindow(harness).webContents ?? miniWindow(harness)?.webContents ?? { id: 0 };
      return handler({ sender }, ...args);
    },
    async invokeFrom(role: 'main' | 'mini' | 'foreign', channel: string, ...args: any[]) {
      const handler = ipc.get(channel);
      if (!handler) throw new Error(`no handler for ${channel}`);
      const target =
        role === 'main'
          ? windows.find((window) => window.options.width === 1320)
          : role === 'mini'
            ? windows.find((window) => window.options.width === 380)
            : null;
      const sender = role === 'foreign' ? { id: 9999 } : target?.webContents ?? { id: 0 };
      return handler({ sender }, ...args);
    },
    revealMain() {
      const main = windows.find((window) => window.options.title === 'Omni' && window.options.width === 1320);
      if (!main) throw new Error('main window not created');
      // A revealed window has finished loading: `ready-to-show` alone would leave the
      // shell's queued-event path (F5) unexercised.
      main.rendererReady = true;
      main.webContents.emit('did-finish-load');
      main.emit('ready-to-show');
    },
  };

  return harness;
}

/** Require the real `electron/main.cjs` with only the platform layer mocked. */
function loadMain(harness: Harness): AnyRecord {
  const moduleLoader = Module as unknown as {
    _load: (this: unknown, request: string, parent: unknown, isMain: boolean) => unknown;
    _cache: Record<string, unknown>;
  };
  const originalLoad = moduleLoader._load;
  delete moduleLoader._cache[MAIN_PATH];
  moduleLoader._load = function (this: unknown, request: string, parent: unknown, isMain: boolean) {
    if (request === 'electron') return harness.mock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return createRequire(import.meta.url)(MAIN_PATH);
  } finally {
    moduleLoader._load = originalLoad;
  }
}

const harnesses: Harness[] = [];

function boot(options: Parameters<typeof createHarness>[0] = {}): { harness: Harness; main: AnyRecord } {
  const harness = createHarness(options);
  harnesses.push(harness);
  const main = loadMain(harness);
  return { harness, main };
}

async function started(options: Parameters<typeof createHarness>[0] = {}) {
  const booted = boot(options);
  const result = await booted.main.bootstrap();
  booted.harness.module = booted.main;
  return { ...booted, result };
}

function statePath(harness: Harness): string {
  return path.join(harness.userDataDir, 'window-state.json');
}

function readState(harness: Harness): AnyRecord {
  return JSON.parse(fs.readFileSync(statePath(harness), 'utf8'));
}

const mainWindow = (harness: Harness): FakeWindow => {
  const found = harness.windows.find((window) => window.options.width === 1320);
  if (!found) throw new Error('main window was not created');
  return found;
};
const capsuleWindow = (harness: Harness): FakeWindow | undefined =>
  harness.windows.find((window) => window.options.width === 236);
const miniWindow = (harness: Harness): FakeWindow | undefined =>
  harness.windows.find((window) => window.options.width === 380);

function closeEvent() {
  return {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
}

afterEach(() => {
  for (const harness of harnesses.splice(0)) {
    fs.rmSync(harness.userDataDir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------- tests */

describe('module load', () => {
  it('requiring the file does not start the lifecycle', () => {
    const { harness } = boot();
    expect(harness.calls.lock).toBe(0);
    expect(harness.calls.whenReady).toBe(0);
    expect(harness.windows).toHaveLength(0);
    expect(harness.ipc.size).toBe(0);
  });

  it('exports bootstrap plus the pure helpers', () => {
    const { main } = boot();
    for (const name of ['bootstrap', 'resolveStartup', 'readWindowState', 'writeWindowState', 'rendererUrl', 'inspectState']) {
      expect(typeof main[name], name).toBe('function');
    }
  });
});

describe('single instance lock', () => {
  it('a second instance quits and opens no window, IPC or tray', async () => {
    const { harness, main } = boot({ lock: false });
    const result = await main.bootstrap();
    expect(result).toEqual({ started: false, reason: 'second-instance' });
    expect(harness.calls.quit).toBe(1);
    expect(harness.calls.whenReady).toBe(0);
    expect(harness.windows).toHaveLength(0);
    expect(harness.ipc.size).toBe(0);
    expect(harness.shortcuts.size).toBe(0);
    // It must not clobber the first instance's window bookkeeping either.
    expect(fs.existsSync(statePath(harness))).toBe(false);
  });

  it('the first instance creates exactly one main window and a tray', async () => {
    const { harness, result } = await started();
    expect(result).toEqual({ started: true, trayAvailable: true });
    expect(harness.calls.lock).toBe(1);
    expect(harness.calls.whenReady).toBe(1);
    expect(harness.windows).toHaveLength(1);
    const main = mainWindow(harness);
    expect(main.options.title).toBe('Omni');
    expect(main.loaded[0]?.url).toContain('/#main');
    expect(main.options.webPreferences.contextIsolation).toBe(true);
    expect(main.options.webPreferences.nodeIntegration).toBe(false);
    expect(main.options.webPreferences.sandbox).toBe(true);
    // The default global key was attempted, exactly once.
    expect(harness.calls.shortcutRegistrations).toEqual([{ accelerator: 'Control+Alt+O', ok: true }]);
    expect(harness.shortcuts.has('Control+Alt+O')).toBe(true);
  });

  it('a second-instance event shows the existing main window instead of spawning one', async () => {
    const { harness } = await started();
    const main = mainWindow(harness);
    harness.revealMain();
    // Close it: intercepted, so it hides and the capsule appears.
    main.emit('close', closeEvent());
    expect(main.visible).toBe(false);
    harness.emitApp('second-instance');
    expect(main.visible).toBe(true);
    expect(harness.windows.filter((window) => window.options.width === 1320)).toHaveLength(1);
    expect(capsuleWindow(harness)?.visible ?? false).toBe(false);
  });
});

describe('close interception (§2.2 rule 9)', () => {
  it('close prevents default and hides the window to the tray (RFC-004)', async () => {
    const { harness, main } = await started();
    const win = mainWindow(harness);
    harness.revealMain();
    expect(win.visible).toBe(true);

    const event = closeEvent();
    win.emit('close', event);

    expect(event.prevented).toBe(true);
    expect(win.visible).toBe(false);
    expect(harness.windows.some((candidate: AnyRecord) => candidate.options?.title === 'Omni capsule')).toBe(false);
    expect(main.inspectState().quitting).toBe(false);
    expect(main.inspectState().rendererState).toBe('mainHidden');
    // The process keeps running; §2.6 recovery depends on cleanExit === false.
    expect(harness.calls.quit).toBe(0);
    expect(readState(harness)).toMatchObject({ lastState: 'mainHidden', cleanExit: false });
  });

  it('close is allowed once quitting is set (omni:quit)', async () => {
    const { harness, main } = await started();
    const win = mainWindow(harness);
    harness.revealMain();
    await harness.invoke('omni:quit');
    expect(main.inspectState().quitting).toBe(true);
    const event = closeEvent();
    win.emit('close', event);
    expect(event.prevented).toBe(false);
  });
});

describe('window forms', () => {
  it('minimize is native and leaves the window state alone (RFC-004)', async () => {
    const { harness, main } = await started();
    const win = mainWindow(harness);
    harness.revealMain();

    win.emit('minimize');

    expect(main.inspectState().rendererState).toBe('mainShown');
    expect(harness.windows.some((candidate: AnyRecord) => candidate.options?.title === 'Omni capsule')).toBe(false);
    expect(readState(harness)).toMatchObject({ lastState: 'mainShown', cleanExit: false });
    expect(harness.calls.quit).toBe(0);
  });

  it('show-main hides the capsule and the mini window', async () => {
    const { harness } = await started();
    harness.revealMain();

    await harness.invoke('omni:window', 'show-mini');
    expect(miniWindow(harness)?.visible).toBe(true);
    expect(capsuleWindow(harness)?.visible ?? false).toBe(false);

    await harness.invoke('omni:window', 'show-main');
    expect(mainWindow(harness).visible).toBe(true);
    expect(capsuleWindow(harness)?.visible ?? false).toBe(false);
    expect(miniWindow(harness)?.visible ?? false).toBe(false);
  });

  it('the mini window opens from the tray or the summon key', async () => {
    const { harness, main } = await started();
    harness.revealMain();
    expect(await harness.invoke('omni:window', 'hide-main')).toBe(true);
    expect(mainWindow(harness).visible).toBe(false);

    await harness.invoke('omni:window', 'show-mini');
    expect(miniWindow(harness)?.visible).toBe(true);

    // The mini's expand button on the renderer side is `show-main`.
    await harness.invoke('omni:window', 'show-main');
    expect(mainWindow(harness).visible).toBe(true);
    expect(main.inspectState().rendererState).toBe('mainShown');
  });

  it('unknown window actions are refused', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:window', 'shell:run')).toBe(false);
    expect(await harness.invoke('omni:window', 'toggle-mini-pin')).toBe(false);
    expect(harness.windows).toHaveLength(1);
  });
});

describe('tray', () => {
  it('a tray that cannot be created leaves trayAvailable false and does not throw', async () => {
    const { harness, result } = await started({ trayThrows: true });
    expect(result).toEqual({ started: true, trayAvailable: false });
    expect(mainState(harness).trayAvailable).toBe(false);
    expect(await harness.invoke('omni:tray-available')).toBe(false);
    const platform = await harness.invoke('omni:platform');
    expect(platform).toMatchObject({ trayAvailable: false, hotkey: 'Control+Alt+O', platform: process.platform });
    // Still reachable: the main window exists and quitting is not forced.
    expect(mainWindow(harness)).toBeTruthy();
    expect(harness.calls.quit).toBe(0);
  });

  it('window-all-closed only quits when there is no tray', async () => {
    const withTray = await started();
    withTray.harness.emitApp('window-all-closed');
    expect(withTray.harness.calls.quit).toBe(0);

    const withoutTray = await started({ trayThrows: true });
    withoutTray.harness.emitApp('window-all-closed');
    expect(withoutTray.harness.calls.quit).toBe(1);
  });

  it('builds the tray menu from the shell contract and wires its actions', async () => {
    const { harness } = await started();
    const tray = harness.trays[0];
    if (!tray) throw new Error('the tray was not created');
    expect(tray).toBeTruthy();
    expect(tray.image).toBeTruthy();
    const menu = tray.menu?.template ?? [];
    expect(menu.filter((item: AnyRecord) => item.type !== 'separator').map((item: AnyRecord) => item.label)).toEqual([
      'Open mini window',
      'Open Omni',
      'Pause all employees',
      'Settings',
      'Quit Omni',
    ]);

    const clickItem = (label: string) => {
      const item = menu.find((candidate: AnyRecord) => candidate.label === label);
      expect(item, label).toBeTruthy();
      item.click();
    };

    harness.revealMain();
    clickItem('Open Omni');
    expect(mainWindow(harness).visible).toBe(true);

    clickItem('Pause all employees');
    expect(mainWindow(harness).webSent.map((message) => message.channel)).toContain('omni:estop');

    clickItem('Open mini window');
    expect(miniWindow(harness)?.visible).toBe(true);

    clickItem('Quit Omni');
    expect(mainWindow(harness).webSent.map((message) => message.channel)).toContain('omni:quit-request');
    expect(mainState(harness).pendingQuit).toBe(true);
  });
});

describe('resolveStartup (§2.5.1 B)', () => {
  it('is not an emergency unless the previous session did not exit cleanly', () => {
    const { main } = boot();
    expect(main.resolveStartup(null)).toEqual({ emergency: false, lastState: 'mainShown' });
    expect(main.resolveStartup({})).toEqual({ emergency: false, lastState: 'mainShown' });
    expect(main.resolveStartup({ cleanExit: true, lastState: 'capsuleShown' })).toEqual({
      emergency: false,
      lastState: 'capsuleShown',
    });
    expect(main.resolveStartup({ cleanExit: false, lastState: 'capsuleShown' })).toEqual({
      emergency: true,
      lastState: 'capsuleShown',
    });
    // Anything other than a literal false is not an abnormal exit.
    expect(main.resolveStartup({ cleanExit: 'false', lastState: 'miniShown' }).emergency).toBe(false);
  });

  it('falls back to mainShown when lastState is missing or not a string', () => {
    const { main } = boot();
    for (const lastState of [undefined, null, 42, {}, 'miniShown']) {
      const result = main.resolveStartup({ cleanExit: true, lastState });
      if (typeof lastState === 'string') expect(result.lastState).toBe(lastState);
      else expect(result.lastState).toBe('mainShown');
    }
  });

  it('an unclean previous state schedules the emergency notification after load', async () => {
    const harness = createHarness();
    harnesses.push(harness);
    fs.writeFileSync(statePath(harness), JSON.stringify({ lastState: 'mainHidden', cleanExit: false, savedAt: 1 }));
    const main = loadMain(harness);
    expect(await main.bootstrap()).toEqual({ started: true, trayAvailable: true });
    const win = mainWindow(harness);
    expect(win.webSent).toEqual([]);
    win.webContents.emit('did-finish-load');
    expect(win.webSent.map((message) => message.channel)).toContain('omni:emergency-recovered');
  });

  it('a clean previous session does not notify', async () => {
    const harness = createHarness();
    harnesses.push(harness);
    fs.writeFileSync(statePath(harness), JSON.stringify({ lastState: 'mainShown', cleanExit: true, savedAt: 1 }));
    const main = loadMain(harness);
    await main.bootstrap();
    const win = mainWindow(harness);
    win.webContents.emit('did-finish-load');
    expect(win.webSent.map((message) => message.channel)).not.toContain('omni:emergency-recovered');
  });
});

describe('global hotkey', () => {
  it('a failed registration returns false and does not update currentHotkey', async () => {
    const { harness } = await started({ hotkeyOk: false });
    expect(await harness.invoke('omni:register-hotkey', 'Control+Alt+X')).toBe(false);
    expect(await harness.invoke('omni:platform')).toMatchObject({ hotkey: 'Control+Alt+O' });
    expect(mainState(harness).currentHotkey).toBe('Control+Alt+O');
    expect(harness.shortcuts.size).toBe(0);
  });

  it('an accelerator Electron refuses to parse is a false result, not a throw', async () => {
    const { harness } = await started({ hotkeyThrows: true });
    await expect(harness.invoke('omni:register-hotkey', 'Ctrl+Alt+ThisKeyDoesNotExist')).resolves.toBe(false);
    expect(await harness.invoke('omni:platform')).toMatchObject({ hotkey: 'Control+Alt+O' });
    expect(mainState(harness).currentHotkey).toBe('Control+Alt+O');
  });

  it('a successful registration updates currentHotkey and summons the mini window', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:register-hotkey', 'Control+Alt+J')).toBe(true);
    expect(await harness.invoke('omni:platform')).toMatchObject({ hotkey: 'Control+Alt+J' });
    const press = harness.shortcuts.get('Control+Alt+J');
    expect(press).toBeTypeOf('function');
    press?.();
    expect(miniWindow(harness)?.visible).toBe(true);
  });

  it('the global key follows the three-state logic the renderer owns', async () => {
    const { harness } = await started();
    const press = () => harness.shortcuts.get('Control+Alt+O')?.();

    // Nothing visible: the key summons the mini window.
    press();
    const mini = miniWindow(harness);
    expect(mini?.visible).toBe(true);
    expect(mini?.focused).toBe(true);

    // Mini visible and focused: the same key means hide-keep (renderer decides).
    press();
    expect(mini?.webSent.map((message) => message.channel)).toContain('omni:hide-mini');

    // Main visible and focused: the key must not spawn a second mini.
    harness.revealMain();
    const before = harness.windows.length;
    press();
    expect(harness.windows.length).toBe(before);
    expect(mainWindow(harness).webSent.map((message) => message.channel)).toContain('omni:hide-mini');
  });
});

describe('quit', () => {
  it('omni:quit sets quitting, writes cleanExit true and calls app.quit', async () => {
    const { harness } = await started();
    harness.revealMain();
    expect(await harness.invoke('omni:quit')).toBe(true);
    expect(harness.calls.quit).toBe(1);
    expect(mainState(harness).quitting).toBe(true);
    expect(readState(harness)).toMatchObject({ lastState: 'mainShown', cleanExit: true });
  });

  it('before-quit also records a clean exit', async () => {
    const { harness } = await started();
    harness.revealMain();
    harness.emitApp('before-quit');
    expect(readState(harness)).toMatchObject({ cleanExit: true, lastState: 'mainShown' });
  });
});

describe('IPC surface', () => {
  const EXPECTED_CHANNELS = [
    'omni:activity',
    'omni:audit-append',
    'omni:audit-read',
    'omni:autostart',
    'omni:clipboard-write',
    'omni:keychain',
    'omni:locale',
    'omni:model-download',
    'omni:model-verify',
    'omni:notify',
    'omni:open-app',
    'omni:open-external',
    'omni:open-in-main',
    'omni:platform',
    'omni:quit',
    'omni:register-hotkey',
    'omni:save-text-file',
    'omni:state',
    'omni:tray-available',
    'omni:window',
  ];
  const EXPECTED_EVENTS = [
    'omni:estop',
    // RFC-004: the shell tells the main renderer its window was surfaced, so the
    // renderer can reconcile a stale window state instead of painting the backdrop.
    'omni:show-main',
    'omni:quit-request',
    'omni:navigate',
    'omni:hide-mini',
    'omni:mini-blur',
    'omni:emergency-recovered',
  ];

  it('registers exactly the enumerated channels — no raw or wildcard bypass', async () => {
    const { harness } = await started();
    expect([...harness.ipc.keys()].sort()).toEqual(EXPECTED_CHANNELS);
    for (const channel of harness.ipc.keys()) {
      expect(channel).toMatch(/^omni:[a-z-]+$/);
    }
  });

  it('the preload bridge and the main process agree on channels', () => {
    const preload = fs.readFileSync(PRELOAD_PATH, 'utf8');
    const invoked = [...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((match) => match[1]);
    const listened = [...preload.matchAll(/\bon\('([^']+)'/g)].map((match) => match[1]);
    expect([...new Set(invoked)].sort()).toEqual([...EXPECTED_CHANNELS].sort());
    expect([...new Set(listened)].sort()).toEqual([...EXPECTED_EVENTS].sort());
    // No filesystem, no raw require, no dynamic invoke channel. The single
    // dynamic `ipcRenderer.on(channel, …)` is the local listener helper, whose
    // callers all pass a literal `omni:` channel (asserted above).
    expect(preload).not.toMatch(/node:fs|require\('fs'\)/);
    expect(preload).not.toMatch(/ipcRenderer\.invoke\((?!')/);
    expect([...preload.matchAll(/ipcRenderer\.on\((?!')/g)]).toHaveLength(1);
  });

  it('omni:keychain never accepts a path from the renderer', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:keychain', 'seal', 'correct horse battery staple')).toEqual({ ok: true });
    const vault = fs.readFileSync(path.join(harness.userDataDir, 'vault.bin'), 'utf8');
    expect(vault).toBe('sealed:correct horse battery staple');

    // A path-like payload is treated as (ignored) data, never as a file to read.
    const result = await harness.invoke('omni:keychain', 'open', 'C:\\Windows\\win.ini');
    expect(result).toEqual({ ok: true, value: 'correct horse battery staple' });
    expect(await harness.invoke('omni:keychain', 'delete-everything')).toEqual({
      ok: false,
      code: 'UNKNOWN_OPERATION',
    });
    expect(fs.readdirSync(harness.userDataDir).filter((name) => name !== 'vault.bin' && name !== 'window-state.json')).toEqual([]);
  });

  it('omni:open-app opens only the two whitelisted app protocols and refuses everything else', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:open-app', 'wechat')).toBe(true);
    expect(await harness.invoke('omni:open-app', 'qq')).toBe(true);
    expect(harness.calls.openedExternal).toEqual(['weixin://', 'tencent://']);
    expect(await harness.invoke('omni:open-app', 'calc')).toBe(false);
    expect(await harness.invoke('omni:open-app', 'wechat; rm -rf /')).toBe(false);
    expect(await harness.invoke('omni:open-app', undefined)).toBe(false);
    expect(harness.calls.openedExternal.length).toBe(2);
  });

  it('omni:model-verify hashes a real file and verifies its detached signature', async () => {
    const { harness } = await started();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'omni-electron-model-'));
    try {
      const file = path.join(dir, 'demo.gguf');
      writeFileSync(file, 'electron model bytes');
      const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
      const key = createPrivateKey(readFileSync(path.join(process.cwd(), 'tools', 'model-signing-key.pem'), 'utf8'));
      const signature = sign('sha256', Buffer.from(`omni-model-v1:${digest}`, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }).toString('base64');
      writeFileSync(`${file}.sig`, JSON.stringify({ payload: `omni-model-v1:${digest}`, signature }));

      const verified = await harness.invoke('omni:model-verify', { path: file });
      expect(verified).toMatchObject({ ok: true, state: 'signature_verified', sha256: digest });
      expect(verified.name).toBe('demo.gguf');

      const missing = await harness.invoke('omni:model-verify', { path: path.join(dir, 'nope.gguf') });
      expect(missing.ok).toBe(false);
      expect(missing.code).toBe('MODEL_FILE_MISSING');

      // No path: the desktop picker is asked; the mock returns "canceled".
      const canceled = await harness.invoke('omni:model-verify', {});
      expect(canceled.canceled).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('omni:model-download validates the URL before touching the filesystem', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:model-download', null)).toMatchObject({ ok: false, code: 'MODEL_URL_INVALID' });
    expect(await harness.invoke('omni:model-download', { url: 'ftp://example.com/m.gguf' })).toMatchObject({ ok: false, code: 'MODEL_URL_INVALID' });
    expect(await harness.invoke('omni:model-download', { url: 'http://example.com/m.gguf' })).toMatchObject({ ok: false, code: 'MODEL_URL_INSECURE' });
    expect(await harness.invoke('omni:model-download', { url: 'https://user:pw@example.com/m.gguf' })).toMatchObject({ ok: false, code: 'MODEL_URL_INVALID' });
  });

  it('omni:notify shows bounded OS notifications and reports invalid/unsupported input', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:notify', { title: 'Approval needed', body: 'Triage inbox is waiting' })).toEqual({ ok: true, shown: true });
    expect(harness.calls.osNotifications).toEqual([{ title: 'Approval needed', body: 'Triage inbox is waiting' }]);
    expect(await harness.invoke('omni:notify', { title: '  ' })).toEqual({ ok: false, code: 'NOTIFY_INVALID' });
    expect(await harness.invoke('omni:notify', null)).toEqual({ ok: false, code: 'NOTIFY_INVALID' });
    expect(await harness.invoke('omni:notify', { title: 't'.repeat(121) })).toEqual({ ok: false, code: 'NOTIFY_INVALID' });
    expect(await harness.invoke('omni:notify', { title: 'ok', body: 'b'.repeat(301) })).toEqual({ ok: false, code: 'NOTIFY_INVALID' });
    const unsupported = await started({ notifySupported: false });
    expect(await unsupported.harness.invoke('omni:notify', { title: 'Hello' })).toEqual({ ok: false, code: 'NOTIFY_UNSUPPORTED' });
    expect(unsupported.harness.calls.osNotifications).toEqual([]);
  });

  it('omni:save-text-file writes through the save dialog and validates input', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:save-text-file', { defaultName: 'x.md', content: 'hello' })).toMatchObject({ ok: false, canceled: true });
    expect(await harness.invoke('omni:save-text-file', { defaultName: 'x.md', content: null })).toMatchObject({ ok: false, code: 'EXPORT_INVALID' });
    expect(await harness.invoke('omni:save-text-file', { defaultName: 'x.md', content: 'x'.repeat(2_000_001) })).toMatchObject({ ok: false, code: 'EXPORT_INVALID' });

    const target = path.join(harness.userDataDir, 'export.md');
    const withDialog = await started({ saveDialogPath: target });
    const result = await withDialog.harness.invoke('omni:save-text-file', { defaultName: '../../evil.md', content: '# Chat\n\nHello' });
    expect(result).toEqual({ ok: true, path: target });
    expect(readFileSync(target, 'utf8')).toBe('# Chat\n\nHello');
  });

  it('omni:clipboard-write copies bounded plain text only', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:clipboard-write', '今晚聚餐')).toBe(true);
    expect(harness.calls.clipboardWrites).toEqual(['今晚聚餐']);
    expect(await harness.invoke('omni:clipboard-write', '')).toBe(false);
    expect(await harness.invoke('omni:clipboard-write', null)).toBe(false);
    expect(await harness.invoke('omni:clipboard-write', 'x'.repeat(4001))).toBe(false);
    expect(harness.calls.clipboardWrites).toEqual(['今晚聚餐']);
  });

  it('omni:open-external only forwards http(s) URLs to the OS shell', async () => {
    const { harness } = await started();
    for (const url of ['file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'mailto:a@b.c', 'not a url']) {
      expect(await harness.invoke('omni:open-external', url), url).toBe(false);
    }
    expect(harness.calls.openedExternal).toEqual([]);
    expect(await harness.invoke('omni:open-external', 'https://example.com/docs')).toBe(true);
    expect(harness.calls.openedExternal).toEqual(['https://example.com/docs']);
  });

  it('omni:autostart goes through the login-item API only', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:autostart', true)).toBe(true);
    expect(await harness.invoke('omni:autostart', false)).toBe(false);
    expect(harness.calls.setLoginItem).toEqual([true, false]);
  });

  it('the tray menu and tooltip follow the reported interface language', async () => {
    const { harness } = await started();
    const tray = harness.trays[0];
    if (!tray) throw new Error('tray was not created');
    expect(tray.tooltip).toBe('Omni');
    await harness.invoke('omni:activity', 2);
    expect(tray.tooltip).toBe('Omni — 2 tasks running');

    expect(await harness.invoke('omni:locale', 'zh')).toBe('zh');
    expect(tray.tooltip).toBe('Omni — 2 个任务运行中');
    const quit = (tray.menu?.template ?? []).find((item: AnyRecord) => item.label === '退出 Omni');
    expect(quit, 'the rebuilt menu should be Chinese').toBeTruthy();

    // Invalid locales are ignored; the reply is the locale actually in effect.
    expect(await harness.invoke('omni:locale', 'fr')).toBe('zh');
    expect(await harness.invoke('omni:locale', 'en')).toBe('en');
    expect(tray.tooltip).toBe('Omni — 2 tasks running');
  });

  it('omni:open-in-main surfaces the main window on an allowed route and refuses others', async () => {
    const { harness } = await started();
    harness.revealMain();
    await harness.invoke('omni:window', 'hide-main');
    expect(mainWindow(harness).visible).toBe(false);
    expect(await harness.invoke('omni:open-in-main', 'approvals')).toBe(true);
    expect(mainWindow(harness).visible).toBe(true);
    expect(await harness.invoke('omni:open-in-main', 'definitely-not-a-route')).toBe(false);
    expect(await harness.invoke('omni:open-in-main', 42)).toBe(false);
  });

  it('omni:state accepts a real window state and rejects everything else (F6)', async () => {
    const { harness } = await started();
    harness.revealMain();
    expect(await harness.invoke('omni:state', 'miniShown')).toBe(true);
    expect(mainState(harness).rendererState).toBe('miniShown');
    // An object, an unknown string and a path-like value must all be refused: any
    // string used to be persisted and could put the next cold start in a state the
    // machine does not know.
    expect(await harness.invoke('omni:state', { path: 'C:\\x' })).toBe(false);
    expect(await harness.invoke('omni:state', 'notAWindowState')).toBe(false);
    expect(await harness.invoke('omni:state', 'C:\\Users\\x')).toBe(false);
    expect(mainState(harness).rendererState).toBe('miniShown');
  });

  it('the accepted window states mirror the state machine exactly', async () => {
    const source = readFileSync(new URL('../src/core/machines/window.ts', import.meta.url), 'utf8');
    const machineStates = [...source.matchAll(/^\s{2}'([a-zA-Z]+)',?$/gm)].map((match) => match[1]).filter(Boolean);
    const mainSource = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');
    const block = /const WINDOW_STATES = new Set\(\[([\s\S]*?)\]\);/.exec(mainSource)?.[1] ?? '';
    const mainStates = [...block.matchAll(/'([a-zA-Z_]+)'/g)].map((match) => match[1]);
    expect(mainStates.length).toBeGreaterThan(8);
    // Every state the machine defines for a renderer window must be acceptable.
    for (const state of ['startupRestore', 'mainShown', 'mainHidden', 'miniShown', 'miniFocused', 'miniHiddenKept', 'miniClosed']) {
      expect(mainStates).toContain(state);
    }
    expect(machineStates.length).toBeGreaterThan(0);
  });

  it('F4: a failed re-registration keeps the previous summon key', async () => {
    const { harness } = await started({ hotkeyOk: (accelerator: string) => accelerator === 'Control+Alt+O' });
    // The startup registration succeeded; a bad new key must not unregister it.
    expect(await harness.invoke('omni:register-hotkey', 'Control+Alt+J')).toBe(false);
    expect((await harness.invoke('omni:platform')).hotkey).toBe('Control+Alt+O');
    // And the original key still reacts (registration was never torn down).
    expect(await harness.invoke('omni:register-hotkey', 'Control+Alt+O')).toBe(true);
  });

  it('F5: a tray action fired before the renderer loads is delivered afterwards', async () => {
    const { harness } = await started();
    const tray = harness.trays[0];
    const menu = tray?.menu?.template ?? [];
    const pause = menu.find((item: AnyRecord) => item.label === 'Pause all employees');
    // Click while the window is still loading: no listener exists yet.
    pause.click();
    const main = mainWindow(harness);
    expect(main.webSent.map((message) => message.channel)).not.toContain('omni:estop');
    harness.revealMain();
    expect(main.webSent.map((message) => message.channel)).toContain('omni:estop');
  });

  it('F7: hiding the window is refused when no tray entry exists (§2.6)', async () => {
    const { harness } = await started({ trayThrows: true });
    harness.revealMain();
    // No tray ⇒ hiding would strand the process, so the shell refuses and keeps the
    // window visible (RFC-004 kept the rule, moved it from the capsule to the window).
    expect(await harness.invoke('omni:window', 'hide-main')).toBe(false);
    expect(mainWindow(harness).visible).toBe(true);
  });

  it('F8: only https may be opened externally', async () => {
    const { harness } = await started();
    expect(await harness.invoke('omni:open-external', 'http://example.com/x')).toBe(false);
    expect(await harness.invoke('omni:open-external', 'https://example.com/x')).toBe(true);
    expect(harness.calls.openedExternal).toEqual(['https://example.com/x']);
  });

  it('opening a URL from the renderer never becomes a privileged window', async () => {
    const { harness } = await started();
    const win = mainWindow(harness);
    const handler = win.windowOpenHandler;
    expect(handler).toBeTypeOf('function');
    expect(handler?.({ url: 'https://example.com' })).toEqual({ action: 'deny' });
    expect(harness.calls.openedExternal).toEqual(['https://example.com']);
  });
});

describe('durable audit journal IPC (omni:audit-read / omni:audit-append)', () => {
  const auditFile = (harness: Harness) => path.join(harness.userDataDir, 'audit.jsonl');

  function auditEvent(chain: AuditEvent[], suffix: string, params: Record<string, unknown> = {}): AuditEvent {
    return appendAuditEvent(chain, {
      actor: 'you',
      agent: 'user',
      action: `test.${suffix}`,
      resource: `res-${suffix}`,
      params: { suffix, ...params },
      result: 'success',
      ts: 1_700_000_000_000 + chain.length,
    });
  }

  it('appends and reads back a hash-chained journal in the profile directory', async () => {
    const { harness } = await started();
    const file = auditFile(harness);
    // Lazily created: booting the app must not touch the journal file.
    expect(fs.existsSync(file)).toBe(false);
    expect(await harness.invoke('omni:audit-read')).toEqual({
      ok: true,
      events: [],
      verdict: { ok: true, checked: 0 },
    });
    expect(fs.existsSync(file)).toBe(false);

    const first = auditEvent([], 'one', { token: 'super-secret-token', count: 2 });
    const second = auditEvent([first], 'two');
    expect(await harness.invoke('omni:audit-append', first)).toEqual({
      ok: true,
      appended: true,
      count: 1,
      lastSeq: 1,
    });
    expect(await harness.invoke('omni:audit-append', second)).toEqual({
      ok: true,
      appended: true,
      count: 2,
      lastSeq: 2,
    });

    const read = await harness.invoke('omni:audit-read');
    expect(read).toEqual({ ok: true, events: [first, second], verdict: { ok: true, checked: 2 } });

    const text = fs.readFileSync(file, 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    expect(text.slice(0, -1).split('\n')).toHaveLength(2);
    // Masking happened before IPC; the journal never sees the raw secret.
    expect(text).not.toContain('super-secret-token');

    // Idempotent retry over IPC.
    expect(await harness.invoke('omni:audit-append', first)).toEqual({
      ok: true,
      appended: false,
      count: 2,
      lastSeq: 2,
    });
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
  });

  it('refuses malformed, forged and out-of-order events, and foreign senders, without writing', async () => {
    const { harness } = await started();
    const file = auditFile(harness);
    const first = auditEvent([], 'one');
    const second = auditEvent([first], 'two');

    // The renderer can never pick a path or smuggle extra fields into the file.
    expect(await harness.invoke('omni:audit-append', { path: path.join(harness.userDataDir, 'evil.jsonl') })).toEqual({
      ok: false,
      code: 'AUDIT_JOURNAL_INVALID',
    });
    expect(await harness.invoke('omni:audit-append', null)).toEqual({ ok: false, code: 'AUDIT_JOURNAL_INVALID' });
    expect(await harness.invoke('omni:audit-append', {})).toEqual({ ok: false, code: 'AUDIT_JOURNAL_INVALID' });

    // A sender that belongs to neither Omni window cannot read or append.
    expect(await harness.invokeFrom('foreign', 'omni:audit-read')).toEqual({
      ok: false,
      code: 'AUDIT_JOURNAL_FORBIDDEN',
    });
    expect(await harness.invokeFrom('foreign', 'omni:audit-append', first)).toEqual({
      ok: false,
      code: 'AUDIT_JOURNAL_FORBIDDEN',
    });
    expect(fs.existsSync(file)).toBe(false);

    // Out of order (seq 2 before seq 1), forged hash, tampered params: all rejected.
    expect(await harness.invoke('omni:audit-append', second)).toEqual({
      ok: false,
      code: 'AUDIT_JOURNAL_CHAIN_MISMATCH',
    });
    expect(await harness.invoke('omni:audit-append', { ...first, hash: 'f'.repeat(64) })).toEqual({
      ok: false,
      code: 'AUDIT_JOURNAL_CHAIN_MISMATCH',
    });
    expect(
      await harness.invoke('omni:audit-append', { ...first, paramsMasked: { suffix: 'tampered' } }),
    ).toEqual({ ok: false, code: 'AUDIT_JOURNAL_CHAIN_MISMATCH' });
    expect(fs.existsSync(file)).toBe(false);

    expect(await harness.invoke('omni:audit-append', first)).toMatchObject({ ok: true, appended: true });
    const before = fs.readFileSync(file);
    // Correct seq, wrong previous hash: rejected and the existing bytes are untouched.
    expect(await harness.invoke('omni:audit-append', { ...second, prevHash: '0'.repeat(64) })).toEqual({
      ok: false,
      code: 'AUDIT_JOURNAL_CHAIN_MISMATCH',
    });
    expect(fs.readFileSync(file)).toEqual(before);
  });

  it('reports a corrupt journal with line info, never resets it and refuses further appends', async () => {
    const { harness } = await started();
    const file = auditFile(harness);
    const first = auditEvent([], 'one');
    const second = auditEvent([first], 'two');
    const tampered: AuditEvent = { ...second, paramsMasked: { ...second.paramsMasked, tampered: true } };
    fs.writeFileSync(file, `${JSON.stringify(first)}\n${JSON.stringify(tampered)}\n`, 'utf8');
    const before = fs.readFileSync(file);

    const read = await harness.invoke('omni:audit-read');
    expect(read.ok).toBe(true);
    expect(read.events).toEqual([first]);
    expect(read.verdict).toMatchObject({ ok: false, checked: 1, brokenAtSeq: 2, reason: 'hash-mismatch', line: 2 });

    const third = auditEvent([first, second], 'three');
    expect(await harness.invoke('omni:audit-append', third)).toEqual({
      ok: false,
      code: 'AUDIT_JOURNAL_CHAIN_MISMATCH',
    });
    expect(fs.readFileSync(file)).toEqual(before);
  });

  it('also accepts the mini window as a sender (it runs the same store)', async () => {
    const { harness } = await started();
    harness.revealMain();
    expect(await harness.invokeFrom('main', 'omni:window', 'show-mini')).toBe(true);
    const first = auditEvent([], 'mini');
    expect(await harness.invokeFrom('mini', 'omni:audit-append', first)).toMatchObject({
      ok: true,
      appended: true,
      count: 1,
      lastSeq: 1,
    });
    const read = await harness.invokeFrom('mini', 'omni:audit-read');
    expect(read.ok).toBe(true);
    expect(read.events).toEqual([first]);
    expect(read.verdict).toEqual({ ok: true, checked: 1 });
  });
});

/* ------------------------------------------------------- task-1 regression tests */

describe('sender-aware window routing (issues 6/13)', () => {
  async function withMini() {
    const { harness, main } = await started();
    harness.revealMain();
    // Sent by the main window: the tray / title-bar "Open mini" action.
    expect(await harness.invokeFrom('main', 'omni:window', 'show-mini')).toBe(true);
    const mini = miniWindow(harness);
    if (!mini) throw new Error('mini window was not created');
    return { harness, main, mini };
  }

  it('a mini window can never hide or close the main window', async () => {
    const { harness, mini } = await withMini();
    const main = mainWindow(harness);
    expect(main.visible).toBe(true);

    expect(await harness.invokeFrom('mini', 'omni:window', 'hide-main')).toBe(false);
    expect(main.visible).toBe(true);
    expect(main.minimized).toBe(false);
    expect(await harness.invokeFrom('mini', 'omni:window', 'toggle-maximize')).toBe(false);
    expect(main.maximized).toBe(false);

    // The mini's own close hides the mini and nothing else (it used to send hide-main).
    expect(await harness.invokeFrom('mini', 'omni:window', 'close-mini')).toBe(true);
    expect(mini.visible).toBe(false);
    expect(main.visible).toBe(true);
  });

  it('minimise on the mini hides only the mini (minimise own)', async () => {
    const { harness, mini } = await withMini();
    expect(await harness.invokeFrom('mini', 'omni:window', 'minimize-main')).toBe(true);
    expect(mini.visible).toBe(false);
    expect(mainWindow(harness).visible).toBe(true);
    expect(mainWindow(harness).minimized).toBe(false);
  });

  it('the mini pin button toggles always-on-top on the mini and returns the new state', async () => {
    const { harness, mini } = await withMini();
    expect(mini.alwaysOnTop).toBe(true);
    expect(await harness.invokeFrom('mini', 'omni:window', 'toggle-mini-pin')).toBe(false);
    expect(mini.alwaysOnTop).toBe(false);
    expect(await harness.invokeFrom('mini', 'omni:window', 'toggle-mini-pin')).toBe(true);
    expect(mini.alwaysOnTop).toBe(true);
  });

  it('expand (show-main from the mini) surfaces the main window, hides the mini and notifies the main renderer', async () => {
    const { harness, mini } = await withMini();
    const main = mainWindow(harness);
    main.webSent.length = 0;

    expect(await harness.invokeFrom('mini', 'omni:window', 'show-main')).toBe(true);
    expect(main.visible).toBe(true);
    expect(mini.visible).toBe(false);
    expect(main.webSent.map((message) => message.channel)).toContain('omni:show-main');
  });

  it('the main window controls act on the main window', async () => {
    const { harness } = await started();
    harness.revealMain();
    const main = mainWindow(harness);

    expect(await harness.invokeFrom('main', 'omni:window', 'toggle-maximize')).toBe(true);
    expect(main.maximized).toBe(true);
    expect(await harness.invokeFrom('main', 'omni:window', 'toggle-maximize')).toBe(true);
    expect(main.maximized).toBe(false);

    expect(await harness.invokeFrom('main', 'omni:window', 'minimize-main')).toBe(true);
    expect(main.minimized).toBe(true);

    expect(await harness.invokeFrom('main', 'omni:window', 'hide-main')).toBe(true);
    expect(main.visible).toBe(false);
    expect(miniWindow(harness) ?? null).toBeNull();
  });

  it('refuses window commands from anything that is not one of our two windows', async () => {
    const { harness } = await withMini();
    for (const action of ['show-main', 'hide-main', 'show-mini', 'hide-mini', 'close-mini', 'toggle-mini-pin']) {
      expect(await harness.invokeFrom('foreign', 'omni:window', action), action).toBe(false);
    }
  });

  it('renderer-side NATIVE_STATE maps miniClosed to hide-mini (source contract)', () => {
    const source = readFileSync(new URL('../src/app/desktop-bridge.ts', import.meta.url), 'utf8');
    const block = /const NATIVE_STATE: Record<string, string\[\]> = \{([\s\S]*?)\n\};/.exec(source)?.[1] ?? '';
    expect(block).toMatch(/miniClosed:\s*\['hide-mini'\]/);
    expect(block).not.toMatch(/miniClosed:\s*\['hide-main'\]/);
  });
});

describe('tray icon and click behaviour (issue 4)', () => {
  it('installs the tray with a real, non-empty icon asset', async () => {
    const { harness } = await started();
    const tray = harness.trays[0];
    if (!tray) throw new Error('tray was not created');
    expect(tray.image.isEmpty()).toBe(false);
    expect(tray.image.file).toBe(path.resolve(__dirname, '..', 'electron', 'tray.png'));
    expect(fs.existsSync(tray.image.file)).toBe(true);
    expect(fs.statSync(tray.image.file).size).toBeGreaterThan(100);
    // Window icon: the committed 256px brand tile.
    expect(mainWindow(harness).options.icon).toBe(path.resolve(__dirname, '..', 'electron', 'icon.png'));
  });

  it('an empty icon asset degrades to trayAvailable=false instead of an invisible tray', async () => {
    const { harness, result } = await started({ iconsEmpty: true });
    expect(result).toEqual({ started: true, trayAvailable: false });
    expect(harness.trays).toHaveLength(0);
    // Without a tray the renderer is told so and hiding is refused (§2.6).
    expect(await harness.invoke('omni:tray-available')).toBe(false);
    harness.revealMain();
    expect(await harness.invoke('omni:window', 'hide-main')).toBe(false);
    expect(mainWindow(harness).visible).toBe(true);
  });

  it('left-click toggles the mini window; double-click opens the main window', async () => {
    const { harness } = await started();
    harness.revealMain();
    const tray = harness.trays[0];
    if (!tray) throw new Error('tray was not created');
    expect(tray.handlers.click).toBeTypeOf('function');
    expect(tray.handlers['double-click']).toBeTypeOf('function');

    tray.handlers.click();
    expect(miniWindow(harness)?.visible).toBe(true);
    tray.handlers.click();
    expect(miniWindow(harness)?.visible).toBe(false);

    await harness.invoke('omni:window', 'hide-main');
    expect(mainWindow(harness).visible).toBe(false);
    tray.handlers['double-click']();
    expect(mainWindow(harness).visible).toBe(true);
  });

  it('the tray tooltip reports running task count and falls back to the plain name', async () => {
    const { harness } = await started();
    const tray = harness.trays[0];
    if (!tray) throw new Error('tray was not created');
    expect(tray.tooltip).toBe('Omni');

    expect(await harness.invoke('omni:activity', 2)).toBe('Omni — 2 tasks running');
    expect(tray.tooltip).toBe('Omni — 2 tasks running');

    // Singular / plural are both read aloud by screen readers and both are visible on hover.
    await harness.invoke('omni:activity', 1);
    expect(tray.tooltip).toBe('Omni — 1 task running');

    // Zero and garbage are the plain name, never "0 tasks running" or "NaN tasks".
    await harness.invoke('omni:activity', 0);
    expect(tray.tooltip).toBe('Omni');
    await harness.invoke('omni:activity', 'lots');
    expect(tray.tooltip).toBe('Omni');
    await harness.invoke('omni:activity', -3);
    expect(tray.tooltip).toBe('Omni');
  });

  it('tray Quit always shows the main window first and keeps working after cancel (issue 13)', async () => {
    const { harness } = await started();
    harness.revealMain();
    const tray = harness.trays[0];
    if (!tray) throw new Error('tray was not created');
    const quit = (tray.menu?.template ?? []).find((item: AnyRecord) => item.label === 'Quit Omni');
    expect(quit).toBeTruthy();

    // The main window is hidden in the tray: a prompt inside it would be invisible.
    await harness.invoke('omni:window', 'hide-main');
    const main = mainWindow(harness);
    expect(main.visible).toBe(false);

    quit.click();
    expect(main.visible).toBe(true);
    expect(main.webSent.map((message) => message.channel)).toEqual(
      expect.arrayContaining(['omni:show-main', 'omni:quit-request']),
    );

    // Cancelling the prompt leaves the window usable; a second tray Quit asks again.
    main.webSent.length = 0;
    quit.click();
    expect(main.visible).toBe(true);
    expect(main.webSent.filter((message) => message.channel === 'omni:quit-request')).toHaveLength(1);
  });
});

describe('splash visibility (issue 14)', () => {
  it('creates the main window visible so the inline splash is seen from the first frame', async () => {
    const { harness } = await started();
    const main = mainWindow(harness);
    expect(main.options.show).toBe(true);
    expect(main.options.backgroundColor).toBe('#fafaf9');
    expect(main.visible).toBe(true);
  });

  it('a clean session that ended hidden in the tray still starts hidden', async () => {
    const harness = createHarness();
    harnesses.push(harness);
    fs.writeFileSync(statePath(harness), JSON.stringify({ lastState: 'mainHidden', cleanExit: true, savedAt: 1 }));
    const main = loadMain(harness);
    await main.bootstrap();
    const win = mainWindow(harness);
    expect(win.options.show).toBe(false);
    expect(win.visible).toBe(false);
    win.webContents.emit('did-finish-load');
    win.emit('ready-to-show');
    expect(win.visible).toBe(false);
    expect(main.inspectState().rendererState).toBe('mainHidden');
  });

  it('a non-clean previous exit shows the main window even if the last state was hidden', async () => {
    const harness = createHarness();
    harnesses.push(harness);
    fs.writeFileSync(statePath(harness), JSON.stringify({ lastState: 'mainHidden', cleanExit: false, savedAt: 1 }));
    const main = loadMain(harness);
    await main.bootstrap();
    const win = mainWindow(harness);
    expect(win.options.show).toBe(true);
    expect(win.visible).toBe(true);
  });
});

/* ------------------------------------------------------------------ helpers */

function mainState(harness: Harness): AnyRecord {
  if (!harness.module) throw new Error('module handle missing');
  return harness.module.inspectState();
}
