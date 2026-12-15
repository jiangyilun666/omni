import { Avatar, Dropdown, IconButton, Kbd, Tooltip } from '../design/ui';
import { seedLabel } from '../core/i18n/seed';
import { Icon, type IconId } from '../design/Icon';
import { useT } from '../core/i18n';
import { useAppState, useStore } from './store-context';

export type AppMode = 'standard' | 'pro';

/**
 * Every navigation entry must say which mode it belongs to.
 *
 * The rule this encodes: a new surface cannot silently appear for everyone. Adding a nav
 * item without `minMode` fails the architecture test, so the decision "is this for the
 * main path or for the power-user path?" has to be made on purpose.
 */
export interface NavItem {
  route: string;
  labelKey: string;
  icon: IconId;
  badge?: number;
  dot?: boolean;
  soon?: boolean;
  minMode: AppMode;
}

/**
 * The navigation model, as data. Extracted so the architecture test can assert that every
 * item declares a mode, and so the filter is testable without rendering.
 */
export function navGroups(showUpcoming: boolean): { labelKey: string; items: NavItem[] }[] {
  return [
    {
      labelKey: 'nav.group.workspace',
      items: [
        { route: 'chat', labelKey: 'nav.chat', icon: 'i-chat', minMode: 'standard' },
        { route: 'tasks', labelKey: 'nav.tasks', icon: 'i-task', minMode: 'standard' },
        { route: 'approvals', labelKey: 'nav.approvals', icon: 'i-shield', minMode: 'standard' },
        { route: 'agents', labelKey: 'nav.agents', icon: 'i-users', minMode: 'standard' },
        { route: 'flows', labelKey: 'nav.flows', icon: 'i-zap', minMode: 'pro' },
      ],
    },
    {
      labelKey: 'nav.group.insight',
      items: [
        { route: 'observability', labelKey: 'nav.observability', icon: 'i-activity', minMode: 'pro' },
        { route: 'memory', labelKey: 'nav.memory', icon: 'i-db', minMode: 'pro' },
      ],
    },
    {
      labelKey: 'nav.group.extend',
      items: [
        { route: 'skills', labelKey: 'nav.skills', icon: 'i-package', minMode: 'pro' },
        { route: 'credentials', labelKey: 'nav.credentials', icon: 'i-key', minMode: 'pro' },
        ...(showUpcoming ? [{ route: 'developer', labelKey: 'nav.developer', icon: 'i-code' as const, soon: true, minMode: 'pro' as const }] : []),
      ],
    },
    {
      labelKey: 'nav.group.system',
      items: [
        { route: 'help', labelKey: 'nav.help', icon: 'i-help', minMode: 'standard' },
        { route: 'backups', labelKey: 'nav.backups', icon: 'i-archive', minMode: 'pro' },
        { route: 'settings', labelKey: 'nav.settings', icon: 'i-settings', minMode: 'standard' },
      ],
    },
  ];
}

/** The groups a given mode can see; a group with nothing left is dropped. */
export function visibleGroups(mode: AppMode, showUpcoming: boolean): { labelKey: string; items: NavItem[] }[] {
  return navGroups(showUpcoming)
    .map((group) => ({ ...group, items: group.items.filter((item) => mode === 'pro' || item.minMode === 'standard') }))
    .filter((group) => group.items.length > 0);
}

export function Sidebar() {
  const store = useStore();
  const t = useT();
  const state = useAppState((snapshot) => snapshot);

  const pendingApprovals = state.approvals.filter(
    (approval) => approval.status === 'pending' || approval.status === 'reviewing',
  ).length;
  const working = state.agents.filter((agent) => agent.status === 'working').length;
  const unread = state.notifications.filter((notification) => !notification.read).length;
  const collapsed = state.ui.sidebarCollapsed;

  const groups = visibleGroups(state.settings.appMode, state.settings.experimental.showUpcoming);


  const activeRoute = (() => {
    if (state.ui.route === 'task') return 'tasks';
    if (state.ui.route === 'workbench') return 'agents';
    if (state.ui.route === 'history' || state.ui.route === 'search') return 'chat';
    return state.ui.route;
  })();

  const recent = [...state.sessions]
    .filter((session) => !session.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 4);

  const renderItem = (item: NavItem) => {
    const active = activeRoute === item.route;
    const content = (
      <>
        <span className="nav__icon">
          <Icon name={item.icon} size={16} />
        </span>
        <span className="nav__label">{t(item.labelKey)}</span>
        {item.badge ? (
          <span className="nav__badge" aria-label={`${item.badge} ${t('nav.approvalsBadge')}`}>
            {item.badge > 99 ? '99+' : item.badge}
          </span>
        ) : null}
        {item.dot ? <span className="nav__dot" aria-hidden /> : null}
        {item.soon ? <span className="nav__soon">{t('nav.postV1')}</span> : null}
      </>
    );
    return (
      <button
        key={item.route}
        type="button"
        className={`nav__item${active ? ' nav__item--active' : ''}${item.soon ? ' nav__item--soon' : ''}`}
        aria-current={active ? 'page' : undefined}
        onClick={() => store.navigate(item.route)}
        title={collapsed ? t(item.labelKey) : undefined}
      >
        {content}
      </button>
    );
  };

  return (
    <nav className="sidebar" aria-label={t('nav.group.workspace')}>
      <div className="nav">
        {collapsed ? (
          <Tooltip label={t('nav.newChat')} side="bottom">
            <button type="button" className="nav__newchat nav__newchat--icon" onClick={() => store.newSession()} aria-label={t('nav.newChat')}>
              <Icon name="i-plus" size={16} />
            </button>
          </Tooltip>
        ) : (
          <button type="button" className="nav__newchat" onClick={() => store.newSession()}>
            <Icon name="i-plus" size={16} />
            <span className="grow truncate">{t('nav.newChat')}</span>
            <Kbd>⌘N</Kbd>
          </button>
        )}

        {groups.map((group) => (
          <div className="nav__group" key={group.labelKey}>
            <div className="nav__grouplabel">{t(group.labelKey)}</div>
            {group.items.map(renderItem)}
          </div>
        ))}

        {recent.length > 0 && !collapsed ? (
          <div className="nav__recent">
            <div className="nav__grouplabel">
              <span className="grow">{t('nav.history')}</span>
              {unread > 0 ? <span className="nav__dot" aria-hidden /> : null}
            </div>
            {recent.map((session) => (
              <button
                key={session.id}
                type="button"
                className="nav__recentlink"
                onClick={() => store.selectSession(session.id)}
                title={seedLabel(session.title, t)}
              >
                <Icon name="i-history" size={13} />
                <span>{seedLabel(session.title, t)}</span>
              </button>
            ))}
            <button type="button" className="nav__recentlink" onClick={() => store.navigate('history')}>
              <Icon name="i-chevron-right" size={13} />
              <span>{t('common.seeAll')}</span>
            </button>
          </div>
        ) : null}
      </div>

      <div className="nav__foot">
        <div className="row" style={{ gap: 2 }}>
          <div className="grow">
            <Dropdown
              align="start"
              trigger={
                <button type="button" className="usercard">
                  <Avatar name={state.user.displayName} size={26} />
                  <span className="usercard__meta grow" style={{ minWidth: 0 }}>
                    <span className="usercard__name">{state.user.displayName}</span>
                    <span className="usercard__role">{seedLabel(state.user.title, t)}</span>
                  </span>
                  <span className="userrow__chevron" aria-hidden="true">
                    <Icon name="i-chevron-up" size={12} />
                  </span>
                </button>
              }
              items={[
                { id: 'profile', label: t('nav.profile'), icon: 'i-user', onSelect: () => store.navigate('settings') },
                { id: 'settings', label: t('nav.settings'), icon: 'i-settings', onSelect: () => store.navigate('settings') },
                'separator',
                {
                  id: 'hide',
                  label: t('window.minimize'),
                  icon: 'i-minus',
                  onSelect: () => store.minimizeMain(),
                },
                { id: 'quit', label: t('tray.quit'), icon: 'i-power', danger: true, onSelect: () => store.requestQuit() },
              ]}
            />
          </div>
          <Tooltip label={collapsed ? t('nav.expand') : t('nav.collapse')}>
            <IconButton
              icon={collapsed ? 'i-chevron-right' : 'i-chevron-left'}
              label={collapsed ? t('nav.expand') : t('nav.collapse')}
              size="sm"
              onClick={() => store.setUi({ sidebarCollapsed: !collapsed })}
            />
          </Tooltip>
        </div>
      </div>
    </nav>
  );
}
