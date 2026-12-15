/**
 * In-conversation actions and cards.
 *
 * `ActionChips` renders the buttons attached to an assistant reply; `ApprovalCards` and
 * `TaskCards` render live records from the store. The rules encoded here:
 *
 *  - a `command` is a safe UI operation and runs immediately (unless it names a task);
 *  - an `approval` decision is only ever a click on its card button — never a command,
 *    never something a sentence like "好的" can trigger;
 *  - `panel` opens the in-conversation drawer in the main window; in the mini window
 *    (which is too narrow for a drawer) it hands off to the main window instead.
 */
import type { ChatAction, Message } from '../../core/types';
import { seedLabel } from '../../core/i18n/seed';
import { Badge, Button } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useAppState, useStore } from '../../app/store-context';
import { useT } from '../../core/i18n';
import { requestWindowCommand } from '../../app/desktop-bridge';
import { isAllowedChatAction } from '../../core/chat/actions';
import { approvalCardMode } from '../../core/chat/approvals';
import type { OmniStore } from '../../core/store/store';
import type { useT as _useT } from '../../core/i18n';

type Translate = ReturnType<typeof _useT>;
export type ChatVariant = 'main' | 'mini';

function openExternal(url: string): void {
  if (typeof window === 'undefined') return;
  const bridge = window.omni;
  if (bridge) {
    void bridge.openExternal(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Which full page a mini-window action should open in the main window. */
function routeForAction(action: ChatAction): string {
  if (action.kind === 'route') return action.id;
  if (action.kind === 'panel') {
    if (action.id.startsWith('settings:')) return 'settings';
    if (action.id.startsWith('task:')) return 'tasks';
    return action.id;
  }
  if (action.kind === 'command') {
    if (action.id === 'new-chat') return 'chat';
    if (action.id.startsWith('task:stop:') || action.id.startsWith('task:retry:')) return 'tasks';
    return 'settings';
  }
  return 'chat';
}

function openMain(route: string, store: OmniStore): void {
  const bridge = typeof window === 'undefined' ? undefined : window.omni;
  if (bridge?.openInMain) {
    void bridge.openInMain(route);
    return;
  }
  store.navigate(route);
}

function runCommand(store: OmniStore, id: string): void {
  if (id === 'new-chat') {
    store.newSession();
    store.navigate('chat');
    return;
  }
  if (id === 'mode:standard' || id === 'mode:pro') {
    store.setSettings({ appMode: id === 'mode:pro' ? 'pro' : 'standard' });
    return;
  }
  if (id === 'theme:light' || id === 'theme:dark' || id === 'theme:system') {
    store.setTheme(id.split(':')[1] as 'light' | 'dark' | 'system');
    return;
  }
  if (id === 'locale:en' || id === 'locale:zh') {
    store.setLocale(id === 'locale:zh' ? 'zh' : 'en');
    return;
  }
  if (id === 'replay-onboarding') {
    store.replayOnboarding();
    return;
  }
  if (id === 'open-search') {
    store.setUi({ commandOpen: true });
    return;
  }
  if (id === 'show-mini') {
    if (!requestWindowCommand('show-mini')) store.globalKey();
    return;
  }
  const openMatch = /^open-app:(wechat|qq)$/.exec(id);
  if (openMatch) {
    void store.openApp(openMatch[1] as 'wechat' | 'qq');
    return;
  }
  if (id.startsWith('task:stop:')) {
    store.cancelTask(id.slice('task:stop:'.length), 'user.cancelled');
    return;
  }
  if (id.startsWith('task:retry:')) {
    store.retryTask(id.slice('task:retry:'.length));
  }
}

function openPanel(store: OmniStore, id: string, variant: ChatVariant, params: Record<string, string> = {}): void {
  if (variant === 'mini') {
    openMain(routeForAction({ id, kind: 'panel', labelKey: '' }), store);
    return;
  }
  if (id.startsWith('settings:')) {
    const section = id.slice('settings:'.length);
    store.setUi({ settingsSection: section, chatPanel: `settings:${section}`, params });
    return;
  }
  if (id.startsWith('task:')) {
    const taskId = id.slice('task:'.length);
    store.setUi({ selectedTaskId: taskId, params: { id: taskId }, chatPanel: `task:${taskId}` });
    return;
  }
  store.setUi({ chatPanel: id, params });
}

export function executeChatAction(store: OmniStore, action: ChatAction, variant: ChatVariant, t: Translate): void {
  // The registry is the only thing that may execute. A caller that builds an action from
  // anywhere else (a model, a stale persisted message) gets a no-op, not a side effect.
  if (!isAllowedChatAction(action)) return;
  if (action.kind === 'send') {
    store.sendPrompt(action.text ?? '', undefined, action.force);
    return;
  }
  if (action.kind === 'external') {
    openExternal(action.id);
    return;
  }
  if (action.kind === 'route') {
    if (variant === 'mini') openMain(action.id, store);
    else store.navigate(action.id);
    return;
  }
  if (action.kind === 'panel') {
    openPanel(store, action.id, variant);
    return;
  }
  // command
  if (variant === 'mini') {
    // Settings/commands belong to the main window's store; the mini just hands off.
    openMain(routeForAction(action), store);
    return;
  }
  if (action.id.startsWith('task:stop:')) {
    const taskId = action.id.slice('task:stop:'.length);
    const task = store.state.tasks.find((entry) => entry.id === taskId);
    if (task) store.cancelTask(task.id, 'user.cancelled');
    return;
  }
  runCommand(store, action.id);
  void t;
}

export function ActionChips({ actions, variant }: { actions: ChatAction[]; variant: ChatVariant }) {
  const store = useStore();
  const t = useT();
  if (actions.length === 0) return null;
  return (
    <div className="chat-actions">
      {actions.map((action) => (
        <button
          key={`${action.kind}:${action.id}`}
          type="button"
          className="chat-action"
          onClick={() => executeChatAction(store, action, variant, t)}
        >
          {t(action.labelKey, action.params)}
        </button>
      ))}
    </div>
  );
}

export function ApprovalCards({ ids, variant }: { ids: string[]; variant: ChatVariant }) {
  const store = useStore();
  const t = useT();
  const approvals = useAppState((state) => state.approvals);
  const tasks = useAppState((state) => state.tasks);
  if (ids.length === 0) return null;
  return (
    <div className="chat-cards">
      {ids.map((id) => {
        const approval = approvals.find((entry) => entry.id === id);
        if (!approval) return null;
        const task = tasks.find((entry) => entry.id === approval.taskId);
        const step = task?.steps.find((entry) => entry.id === approval.stepId);
        const mode = approvalCardMode(approval, variant);
        const decided = mode === 'decided';
        const redLine = mode === 'red-line';
        const inlineAllowed = mode === 'inline';
        return (
          <div className="chat-card" key={id}>
            <div className="chat-card__top">
              <span className="chat-card__title">{task ? seedLabel(task.title, t) : approval.taskId}</span>
              <Badge tone="neutral">{t(`approvalStatus.${approval.status}`)}</Badge>
            </div>
            {step ? <div className="chat-card__sub">{t(step.titleKey)}</div> : null}
            <div className="chat-card__meta">
              <Badge tone="neutral">{t(`risk.${approval.riskLevel}`)}</Badge>
              <span className="chat-card__sub">{t(`reversibility.${approval.reversibility}`)}</span>
            </div>
            {decided ? null : inlineAllowed ? (
              <div className="chat-card__buttons">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    store.approve(approval.id);
                  }}
                >
                  {t('chat.action.approveApproval')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    store.reject(approval.id, t('chat.rejectedReason'));
                  }}
                >
                  {t('chat.action.rejectApproval')}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => openPanel(store, 'approvals', variant, { id: approval.id })}>
                  {t('chat.action.reviewApproval')}
                </Button>
              </div>
            ) : (
              <div className="chat-card__buttons">
                {redLine ? (
                  <span className="chat-card__note">{t('chat.approval.redLine')}</span>
                ) : (
                  <span className="chat-card__note">
                    {variant === 'mini' ? t('chat.approval.highRiskMini') : t('chat.approval.highRiskMain')}
                  </span>
                )}
                <Button variant="secondary" size="sm" onClick={() => openPanel(store, 'approvals', variant, { id: approval.id })}>
                  {variant === 'mini' ? t('chat.action.openInMain') : t('chat.action.reviewDryRun')}
                </Button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function TaskCards({ ids, variant }: { ids: string[]; variant: ChatVariant }) {
  const store = useStore();
  const t = useT();
  const tasks = useAppState((state) => state.tasks);
  if (ids.length === 0) return null;
  const activeStatuses = ['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing', 'paused'];
  return (
    <div className="chat-cards">
      {ids.map((id) => {
        const task = tasks.find((entry) => entry.id === id);
        if (!task) return null;
        const active = activeStatuses.includes(task.status);
        return (
          <div className="chat-card" key={id}>
            <div className="chat-card__top">
              <span className="chat-card__title">{task.title}</span>
              <Badge tone="neutral">{t(`status.${task.status}`)}</Badge>
            </div>
            <div className="chat-card__buttons">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (variant === 'mini') openMain('tasks', store);
                  else store.setUi({ selectedTaskId: task.id, params: { id: task.id }, chatPanel: `task:${task.id}` });
                }}
              >
                {variant === 'mini' ? t('chat.action.openInMain') : t('chat.action.openTask')}
              </Button>
              {active ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (variant === 'mini') openMain('tasks', store);
                    else store.cancelTask(task.id, 'user.cancelled');
                  }}
                >
                  <Icon name="i-stop" size={11} />
                  {t('chat.action.stopTask')}
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The block rendered under an assistant message: actions, approval cards, task cards. */
export function MessageExtras({ message, variant }: { message: Message; variant: ChatVariant }) {
  return (
    <>
      {message.actions && message.actions.length > 0 ? <ActionChips actions={message.actions} variant={variant} /> : null}
      {message.approvalIds && message.approvalIds.length > 0 ? (
        <ApprovalCards ids={message.approvalIds} variant={variant} />
      ) : null}
      {message.taskIds && message.taskIds.length > 0 ? <TaskCards ids={message.taskIds} variant={variant} /> : null}
    </>
  );
}
