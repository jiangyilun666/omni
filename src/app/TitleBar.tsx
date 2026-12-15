import { useMemo, useState } from 'react';
import { Alert, Avatar, Button, Dropdown, IconButton, Kbd, Modal, Tooltip } from '../design/ui';
import { Icon } from '../design/Icon';
import { ShellMark } from './ShellMark';
import { useT } from '../core/i18n';
import { useAppState, useStore } from './store-context';
import { requestWindowCommand } from './desktop-bridge';

export function TitleBar() {
  const store = useStore();
  const t = useT();
  const state = useAppState((snapshot) => snapshot);
  const [estopPrompt, setEstopPrompt] = useState(false);

  const pendingApprovals = state.approvals.filter(
    (approval) => approval.status === 'pending' || approval.status === 'reviewing',
  ).length;
  const unread = state.notifications.filter((notification) => !notification.read).length;

  const connected = useMemo(
    () => state.credentials.filter((credential) => credential.status === 'active' || credential.status === 'expiring'),
    [state.credentials],
  );
  const egressOn = connected.filter((credential) => state.settings.egress[credential.service]).length;

  const runningTasks = state.tasks.filter((task) =>
    ['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing', 'paused'].includes(task.status),
  ).length;


  return (
    <>
      <header className="titlebar">
        <div className="titlebar__left">
          <div className="brand">
            <span className="brand__mark" aria-hidden>
              <ShellMark size={17} />
            </span>
            <span className="brand__name">{t('app.name')}</span>
            <span className="brand__workspace">Acme · Personal</span>
          </div>
        </div>

        <div className="titlebar__center">
          <button
            type="button"
            className="searchbtn"
            onClick={() => store.setUi({ commandOpen: true })}
          >
            <Icon name="i-search" size={14} />
            <span className="searchbtn__label">{t('nav.search')}</span>
            <Kbd aria-hidden="true">⌘K</Kbd>
          </button>
        </div>

        <div className="titlebar__right">
          <Tooltip label={t('egress.summary')} side="bottom">
            <button
              type="button"
              className={`egress-pill${egressOn > 0 ? ' egress-pill--on' : ''}`}
              onClick={() => store.navigate('settings')}
            >
              <Icon name="i-globe" size={12} />
              <span className="egress-pill__dot" aria-hidden />
              {t('egress.connections', { n: connected.length })}
            </button>
          </Tooltip>

          <div className="titlebar__sep" />

          {state.eStop ? (
            <Button size="sm" variant="secondary" icon="i-refresh" onClick={() => store.releaseEStop()}>
              {t('nav.resumeAll')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="danger-ghost"
              icon="i-stop"
              className="estop-btn"
              onClick={() => setEstopPrompt(true)}
            >
              {t('nav.estop')}
            </Button>
          )}

          <Tooltip label={t('nav.notifications')} side="bottom">
            <button
              type="button"
              className="iconbtn notif-btn"
              aria-label={`${t('nav.notifications')}${unread > 0 ? `, ${t('notif.unread', { n: unread })}` : ''}`}
              onClick={() => store.setUi({ notificationsOpen: !state.ui.notificationsOpen })}
            >
              <Icon name="i-bell" size={17} />
              {unread > 0 ? <span className="notif-btn__dot" aria-hidden /> : null}
            </button>
          </Tooltip>

          <Dropdown
            label={t('nav.tray')}
            icon="i-grid"
            items={[
              {
                id: 'mini',
                label: t('tray.openMini'),
                icon: 'i-chat',
                // Desktop: summon the native mini window through the shell. Calling the
                // in-page machine transition here flipped the MAIN window's state to
                // `miniShown`, which blanked it (issue 13). Preview: simulate in-page.
                onSelect: () => {
                  if (!requestWindowCommand('show-mini')) store.globalKey();
                },
              },
              { id: 'main', label: t('tray.openMain'), icon: 'i-expand', onSelect: () => store.openMain() },
              'separator',
              { id: 'estop', label: t('tray.estop'), icon: 'i-stop', danger: true, onSelect: () => setEstopPrompt(true) },
              { id: 'settings', label: t('tray.settings'), icon: 'i-settings', onSelect: () => store.navigate('settings') },
              'separator',
              { id: 'quit', label: t('tray.quit'), icon: 'i-power', danger: true, onSelect: () => store.requestQuit() },
            ]}
          />

          <Dropdown
            align="end"
            trigger={<IconButton icon="i-user" label={t('nav.profile')} />}
            items={[
              { id: 'settings', label: t('nav.settings'), icon: 'i-settings', onSelect: () => store.navigate('settings') },
              { id: 'history', label: t('nav.history'), icon: 'i-history', onSelect: () => store.navigate('history') },
              'separator',
              { id: 'hide', label: t('window.minimize'), icon: 'i-minus', onSelect: () => store.minimizeMain() },
              { id: 'quit', label: t('tray.quit'), icon: 'i-power', danger: true, onSelect: () => store.requestQuit() },
            ]}
          />

          <div className="titlebar__sep" />

          <div className="wctl" role="group" aria-label={t('window.state')}>
            <Tooltip label={t('window.minimize')} side="bottom">
              <button
                type="button"
                className="wctl__btn"
                data-wctl="minimize"
                onClick={() => store.minimizeMain()}
                aria-label={t('window.minimize')}
              >
                <Icon name="i-minus" size={15} />
              </button>
            </Tooltip>
            <Tooltip label={t('common.maximize')} side="bottom">
              <button
                type="button"
                className="wctl__btn"
                onClick={() => {
                  // Desktop: let the shell toggle the native window state so the
                  // taskbar/menu-bar stays consistent. Preview: browser fullscreen.
                  if (!requestWindowCommand('toggle-maximize')) {
                    void document.documentElement.requestFullscreen?.().catch(() => undefined);
                  }
                }}
                aria-label={t('common.maximize')}
              >
                <Icon name="i-maximize" size={13} />
              </button>
            </Tooltip>
            <Tooltip label={t('window.close')} side="bottom">
              <button
                type="button"
                className="wctl__btn wctl__btn--close"
                onClick={() => store.closeMain()}
                aria-label={t('window.close')}
              >
                <Icon name="i-x" size={15} />
              </button>
            </Tooltip>
          </div>
        </div>
      </header>

      <Modal
        open={estopPrompt}
        onClose={() => setEstopPrompt(false)}
        title={t('estop.title')}
        description={t('estop.body')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEstopPrompt(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              icon="i-stop"
              onClick={() => {
                store.engageEStop();
                setEstopPrompt(false);
              }}
            >
              {t('estop.confirm')}
            </Button>
          </>
        }
      >
        <Alert tone="warn" icon="i-shield">
          {runningTasks > 0 ? t('estop.runningCount', { n: runningTasks }) : t('estop.noneRunning')}
        </Alert>
      </Modal>

      {state.ui.quitPromptOpen ? <QuitPrompt /> : null}
    </>
  );
}

function QuitPrompt() {
  const store = useStore();
  const t = useT();
  const running = useAppState((snapshot) =>
    snapshot.tasks.filter((task) =>
      ['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing', 'paused'].includes(task.status),
    ),
  );
  return (
    <Modal
      open
      onClose={() => store.cancelQuit()}
      title={t('window.quitTitle')}
      description={running.length > 0 ? t('window.quitBody', { count: running.length }) : t('window.quitBodyNone')}
      size="sm"
      footer={
        <>
          <Button
            variant="secondary"
            icon="i-expand"
            onClick={() => {
              // "Open Omni" always produces the main window: leave the quit state and,
              // on the desktop, ask the shell for show-main (a hidden window cannot
              // show the dialog, issue 13).
              store.cancelQuit();
              requestWindowCommand('show-main');
            }}
          >
            {t('tray.openMain')}
          </Button>
          <Button variant="ghost" onClick={() => store.cancelQuit()}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" icon="i-power" onClick={() => store.confirmQuit()}>
            {t('window.quitAnyway')}
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 6 }}>
        {running.slice(0, 4).map((task) => (
          <div key={task.id} className="row" style={{ gap: 8, fontSize: 'var(--fs-xs)' }}>
            <Avatar name={store.agent(task.agentId)?.name ?? '?'} size={20} />
            <span className="truncate grow">{task.title}</span>
            <span className="status">
              <span className="dot dot--working" aria-hidden />
              {t(`status.${task.status}`)}
            </span>
          </div>
        ))}
      </div>
    </Modal>
  );
}
