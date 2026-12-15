/**
 * The in-conversation drawer.
 *
 * A question like "怎么切换主题" should not send the user looking for Settings: the answer
 * carries an action and, in the main window, the relevant surface slides in next to the
 * conversation. The drawer reuses the real pages (embedded settings section, task detail,
 * approvals, credentials, task list) — it does not re-implement any of their logic, and
 * every dangerous action inside still goes through the same policy kernel and cards.
 *
 * The mini window is too narrow for this, so it never opens a drawer; its actions hand
 * off to the main window instead (see ChatCards.tsx).
 */
import { Suspense, lazy, useEffect, useRef } from 'react';
import { useAppState, useStore } from '../../app/store-context';
import { useT } from '../../core/i18n';
import { IconButton, Skeleton } from '../../design/ui';
import { Icon } from '../../design/Icon';
import type { SettingsSectionId } from '../settings/SettingsPage';
import './drawer.css';

const SettingsPage = lazy(() => import('../settings/SettingsPage'));
const TaskDetailPage = lazy(() => import('../tasks/TaskDetailPage'));
const TasksPage = lazy(() => import('../tasks/TasksPage'));
const ApprovalsPage = lazy(() => import('../approvals/ApprovalsPage'));
const CredentialsPage = lazy(() => import('../credentials/CredentialsPage'));

export function ChatDrawer() {
  const store = useStore();
  const t = useT();
  const panel = useAppState((state) => state.ui.chatPanel);
  const tasks = useAppState((state) => state.tasks);
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  const close = () => {
    store.setUi({ chatPanel: null, params: {} });
  };

  useEffect(() => {
    if (!panel) return;
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = panelRef.current;
    const focusables = (): HTMLElement[] =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null);
    // Focus the close button first: it is always present and announces "leave the panel".
    requestAnimationFrame(() => node?.querySelector<HTMLElement>('.chat-drawer__close')?.focus());
    const onKey = (event: KeyboardEvent) => {
      // A modal opened from a page inside the drawer (connect wizard, reject dialog,
      // skill detail…) owns the keyboard: if focus is outside the drawer, leave Esc/Tab
      // to it instead of closing the drawer under the dialog.
      const focusInside = Boolean(node && document.activeElement && node.contains(document.activeElement));
      if (!focusInside) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const list = focusables();
      if (list.length === 0) {
        event.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || !node?.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !node?.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = previousOverflow;
      // Focus returns to whatever the user was on before opening the drawer.
      restoreRef.current?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);

  if (!panel) return null;

  const [kind, ...rest] = panel.split(':');
  const arg = rest.join(':');
  let title = '';
  let content: React.ReactNode = null;
  if (kind === 'settings') {
    const section = (arg || 'appearance') as SettingsSectionId;
    title = t(`settings.nav.${section}`, {});
    content = (
      <Suspense fallback={<Skeleton width="100%" height={120} />}>
        <SettingsPage embedded section={section} />
      </Suspense>
    );
  } else if (kind === 'task') {
    const task = tasks.find((entry) => entry.id === arg);
    title = task?.title ?? t('nav.tasks');
    content = (
      <Suspense fallback={<Skeleton width="100%" height={160} />}>
        <TaskDetailPage />
      </Suspense>
    );
  } else if (kind === 'tasks') {
    title = t('nav.tasks');
    content = (
      <Suspense fallback={<Skeleton width="100%" height={120} />}>
        <TasksPage />
      </Suspense>
    );
  } else if (kind === 'approvals') {
    title = t('nav.approvals');
    content = (
      <Suspense fallback={<Skeleton width="100%" height={120} />}>
        <ApprovalsPage />
      </Suspense>
    );
  } else if (kind === 'credentials') {
    title = t('nav.credentials');
    content = (
      <Suspense fallback={<Skeleton width="100%" height={120} />}>
        <CredentialsPage />
      </Suspense>
    );
  }

  return (
    <div className="chat-drawer-layer">
      <div className="chat-drawer__scrim" onClick={close} aria-hidden="true" />
      <aside className="chat-drawer" role="dialog" aria-modal="true" aria-labelledby="chat-drawer-title" ref={panelRef}>
        <header className="chat-drawer__head">
          <span className="chat-drawer__headicon" aria-hidden="true">
            <Icon name="i-arrow-right" size={14} />
          </span>
          <h2 id="chat-drawer-title" className="chat-drawer__title">
            {title}
          </h2>
          <IconButton icon="i-x" label={t('common.close')} size="sm" className="chat-drawer__close" onClick={close} />
        </header>
        <div className="chat-drawer__body">{content}</div>
      </aside>
    </div>
  );
}
