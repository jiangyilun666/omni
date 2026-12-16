/**
 * Desktop bridge.
 *
 * The renderer is the same application in both environments. When the Electron
 * preload has injected `window.omni`, this hook turns the window state machine's
 * output into native window commands and routes native events back into the store,
 * so the desktop build and the browser preview cannot diverge in behaviour.
 *
 * Everything here is optional: with no bridge the app runs exactly as the preview
 * shell does, which is what the tests and screenshots exercise.
 */
import { useEffect } from 'react';
import type { WindowState } from '../core/machines/window';
import { activeTaskStatuses } from '../core/machines/task';
import { useAppState, useStore } from './store-context';
import type { AuditAppendResult, AuditReadResult } from './audit-journal';

export interface OmniBridge {
  isDesktop: boolean;
  platform: () => Promise<{
    platform: string;
    trayAvailable: boolean;
    hotkey: string;
    version: string;
    safeStorageAvailable: boolean;
    isDev: boolean;
  }>;
  registerHotkey: (accelerator: string) => Promise<boolean>;
  reportState: (state: string) => Promise<boolean>;
  trayAvailable: () => Promise<boolean>;
  window: (action: string) => Promise<boolean>;
  quit: () => Promise<boolean>;
  keychain: (operation: 'seal' | 'open', payload?: string) => Promise<{ ok: boolean; value?: string; code?: string }>;
  openExternal: (url: string) => Promise<boolean>;
  setAutostart: (enabled: boolean) => Promise<boolean>;
  /** Report how many tasks are active, for the tray tooltip. Returns the tooltip text. */
  reportActivity?: (count: number) => Promise<string>;
  /** Ask the desktop shell to show the main window on a route (used by the mini window). */
  openInMain?: (route: string) => Promise<boolean>;
  /**
   * Download a model file from a user-supplied https URL into ~/Omni/models. Resolves
   * with the final path, SHA-256 and size, or a bounded error code; the renderer never
   * receives the byte stream.
   */
  downloadModel?: (input: { url: string; fileName?: string; expectedSha256?: string }) => Promise<
    | { ok: true; path: string; fileName: string; sha256: string; sizeBytes: number; hashVerified: boolean }
    | { ok: false; code: string; sha256?: string; sizeBytes?: number; fileName?: string }
  >;
  /** Save an exported text file (chat transcript) through a native save dialog. */
  saveTextFile?: (input: { defaultName: string; content: string }) => Promise<
    { ok: true; path: string } | { ok: false; canceled?: boolean; code?: string }
  >;
  /**
   * Hash a local model file and verify its optional detached `.sig`. Without `path`
   * the desktop opens a file picker. Model contents never reach the renderer.
   */
  verifyModelFile?: (input?: { path?: string }) => Promise<import('../core/models/trust').ModelVerificationResult>;
  /** Copy plain text to the system clipboard (used by the WeChat draft helper). */
  writeClipboard?: (text: string) => Promise<boolean>;
  /** Show a native OS notification (bounded plain text). */
  notify?: (input: { title: string; body?: string }) => Promise<{ ok: true; shown: true } | { ok: false; code: string }>;
  /**
   * Durable append-only audit journal (Electron main). `auditRead` returns the verified
   * events plus a chain verdict; `auditAppend` validates and fsyncs one hashed event.
   * Absent in the browser preview, where localStorage remains the only audit store.
   */
  auditRead?: () => Promise<AuditReadResult>;
  auditAppend?: (event: unknown) => Promise<AuditAppendResult>;
  /** Open a whitelisted desktop app (WeChat / QQ) via the OS protocol handler. */
  openApp?: (app: 'wechat' | 'qq') => Promise<boolean>;
  /** Tell the shell the interface language so the tray menu/tooltip follow it. */
  reportLocale?: (locale: 'en' | 'zh') => Promise<string>;
  onEstop: (handler: () => void) => () => void;
  onQuitRequest: (handler: () => void) => () => void;
  onNavigate: (handler: (route: string) => void) => () => void;
  onHideMini: (handler: () => void) => () => void;
  onShowMain: (handler: () => void) => () => void;
  onMiniBlur: (handler: () => void) => () => void;
  onEmergencyRecovered: (handler: () => void) => () => void;
}

declare global {
  interface Window {
    omni?: OmniBridge;
  }
}

/** Window state → the native windows that should exist (§2.5.1). */
const NATIVE_STATE: Record<string, string[]> = {
  mainShown: ['show-main'],
  mainHidden: ['hide-main'],
  miniShown: ['show-mini'],
  miniFocused: ['show-mini', 'focus-mini'],
  miniHiddenKept: ['hide-mini'],
  // The mini's close button used to send `hide-main`: closing the miniature window
  // hid the MAIN window and left the mini on screen (issue 6). A closed mini hides
  // itself and nothing else — `hide-main` from a mini sender is refused by the shell.
  miniClosed: ['hide-mini'],
  startupRestore: [],
  quitConfirm: [],
  __end: [],
};

/**
 * Send a one-shot native window command (minimise, etc.).
 *
 * Minimising is deliberately *not* a state transition (RFC-004): the OS taskbar owns it.
 * That made it easy to leave the renderer-side call as a no-op, which is exactly what
 * happened — the title-bar minimised button did nothing on the real app. The click now
 * asks the shell directly; `false` means "no desktop shell is attached", so the preview
 * can say so instead of looking broken.
 */
export type WindowCommand =
  | 'minimize-main'
  | 'toggle-maximize'
  | 'hide-main'
  | 'show-main'
  | 'show-mini'
  | 'hide-mini'
  | 'minimize-mini'
  | 'close-mini'
  | 'focus-mini'
  | 'toggle-mini-pin';

export function requestWindowCommand(action: WindowCommand): boolean {
  const api = typeof window === 'undefined' ? undefined : window.omni;
  if (!api) return false;
  void api.window(action);
  return true;
}

export function useDesktopBridge(options: { reportWindowState?: boolean } = {}): boolean {
  const reportWindowState = options.reportWindowState ?? true;
  const store = useStore();
  const isDesktop = typeof window !== 'undefined' && Boolean(window.omni?.isDesktop);
  const windowState = useAppState((state) => state.window.state);
  const quitting = useAppState((state) => state.runtime.quit);
  const hotkey = useAppState((state) => state.settings.hotkey);
  const launchAtLogin = useAppState((state) => state.settings.launchAtLogin);
  const locale = useAppState((state) => state.settings.locale);
  const activeTasks = useAppState(
    (state) => state.tasks.filter((task) => activeTaskStatuses.includes(task.status)).length,
  );

  // Native → store.
  useEffect(() => {
    const api = window.omni;
    if (!api) return;
    void api.platform().then((info) => {
      store.setTrayAvailable(info.trayAvailable);
      void api.registerHotkey(hotkey);
    });
    const offs = [
      api.onEstop(() => store.engageEStop()),
      api.onQuitRequest(() => store.requestQuit()),
      api.onNavigate((route) => store.navigate(route)),
      api.onHideMini(() => store.dismissMini()),
      api.onShowMain?.(() => store.syncFromShell()),
      api.onMiniBlur(() => {
        if (store.state.settings.miniClickOutsideHides && store.state.window.state === 'miniFocused') {
          store.dismissMini();
        }
      }),
      api.onEmergencyRecovered(() => {
        store.setUi({});
      }),
    ];
    return () => offs.forEach((off) => off());
    // Mounted once: the store instance is stable for the process lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Store → native. Only the window that owns the machine reports bookkeeping;
  // otherwise three renderers overwrite one record (found on the real binary).
  useEffect(() => {
    const api = window.omni;
    if (!api) return;
    if (reportWindowState) void api.reportState(windowState);
    for (const action of NATIVE_STATE[windowState as WindowState] ?? []) {
      void api.window(action);
    }
  }, [windowState, reportWindowState]);

  useEffect(() => {
    // Only ask the shell to exit when the window machine actually reached quit.
    // Without the `quitting` guard this effect runs on mount and terminates the
    // freshly launched desktop app before its first paint.
    if (!window.omni || !quitting) return;
    void window.omni.quit().then(() => undefined);
  }, [quitting]);

  useEffect(() => {
    if (!window.omni) return;
    void window.omni.registerHotkey(hotkey);
  }, [hotkey]);

  useEffect(() => {
    if (!window.omni) return;
    void window.omni.setAutostart(launchAtLogin);
  }, [launchAtLogin]);

  // The tray menu and tooltip follow the interface language.
  useEffect(() => {
    if (!window.omni?.reportLocale) return;
    void window.omni.reportLocale(locale).catch(() => undefined);
  }, [locale]);

  // The tray tooltip is the quiet status line: "Omni — 2 tasks running". Only the renderer
  // knows which statuses are active, so it reports the count whenever it changes.
  useEffect(() => {
    // Only the window that owns the shared bookkeeping reports the tray status: the mini
    // window has its own store copy and must not overwrite the count with a stale one.
    if (!reportWindowState || !window.omni?.reportActivity) return;
    void window.omni.reportActivity(activeTasks).catch(() => undefined);
  }, [activeTasks, reportWindowState]);

  return isDesktop;
}
