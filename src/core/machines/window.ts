/**
 * Window system machine — §2.5.1 diagrams A + B, minus the capsule form.
 *
 * **RFC-004 removed the capsule.** §2.2 rule 1 used to say "minimise → the capsule
 * appears"; the capsule was a floating top-of-screen anchor with its own window, its
 * own state pair (`胶囊显示` / `胶囊手动隐藏`) and its own preference that the shell had
 * to keep in sync. It produced the most defects of any surface (a window that did not
 * know which form it was, a hidden capsule resurrected by close/minimize, hiding the
 * capsule with no tray entry) and it is not what a desktop app user expects: minimise
 * means the taskbar, close means the tray.
 *
 * What remains is three forms and five meaningful states:
 *
 *   main window  ── close ──▶ hidden (tray keeps the process alive)
 *   main window  ── summon key ──▶ mini
 *   mini         ── X ──▶ closed (session to history, app still running)
 *
 * Minimising is a *native* window operation, not a state: the OS taskbar owns it, so
 * the renderer has nothing to track and no transition to get wrong.
 *
 * The design document still draws the capsule edges; `machines/registry.ts` declares
 * each one as an intentional removal with a reason, and the drift test accepts a drawn
 * edge only if it exists in code *or* is declared removed (RFC-004).
 */
import { createMachine, INITIAL, TERMINAL, t, type Transition } from './engine';

export type WindowState =
  | typeof INITIAL
  | 'mainShown'
  | 'mainHidden'
  | 'miniShown'
  | 'miniFocused'
  | 'miniHiddenKept'
  | 'miniClosed'
  | 'startupRestore'
  | 'quitConfirm'
  | typeof TERMINAL;

export interface WindowCtx {
  /** §2.3 level 2: with no tray entry, hiding the window would strand the process. */
  trayAvailable: boolean;
  runningTasks: number;
  /** OS-level focus of the mini window (global-key race handling). */
  miniHasFocus: boolean;
  /** §2.6 emergency recovery / §2.5.1 B start priority */
  emergency: boolean;
  alwaysShowMain: boolean;
  hasPersistedState: boolean;
  /** Legacy profiles may still name a capsule state; the store normalises it. */
  lastSessionState?: 'mainShown' | 'mainHidden' | 'capsuleShown' | 'capsuleManuallyHidden';
  quitAcknowledged: boolean;
}

export const windowStates = [
  INITIAL,
  'startupRestore',
  'mainShown',
  'mainHidden',
  'miniShown',
  'miniFocused',
  'miniHiddenKept',
  'miniClosed',
  'quitConfirm',
  TERMINAL,
] as const;

const base = {
  trayAvailable: true,
  runningTasks: 0,
  miniHasFocus: false,
  emergency: false,
  alwaysShowMain: false,
  hasPersistedState: false,
  quitAcknowledged: false,
} satisfies WindowCtx;

export function defaultWindowCtx(overrides: Partial<WindowCtx> = {}): WindowCtx {
  return { ...base, ...overrides };
}

/**
 * Closing the main window hides it only when there is a way back (§2.6). With no tray
 * entry the process would be unreachable, so the renderer must refuse to hide.
 */
export const canHideMain = (ctx: WindowCtx): boolean => ctx.trayAvailable;

const transitions: Transition<WindowCtx>[] = [
  /* ---- plain start ---- */
  t(INITIAL, 'start', 'startupRestore', 'startup restore path', (c) => c.hasPersistedState),
  t(INITIAL, 'start', 'mainShown', 'default start', (c) => !c.hasPersistedState),

  /* ---- startup (priority: emergency > alwaysShowMain > last > default) ---- */
  t('startupRestore', 'restore', 'mainShown', 'emergency recovery', (c) => c.emergency),
  t('startupRestore', 'restore', 'mainShown', 'alwaysShowMain', (c) => !c.emergency && c.alwaysShowMain),
  t('startupRestore', 'restore', 'mainHidden', 'last session was hidden to tray', (c) => !c.emergency && c.lastSessionState === 'mainHidden'),
  t('startupRestore', 'restore', 'mainShown', 'fallback to default'),

  /* ---- main window ---- */
  t('mainShown', 'closeMain', 'mainHidden', 'close intercepts, the tray keeps running', (c) => canHideMain(c)),
  t('mainShown', 'globalKey', 'miniShown', 'summon key opens the mini window'),
  t('mainHidden', 'openMain', 'mainShown', 'tray or menu opens the main window'),
  t('mainHidden', 'globalKey', 'miniShown', 'summon key opens the mini window from the tray'),

  /* ---- mini ---- */
  // The focus-race transition is declared first: guards evaluate in table order, and
  // the doc's own "全局键(已聚焦)" label describes that race.
  t('miniShown', 'globalKey', 'miniHiddenKept', 'summon key when focus landed first', (c) => c.miniHasFocus),
  t('miniShown', 'globalKey', 'miniFocused', 'summon key on a visible-but-unfocused mini', (c) => !c.miniHasFocus),
  t('miniShown', 'dismissMini', 'miniHiddenKept', 'Esc / minimise / click outside'),
  t('miniShown', 'closeMini', 'miniClosed', 'close X -> session to history'),
  t('miniShown', 'expandMini', 'mainShown', 'expand -> close mini, session moves to main'),
  t('miniFocused', 'globalKey', 'miniHiddenKept', 'summon key pressed again while focused'),
  t('miniFocused', 'dismissMini', 'miniHiddenKept', 'Esc'),
  t('miniFocused', 'closeMini', 'miniClosed', 'close X while focused'),
  t('miniFocused', 'expandMini', 'mainShown', 'expand -> main window'),
  t('miniHiddenKept', 'globalKey', 'miniShown', 'summon key restores'),
  t('miniHiddenKept', 'closeMini', 'miniClosed', 'close X -> session to history'),
  t('miniHiddenKept', 'expandMini', 'mainShown', 'expand -> main window'),
  t('miniClosed', 'sessionArchived', 'mainHidden', 'session archived, the app keeps running in the tray'),
  t('miniClosed', 'openMain', 'mainShown', 'tray or menu opens the main window'),

  /* ---- quit is reachable from every active state (§2.5.1 B) ---- */
  t('mainShown', 'quitRequest', 'quitConfirm', 'tray quit / settings quit'),
  t('mainHidden', 'quitRequest', 'quitConfirm', 'tray quit / settings quit'),
  t('miniShown', 'quitRequest', 'quitConfirm', 'tray quit / settings quit'),
  t('miniFocused', 'quitRequest', 'quitConfirm', 'tray quit / settings quit'),
  t('miniHiddenKept', 'quitRequest', 'quitConfirm', 'tray quit / settings quit'),
  t('miniClosed', 'quitRequest', 'quitConfirm', 'tray quit / settings quit'),
  t('quitConfirm', 'confirmQuit', TERMINAL, 'no running tasks or user confirmed', (c) => c.runningTasks === 0 || c.quitAcknowledged),
  t('quitConfirm', 'cancelQuit', 'mainShown', 'user cancels'),
];

export const windowMachine = createMachine<WindowCtx>({
  id: 'window',
  title: 'Window / mini (§2.5.1, capsule removed by RFC-004)',
  initial: INITIAL,
  terminal: TERMINAL,
  states: windowStates,
  transitions,
});

/** What is actually on screen for a given state. */
export interface Visibility {
  main: boolean;
  mini: 'hidden' | 'shown' | 'focused' | 'keptClosed';
}

export function deriveVisibility(state: WindowState): Visibility {
  switch (state) {
    case 'mainShown':
      return { main: true, mini: 'hidden' };
    case 'miniShown':
      return { main: false, mini: 'shown' };
    case 'miniFocused':
      return { main: false, mini: 'focused' };
    case 'miniHiddenKept':
      return { main: false, mini: 'keptClosed' };
    default:
      return { main: false, mini: 'hidden' };
  }
}

/**
 * §2.6 reachability invariant: after this state, does the user still have a way back?
 * The tray is the only entry now that the capsule is gone.
 */
export function hasReachableEntry(state: WindowState, ctx: WindowCtx): boolean {
  const visibility = deriveVisibility(state);
  return visibility.main || ctx.trayAvailable;
}

/** Persisted "last session" value for the next cold start (§2.5.1 B). */
export function toSessionState(state: WindowState): 'mainShown' | 'mainHidden' {
  return state === 'mainHidden' || state === 'miniClosed' || state === 'miniShown' || state === 'miniFocused' || state === 'miniHiddenKept'
    ? 'mainHidden'
    : 'mainShown';
}
