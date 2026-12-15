import { useT } from '../core/i18n';
import { Icon, type IconId } from '../design/Icon';
import { Button, EmptyState, IconButton } from '../design/ui';
import { useAppState, useStore } from './store-context';

const TYPE_ICON: Record<string, IconId> = {
  approval: 'i-shield',
  redline: 'i-alert',
  taskDone: 'i-check',
  taskFailed: 'i-alert',
  tokenExpiring: 'i-key',
  update: 'i-download',
  flowPaused: 'i-zap',
  memoryPoison: 'i-db',
  info: 'i-bell',
};

const TYPE_TONE: Record<string, string> = {
  redline: 'ppitem--danger',
  taskFailed: 'ppitem--danger',
  tokenExpiring: 'ppitem--warn',
  flowPaused: 'ppitem--warn',
  memoryPoison: 'ppitem--warn',
};

export function NotificationPanel() {
  const store = useStore();
  const t = useT();
  const state = useAppState((snapshot) => snapshot);
  const open = state.ui.notificationsOpen;
  if (!open) return null;

  const unread = state.notifications.filter((notification) => !notification.read).length;

  const routeFor = (notification: (typeof state.notifications)[number]) => {
    const ref = notification.sourceRef;
    if (ref?.kind === 'approval' && ref.id) store.navigate('approvals', { id: ref.id });
    else if (ref?.kind === 'task' && ref.id) store.navigate('task', { id: ref.id });
    else if (ref?.kind === 'flow' && ref.id) store.navigate('flows', { id: ref.id });
    else if (ref?.kind === 'credential') store.navigate('credentials');
    else if (ref?.kind === 'memory' && ref.id) store.navigate('memory', { id: ref.id });
    else store.navigate('chat');
  };

  return (
    <>
      <div
        style={{ position: 'fixed', inset: 0, zIndex: 1290 }}
        onClick={() => store.setUi({ notificationsOpen: false })}
        role="presentation"
      />
      <div className="panel-pop" style={{ top: 50, right: 12 }} role="dialog" aria-label={t('notif.title')}>
        <div className="panel-pop__head">
          <span>
            {t('notif.title')}
            {unread > 0 ? <span className="muted fw-500"> · {t('notif.unread', { n: unread })}</span> : null}
          </span>
          <div className="row" style={{ gap: 2 }}>
            {unread > 0 ? (
              <Button variant="text" size="sm" onClick={() => store.markAllNotificationsRead()}>
                {t('notif.markAllRead')}
              </Button>
            ) : null}
            <IconButton icon="i-x" label={t('common.close')} size="sm" onClick={() => store.setUi({ notificationsOpen: false })} />
          </div>
        </div>
        <div className="panel-pop__list">
          {state.notifications.length === 0 ? (
            <EmptyState icon="i-bell" title={t('notif.empty')} description={t('notif.emptyDesc')} />
          ) : (
            state.notifications.map((notification) => (
              <button
                key={notification.id}
                type="button"
                className={`ppitem${notification.read ? '' : ' ppitem--unread'} ${TYPE_TONE[notification.type] ?? ''}`}
                onClick={() => {
                  store.markNotificationRead(notification.id);
                  routeFor(notification);
                }}
              >
                <span className="ppitem__icon">
                  <Icon name={TYPE_ICON[notification.type] ?? 'i-bell'} size={14} />
                </span>
                <span className="ppitem__body">
                  <span className="ppitem__title">
                    {t(notification.titleKey)}
                    {notification.params ? ` · ${Object.values(notification.params).join(' · ')}` : ''}
                  </span>
                  {notification.bodyKey ? <span className="ppitem__meta">{t(notification.bodyKey, notification.params)}</span> : null}
                  <span className="ppitem__meta">{new Date(notification.createdAt).toLocaleString()}</span>
                </span>
                {!notification.read ? <span className="nav__dot" style={{ marginTop: 6 }} aria-hidden /> : null}
              </button>
            ))
          )}
        </div>
      </div>
    </>
  );
}
