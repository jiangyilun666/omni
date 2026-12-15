import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import './shell.css';
import { StoreProvider, useAppState, useStore } from './store-context';
import { I18nProvider, createI18nValue, useT } from '../core/i18n';
import { ToastProvider, Alert, Button } from '../design/ui';
import { Icon } from '../design/Icon';
import { TitleBar } from './TitleBar';
import { Sidebar } from './Sidebar';
import { CommandPalette } from './CommandPalette';
import { NotificationPanel } from './NotificationPanel';
import { MiniWindow, WindowLayer } from '../features/capsule/WindowLayer';
import { AppErrorBoundary } from './AppErrorBoundary';
import { buildOsNotification, shouldSendOsNotification } from '../core/notify/os';
import { readWindowRole, isDedicatedWindow } from './window-role';
import { ChatPage } from '../features/chat/ChatPage';
import { HistoryPage } from '../features/history/HistoryPage';
import { SearchPage } from '../features/search/SearchPage';
import { HelpPage } from '../features/help/HelpPage';
import { BackupsPage } from '../features/help/BackupsPage';
import { Onboarding } from '../features/onboarding/Onboarding';
import { ErrorBoundary } from './ErrorBoundary';
import { prefetchRoutes, routeModules } from './route-modules';
import { Skeleton } from '../design/ui';

/**
 * Route-level code splitting. The chat surface is the first screen and stays eager;
 * everything else loads as its own chunk, so the window paints without waiting for
 * eighteen surfaces' worth of code.
 */
const ApprovalsPage = lazy(routeModules.approvals);
const TasksPage = lazy(routeModules.tasks);
const TaskDetailPage = lazy(routeModules.task);
const ObservabilityPage = lazy(routeModules.observability);
const AgentsPage = lazy(routeModules.agents);
const WorkbenchPage = lazy(routeModules.workbench);
const CredentialsPage = lazy(routeModules.credentials);
const SettingsPage = lazy(routeModules.settings);
const SkillsPage = lazy(routeModules.skills);
const FlowsPage = lazy(routeModules.flows);
const MemoryPage = lazy(routeModules.memory);
import { deriveVisibility } from '../core/machines/window';
import { requestWindowCommand, useDesktopBridge } from './desktop-bridge';
import type { OmniStore } from '../core/store/store';

/* ------------------------------------------------------------------ theme */

function shade(hex: string, amount: number): string {
  const value = hex.replace('#', '');
  if (value.length !== 6) return hex;
  const channels = [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16));
  const out = channels.map((channel) => {
    const target = amount < 0 ? 0 : 255;
    const next = channel + (target - channel) * Math.abs(amount);
    return Math.max(0, Math.min(255, Math.round(next))).toString(16).padStart(2, '0');
  });
  return `#${out.join('')}`;
}

function luminance(hex: string): number {
  const value = hex.replace('#', '');
  if (value.length !== 6) return 0;
  const [r, g, b] = [0, 2, 4].map((index) => {
    const c = parseInt(value.slice(index, index + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ThemeSync() {
  const settings = useAppState((state) => state.settings);

  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const resolved =
        settings.theme === 'system'
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light'
          : settings.theme;
      root.dataset.theme = resolved;
    };
    apply();
    if (settings.theme !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [settings.theme]);

  useEffect(() => {
    const root = document.documentElement;
    const accent = settings.accent || '#2563EB';
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-hover', shade(accent, -0.16));
    root.style.setProperty('--accent-active', shade(accent, -0.26));
    root.style.setProperty('--accent-fg', luminance(accent) > 0.45 ? '#171717' : '#FFFFFF');
  }, [settings.accent]);

  useEffect(() => {
    document.documentElement.style.setProperty('--font-scale', String(settings.fontScale));
  }, [settings.fontScale]);

  useEffect(() => {
    document.documentElement.lang = settings.locale === 'zh' ? 'zh-CN' : 'en';
  }, [settings.locale]);

  return null;
}

/* ----------------------------------------------------------------- ticker */

/**
 * Warm the remaining route chunks once the window is interactive. Keeps the first
 * payload small while making every later navigation instant (§12).
 */
function Prefetch() {
  useEffect(() => {
    prefetchRoutes();
  }, []);
  return null;
}

function Ticker() {
  const store = useStore();
  useEffect(() => {
    const handle = window.setInterval(() => store.tick(), 1000);
    return () => window.clearInterval(handle);
  }, [store]);
  return null;
}

/* -------------------------------------------------------------- shortcuts */

function Shortcuts() {
  const store = useStore();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        store.setUi({ commandOpen: !store.state.ui.commandOpen });
        return;
      }
      if (mod && event.key === ',') {
        event.preventDefault();
        store.navigate('settings');
        return;
      }
      if (mod && event.key.toLowerCase() === 'n') {
        // The sidebar has advertised ⌘N next to "New chat" since the first build; the
        // keyboard handler never wired it, so the label was a lie. Now it does what it says.
        event.preventDefault();
        store.newSession();
        store.navigate('chat');
        return;
      }
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        // Desktop: the global key is registered in the main process; pressing it inside
        // the main window must summon the native mini window, not flip the main
        // window's own machine into `miniShown` (that blanked the main window, issue 13).
        if (!requestWindowCommand('show-mini')) store.globalKey();
        return;
      }
      if (event.key === 'Escape') {
        if (store.state.ui.commandOpen) store.setUi({ commandOpen: false });
        else if (store.state.ui.notificationsOpen) store.setUi({ notificationsOpen: false });
        else if (store.state.window.state === 'miniFocused' || store.state.window.state === 'miniShown') store.dismissMini();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);
  return null;
}

/* ------------------------------------------------------------------ routes */

function Routes() {
  const store = useStore();
  const ui = useAppState((state) => state.ui);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [ui.route, ui.params]);

  const page = useMemo(() => {
    switch (ui.route) {
      case 'chat':
        return <ChatPage />;
      case 'history':
        return <HistoryPage />;
      case 'search':
        return <SearchPage />;
      case 'tasks':
        return <TasksPage />;
      case 'task':
        return <TaskDetailPage />;
      case 'approvals':
        return <ApprovalsPage />;
      case 'agents':
        return <AgentsPage />;
      case 'workbench':
        return <WorkbenchPage />;
      case 'flows':
        return <FlowsPage />;
      case 'observability':
        return <ObservabilityPage />;
      case 'memory':
        return <MemoryPage />;
      case 'skills':
        return <SkillsPage />;
      case 'credentials':
        return <CredentialsPage />;
      case 'settings':
        return <SettingsPage />;
      case 'help':
        return <HelpPage />;
      case 'backups':
        return <BackupsPage />;
      case 'developer':
      case 'org':
        return <PostV1 route={ui.route} />;
      default:
        return <ChatPage />;
    }
  }, [ui.route, ui.params]);

  const locale = useAppState((state) => state.settings.locale);
  return (
    <div className="app__main" ref={scroller} role="main">
      <ErrorBoundary locale={locale} onReset={() => store.resetWorkspace()}>
        {/* Keyed on the route: a new page enters from the right instead of hard-cutting. */}
        <div className="page-enter" key={`${ui.route}:${JSON.stringify(ui.params ?? {})}`}>
          <Suspense fallback={<RouteSkeleton />}>{page}</Suspense>
        </div>
      </ErrorBoundary>
    </div>
  );
}

function RouteSkeleton() {
  return (
    <div className="page" aria-busy="true">
      <Skeleton width={220} height={22} style={{ marginBottom: 10 }} />
      <Skeleton width={420} height={12} style={{ marginBottom: 28 }} />
      <Skeleton width="100%" height={120} style={{ marginBottom: 12 }} />
      <Skeleton width="100%" height={120} />
    </div>
  );
}

function PostV1({ route }: { route: string }) {
  const store = useStore();
  const [t] = useState(() => createI18nValue(store.state.settings.locale, () => undefined).t);
  return (
    <div className="page page--narrow">
      <Alert tone="info" title={route === 'org' ? t('nav.organization') : t('nav.developer')}>
        {t('nav.postV1')} — this surface is deliberately out of scope for V1 (see §13.2 of the design
        document). The navigation entry exists so the roadmap is honest rather than hidden.
      </Alert>
    </div>
  );
}

/* ------------------------------------------------------------- app shell */

/**
 * A capsule or mini `BrowserWindow` renders exactly one form and owns its viewport.
 * Without this the shared localStorage profile decided which form a window showed,
 * and the mini window painted the capsule backdrop (found on the real binary).
 */
function DedicatedWindow({ role }: { role: 'mini' }) {
  const store = useStore();
  const state = useAppState((snapshot) => snapshot);
  // Follows its own window state (so expand/minimize still command the shell) but never
  // writes the shell's shared bookkeeping.
  useDesktopBridge({ reportWindowState: false });
  useEffect(() => {
    document.body.style.background = 'var(--surface)';
    document.documentElement.dataset.windowRole = role;
  }, [role]);
  const locale = state.settings.locale;
  return (
    <I18nProvider locale={locale} setLocale={(next) => store.setLocale(next)}>
      <ThemeSync />
      <Ticker />
      <ErrorBoundary locale={locale}>
        <div className={`windowed windowed--${role}`}>
          <MiniWindow />
        </div>
      </ErrorBoundary>
    </I18nProvider>
  );
}

function Shell({ role = 'preview' }: { role?: 'main' | 'preview' }) {
  const store = useStore();
  const state = useAppState((snapshot) => snapshot);
  useDesktopBridge();
  // Issue 13: in the dedicated main window the in-page machine no longer decides
  // whether the app is painted. It used to go `miniShown` when the mini opened, which
  // replaced the whole app with the "Omni is running" backdrop and made every title-bar
  // control (including Quit's prompt) unreachable. The mini is its own BrowserWindow;
  // the main window always shows the app. The preview shell keeps the simulation.
  const showApp = role === 'main' ? true : deriveVisibility(state.window.state).main;
  const i18n = useMemo(
    () => createI18nValue(state.settings.locale, (locale) => store.setLocale(locale)),
    [state.settings.locale, store],
  );
  const visibility = deriveVisibility(state.window.state);
  const bootNote = state.runtime.bootNote;
  const [bootDismissed, setBootDismissed] = useState(false);
  const seenNotificationIds = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (bootNote === 'none') return;
    const handle = window.setTimeout(() => setBootDismissed(true), 9000);
    return () => window.clearTimeout(handle);
  }, [bootNote]);

  // Native OS notifications for newly raised in-app notifications. The first render only
  // records what already exists (restored history must not replay banners); quiet hours,
  // DND and the notification switch are honoured, and the browser preview (no bridge)
  // simply keeps its in-app toasts.
  useEffect(() => {
    const list = state.notifications;
    const previous = seenNotificationIds.current;
    seenNotificationIds.current = new Set(list.map((entry) => entry.id));
    if (previous === null) return;
    const fresh = list.filter((entry) => !previous.has(entry.id));
    if (fresh.length === 0) return;
    const bridge = typeof window !== 'undefined' ? window.omni?.notify : undefined;
    if (!bridge) return;
    if (!shouldSendOsNotification(state.settings.notifications)) return;
    for (const entry of fresh.slice(-3)) {
      const payload = buildOsNotification(entry, i18n.t);
      if (payload) void bridge(payload).catch(() => undefined);
    }
  }, [state.notifications, state.settings.notifications, i18n]);

  if (state.runtime.quit) {
    return (
      <I18nProvider locale={state.settings.locale} setLocale={(locale) => store.setLocale(locale)}>
        <div className="quitscreen">
          <div className="quitscreen__inner">
            <span className="brand__mark" style={{ width: 36, height: 36, borderRadius: 10 }}>
              <Icon name="i-command" size={20} />
            </span>
            <div className="sechead__title">{i18n.t('app.name')}</div>
            <p className="backdrop__desc">
              {i18n.t('app.tagline')}. This preview shell cannot relaunch a native process, so the
              window is stopped here — a real build simply exits.
            </p>
            <Button variant="primary" icon="i-rotate" onClick={() => window.location.reload()}>
              {i18n.t('common.tryAgain')}
            </Button>
          </div>
        </div>
      </I18nProvider>
    );
  }

  const bootMessageKey =
    bootNote === 'emergency'
      ? 'window.emergencyRecovered'
      : bootNote === 'recovered'
        ? 'window.recoveredFromCorruption'
        : bootNote === 'repaired'
          ? 'window.repairedFromPartial'
          : 'window.restoreLast';
  const bootBanner = !bootDismissed && bootNote !== 'none' ? (
    <div className="banner" style={{ background: 'var(--accent-weaker)', color: 'var(--text-2)', borderColor: 'var(--border)' }} role="status">
      <Icon name="i-history" size={14} />
      <span>{i18n.t(bootMessageKey)}</span>
      <div className="banner__actions">
        <Button variant="text" size="sm" onClick={() => setBootDismissed(true)}>
          {i18n.t('common.dismiss')}
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <I18nProvider locale={state.settings.locale} setLocale={(locale) => store.setLocale(locale)}>
      <ThemeSync />
      <Ticker />
      <Shortcuts />
      <Prefetch />
      <AppErrorBoundary
        t={i18n.t}
        resetKey={`${state.ui.route}:${JSON.stringify(state.ui.params ?? {})}`}
        onReset={() =>
          store.setUi({
            route: 'chat',
            params: {},
            chatPanel: null,
            commandOpen: false,
            notificationsOpen: false,
            trayOpen: false,
            quitPromptOpen: false,
            inspectorOpen: false,
            onboardingOpen: false,
          })
        }
      >
        {showApp ? (
          <div className={`app${state.ui.sidebarCollapsed ? ' app--collapsed' : ''}`}>
            <TitleBar />
            {state.eStop ? <EStopBanner /> : null}
            {bootBanner}
            {state.runtime.storageWarning ? (
              <div
                className="banner"
                role="alert"
                style={{ background: 'color-mix(in srgb, var(--danger-ink) 12%, transparent)', color: 'var(--text)', borderColor: 'var(--border)' }}
              >
                <Icon name="i-alert" size={14} />
                <span>{i18n.t('window.storageWarning')}</span>
              </div>
            ) : null}
            <div className="app__body">
              {state.eStop ? (
                <>
                  <div className="estop-veil" aria-hidden="true" />
                  <div className="estop-line" aria-hidden="true" />
                </>
              ) : null}
              <Sidebar />
              <Routes />
            </div>
          </div>
        ) : (
          <Backdrop />
        )}
        <WindowLayer />
        <NotificationPanel />
        <CommandPalette />
        {/* Gated on the session flag, not on `settings.onboarded` — that is written as soon
            as the flow mounts, and gating on it would unmount the flow immediately. */}
        {state.ui.onboardingOpen ? <Onboarding /> : null}
      </AppErrorBoundary>
    </I18nProvider>
  );
}

function EStopBanner() {
  const store = useStore();
  const state = useAppState((snapshot) => snapshot);
  const t = useMemo(() => createI18nValue(state.settings.locale, () => undefined).t, [state.settings.locale]);
  const frozen = state.approvals.filter((approval) => approval.status === 'frozen').length;
  return (
    <div className="banner" role="alert">
      <Icon name="i-alert" size={14} />
      <span>{t('estop.active')}</span>
      {frozen > 0 ? <span className="muted">· {t('estop.frozenApprovals', { n: frozen })}</span> : null}
      <div className="banner__actions">
        <Button size="sm" variant="ghost" onClick={() => store.navigate('settings')}>
          {t('tray.settings')}
        </Button>
        <Button size="sm" variant="secondary" icon="i-refresh" onClick={() => store.releaseEStop()}>
          {t('estop.release')}
        </Button>
      </div>
    </div>
  );
}

function Backdrop() {
  const store = useStore();
  const state = useAppState((snapshot) => snapshot);
  const t = useT();
  const hidden = state.window.state === 'mainHidden';
  const approvals = state.approvals.filter((approval) => approval.status === 'pending' || approval.status === 'reviewing').length;
  const working = state.agents.filter((agent) => agent.status === 'working').length;
  const tasks = state.tasks.filter((task) =>
    ['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing', 'paused'].includes(task.status),
  ).length;

  return (
    <div className="backdrop">
      <div className="backdrop__card">
        <span className="brand__mark" style={{ width: 40, height: 40, borderRadius: 12 }}>
          <Icon name="i-command" size={22} />
        </span>
        <div className="backdrop__title">{t('window.runningTitle')}</div>
        <p className="backdrop__desc">
          {hidden ? t('window.closeKeepsRunning') : t('window.openHint')}
        </p>
        <div className="backdrop__status">
          <span className="row" style={{ gap: 6 }}>
            <span className="pill-badge">{approvals}</span>
            {t('window.status.approvals', { n: approvals })}
          </span>
          <span className="dot dot--working" aria-hidden />
          <span>{t('window.status.working', { n: working })}</span>
          <span className="dot" aria-hidden />
          <span>{t('window.status.tasks', { n: tasks })}</span>
        </div>
        <div className="backdrop__row">
          <Button
            variant="primary"
            icon="i-expand"
            onClick={() => {
              // "Open Omni" must actually surface the main window: it used to call a
              // machine transition that is a no-op from `quitConfirm`/mini states, so
              // the button looked dead (issue 13). Cancel the quit, then ask the shell.
              store.cancelQuit();
              if (!requestWindowCommand('show-main')) store.openMain();
            }}
          >
            {t('tray.openMain')}
          </Button>
          {hidden ? (
            <Button variant="secondary" icon="i-bell" onClick={() => store.setUi({ trayOpen: true })}>
              {t('nav.tray')}
            </Button>
          ) : null}
        </div>
        <p className="backdrop__hint">{t('window.trayHint')}</p>
      </div>
    </div>
  );
}

export function App({ store }: { store: OmniStore }) {
  const role = readWindowRole();
  return (
    <StoreProvider store={store}>
      <ToastProvider>
        {isDedicatedWindow(role) ? <DedicatedWindow role={role as 'mini'} /> : <Shell role={role === 'main' ? 'main' : 'preview'} />}
      </ToastProvider>
    </StoreProvider>
  );
}
