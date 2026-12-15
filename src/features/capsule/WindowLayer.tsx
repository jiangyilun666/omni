import { useEffect, useMemo, useRef, useState } from 'react';
import { useT, createI18nValue } from '../../core/i18n';
import { Alert, Button, IconButton, Tooltip } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useAppState, useStore } from '../../app/store-context';
import { requestWindowCommand } from '../../app/desktop-bridge';
import { MessageThread } from '../chat/MessageThread';
import { Composer } from '../chat/Composer';

/**
 * The window layer renders what a real desktop shell would own: the capsule, the
 * mini conversation window, and the pointer affordances between them. It reads
 * only `deriveVisibility`, so the presentation can never disagree with the window
 * state machine.
 */
export function WindowLayer() {
  const state = useAppState((snapshot) => snapshot);
  const miniVisible = state.window.state === 'miniShown' || state.window.state === 'miniFocused';
  // On the desktop the mini is its own BrowserWindow (`#mini` -> DedicatedWindow). The
  // main window used to render a second in-page copy on top of the app — that overlay
  // is what made "Open Omni Mini" look like it blanked the main window (issue 13).
  // Only the browser preview simulates the mini inside the page.
  const preview = typeof window !== 'undefined' && !window.omni;

  return (
    <>
      {preview && miniVisible ? <MiniWindow /> : null}
      {state.ui.inspectorOpen ? <StateInspector /> : null}
    </>
  );
}

export function MiniWindow() {
  const store = useStore();
  const t = useT();
  const state = useAppState((snapshot) => snapshot);
  const [value, setValue] = useState('');
  // The mini opens always-on-top (main.cjs sets `alwaysOnTop: true`); the pin button
  // reflects that real shell state. It used to flip a local class only (issue 6).
  const [pinned, setPinned] = useState(true);
  const desktop = typeof window !== 'undefined' && Boolean(window.omni);
  const sessionId = state.ui.selectedSessionId;

  // Esc dismisses the mini window, as the window machine describes. In the preview the
  // Shell's global Shortcuts handler already does this.
  useEffect(() => {
    if (!desktop) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') store.dismissMini();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [desktop, store]);

  const session = state.sessions.find((entry) => entry.id === sessionId);
  const planning = (state.runtime.pending ?? []).some((entry) => entry.sessionId === sessionId);
  const activeTask = [...state.tasks].reverse().find(
    (task) =>
      task.sessionId === sessionId &&
      ['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing'].includes(task.status),
  );
  const highRiskApproval = state.approvals.find(
    (approval) =>
      activeTask && approval.taskId === activeTask.id && approval.riskLevel === 'high' && (approval.status === 'pending' || approval.status === 'reviewing'),
  );

  const busy = planning;

  return (
    <>
      {desktop ? (
        // A frameless BrowserWindow can only be dragged from a CSS drag region. The
        // bar carries it; controls opt out so they stay clickable. (Kept beside the
        // component so the preview shell is untouched.)
        <style>{`.mini--native .mini__bar { -webkit-app-region: drag; } .mini--native .mini__bar button { -webkit-app-region: no-drag; }`}</style>
      ) : null}
    <div className={`mini${pinned ? ' mini--pinned' : ''}${desktop ? ' mini--native' : ''}`} role="dialog" aria-label={t('window.miniTitle')}>
      <div className="mini__bar">
        <span className="mini__title">
          <span className="brand__mark" style={{ width: 18, height: 18, borderRadius: 6 }}>
            <Icon name="i-command" size={10} />
          </span>
          <span className="truncate">{session?.title ?? t('window.miniTitle')}</span>
        </span>
        <Tooltip label={t('mini.new')} side="bottom">
          <IconButton
            icon="i-plus"
            label={t('mini.new')}
            size="sm"
            onClick={() => {
              store.newSession('mini');
              setValue('');
            }}
          />
        </Tooltip>
        <Tooltip label={pinned ? t('mini.unpin') : t('mini.pin')} side="bottom">
          <IconButton
            icon="i-pin"
            label={pinned ? t('mini.unpin') : t('mini.pin')}
            size="sm"
            tone={pinned ? 'active' : 'default'}
            onClick={() => {
              // Desktop: the shell owns always-on-top and answers with the new state.
              // Preview: there is no native window, so only the visual state flips.
              if (!desktop) {
                setPinned((current) => !current);
                return;
              }
              void window.omni?.window('toggle-mini-pin').then((next) => setPinned(Boolean(next)));
            }}
          />
        </Tooltip>
        <Tooltip label={t('mini.expand')} side="bottom">
          <IconButton
            icon="i-expand"
            label={t('mini.expand')}
            size="sm"
            onClick={() => {
              // Leaves the mini state and surfaces the main window; the shell's
              // sender-aware `show-main` also hides this mini window.
              store.expandMini();
              requestWindowCommand('show-main');
            }}
          />
        </Tooltip>
        <Tooltip label={t('mini.minimize')} side="bottom">
          <IconButton
            icon="i-minus"
            label={t('mini.minimize')}
            size="sm"
            onClick={() => {
              // Dismiss the mini itself (miniHiddenKept); never the main window.
              store.dismissMini();
              requestWindowCommand('minimize-mini');
            }}
          />
        </Tooltip>
        <Tooltip label={t('mini.close')} side="bottom">
          <IconButton
            icon="i-x"
            label={t('mini.close')}
            size="sm"
            onClick={() => {
              // Close THIS window only (archive the session, app keeps running). The
              // bridge maps miniClosed to hide-mini now; `close-mini` is the same
              // intent sent directly and is refused for nothing but the mini.
              store.closeMini();
              requestWindowCommand('close-mini');
            }}
          />
        </Tooltip>
      </div>

      <div className="mini__thread">
        {!sessionId ? (
          <p className="fs-xs text-3">{t('mini.empty')}</p>
        ) : (
          <MessageThread sessionId={sessionId} compact variant="mini" />
        )}
      </div>

      {highRiskApproval ? (
        <div className="mini__foot">
          <Alert tone="warn" title={t('mini.pending')}>
            {t('mini.riskNote')}
            <div className="mt-2">
              <Button
                size="sm"
                variant="secondary"
                icon="i-expand"
                onClick={() => {
                  store.openApprovalDetail(highRiskApproval.id);
                  store.expandMini();
                  store.navigate('approvals', { id: highRiskApproval.id });
                }}
              >
                {t('mini.reviewInMain')}
              </Button>
            </div>
          </Alert>
        </div>
      ) : (
        <>
          <div className="mini__foot">
            <Composer
              value={value}
              onChange={setValue}
              onSubmit={(payload) => {
                store.sendPrompt(payload.text, payload.agentId);
                setValue('');
              }}
              onStop={() => sessionId && store.stopGeneration(sessionId)}
              busy={busy}
              compact
              placeholder={t('mini.placeholder')}
            />
          </div>
          <div className="mini__note">{t('mini.riskNote')}</div>
        </>
      )}
    </div>
    </>
  );
}

/** Diagnostics panel: the live window state plus its guards (§2.5.1). */
function StateInspector() {
  const store = useStore();
  const state = useAppState((snapshot) => snapshot);
  const i18n = useMemo(
    () => createI18nValue(state.settings.locale, () => undefined),
    [state.settings.locale],
  );
  const ctx = state.window.ctx;
  return (
    <div
      className="panel-pop"
      style={{ bottom: 12, right: 12, top: 'auto', width: 340 }}
      role="region"
      aria-label={i18n.t('window.state')}
    >
      <div className="panel-pop__head">
        <span>{i18n.t('window.state')}</span>
        <IconButton icon="i-x" label={i18n.t('common.close')} size="sm" onClick={() => store.setUi({ inspectorOpen: false })} />
      </div>
      <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span className="statechip">{state.window.state}</span>
        <div className="fs-tag text-3" style={{ display: 'grid', gap: 3 }}>
          <span>trayAvailable: {String(ctx.trayAvailable)}</span>
          <span>runningTasks: {ctx.runningTasks}</span>
          <span>eStop: {String(state.eStop)}</span>
        </div>
      </div>
    </div>
  );
}
