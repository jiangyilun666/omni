/**
 * Settings (§6.11) — sticky sub-navigation on the left, one section on the right.
 *
 * The active section lives in the store (`ui.settingsSection`) so the command
 * palette, deep links (`ui.params.section`) and the tray can all land on the same
 * place without a router.
 */
import { useEffect, useMemo } from 'react';
import { useAppState, useStore } from '../../app/store-context';
import { useT } from '../../core/i18n';
import { SectionHeader } from '../../design/ui';
import { Icon, type IconId } from '../../design/Icon';
import { AppearanceSection, ProfileSection, ShortcutsSection, WorkspaceSection } from './sections/Personal';
import { MiniWindowSection, NotificationsSection } from './sections/Window';
import { DataBackupSection, PrivacySection } from './sections/Data';
import { ModelsSection } from './sections/Models';
import { NetworkSection, UpdatesSection } from './sections/Network';
import {
  AboutSection,
  DiagnosticsSection,
  ExperimentalSection,
  OrganizationSection,
  SecurityModelSection,
} from './sections/System';
import './strings';
import './settings.css';

export type SettingsSectionId =
  | 'profile'
  | 'appearance'
  | 'workspace'
  | 'shortcuts'
  | 'mini'
  | 'notifications'
  | 'backup'
  | 'privacy'
  | 'models'
  | 'network'
  | 'updates'
  | 'diagnostics'
  | 'security'
  | 'experimental'
  | 'about'
  | 'organization';

interface NavItem {
  id: SettingsSectionId;
  icon: IconId;
  labelKey: string;
}

const NAV_GROUPS: { groupKey: string; items: NavItem[] }[] = [
  {
    groupKey: 'settings.group.personal',
    items: [
      { id: 'profile', icon: 'i-user', labelKey: 'settings.nav.profile' },
      { id: 'appearance', icon: 'i-palette', labelKey: 'settings.nav.appearance' },
      { id: 'workspace', icon: 'i-globe', labelKey: 'settings.nav.workspace' },
      { id: 'shortcuts', icon: 'i-keyboard', labelKey: 'settings.nav.shortcuts' },
    ],
  },
  {
    groupKey: 'settings.group.window',
    items: [
      { id: 'mini', icon: 'i-pin', labelKey: 'settings.nav.mini' },
      { id: 'notifications', icon: 'i-bell', labelKey: 'settings.nav.notifications' },
    ],
  },
  {
    groupKey: 'settings.group.data',
    items: [
      { id: 'backup', icon: 'i-db', labelKey: 'settings.nav.backup' },
      { id: 'privacy', icon: 'i-shield', labelKey: 'settings.nav.privacy' },
    ],
  },
  {
    groupKey: 'settings.group.capability',
    items: [
      { id: 'models', icon: 'i-cpu', labelKey: 'settings.nav.models' },
      { id: 'network', icon: 'i-server', labelKey: 'settings.nav.network' },
      { id: 'updates', icon: 'i-refresh', labelKey: 'settings.nav.updates' },
      { id: 'diagnostics', icon: 'i-activity', labelKey: 'settings.nav.diagnostics' },
    ],
  },
  {
    groupKey: 'settings.group.trust',
    items: [
      { id: 'security', icon: 'i-lock', labelKey: 'settings.nav.security' },
      { id: 'experimental', icon: 'i-sparkle', labelKey: 'settings.nav.experimental' },
    ],
  },
  {
    groupKey: 'settings.group.about',
    items: [
      { id: 'about', icon: 'i-help', labelKey: 'settings.nav.about' },
      { id: 'organization', icon: 'i-users', labelKey: 'settings.nav.organization' },
    ],
  },
];

const SECTION_IDS = new Set<string>(NAV_GROUPS.flatMap((group) => group.items.map((item) => item.id)));

/**
 * Profiles saved before RFC-004 named the section `capsule`. The capsule form no
 * longer exists, so the old id resolves to the mini-window section instead of
 * silently dropping the user on Profile.
 */
const SECTION_ALIASES: Record<string, SettingsSectionId> = { capsule: 'mini' };

function canonicalSection(raw: string | undefined | null): SettingsSectionId | null {
  if (!raw) return null;
  const id = SECTION_ALIASES[raw] ?? raw;
  return SECTION_IDS.has(id) ? (id as SettingsSectionId) : null;
}

export default function SettingsPage({ embedded = false, section }: { embedded?: boolean; section?: SettingsSectionId } = {}) {
  const t = useT();
  const store = useStore();
  const ui = useAppState((state) => state.ui);

  /* Deep link: /settings?section=models (ui.params.section) wins once, then the
     store is the single source of truth again. */
  useEffect(() => {
    const fromParams = canonicalSection(ui.params.section);
    if (fromParams && fromParams !== ui.settingsSection) {
      store.setUi({ settingsSection: fromParams });
    }
  }, [ui.params.section, ui.settingsSection, store]);

  const active = section ?? canonicalSection(ui.params.section) ?? canonicalSection(ui.settingsSection) ?? 'profile';

  const body = useMemo(() => {
    switch (active) {
      case 'profile':
        return <ProfileSection />;
      case 'appearance':
        return <AppearanceSection />;
      case 'workspace':
        return <WorkspaceSection />;
      case 'shortcuts':
        return <ShortcutsSection />;
      case 'mini':
        return <MiniWindowSection />;
      case 'notifications':
        return <NotificationsSection />;
      case 'backup':
        return <DataBackupSection />;
      case 'privacy':
        return <PrivacySection />;
      case 'models':
        return <ModelsSection />;
      case 'network':
        return <NetworkSection />;
      case 'updates':
        return <UpdatesSection />;
      case 'diagnostics':
        return <DiagnosticsSection />;
      case 'security':
        return <SecurityModelSection />;
      case 'experimental':
        return <ExperimentalSection />;
      case 'about':
        return <AboutSection />;
      case 'organization':
        return <OrganizationSection />;
      default:
        return <ProfileSection />;
    }
  }, [active]);

  // Embedded in the in-conversation drawer: one section, no page header and no sub-nav —
  // the caller owns the dialog, its title and the focus trap.
  if (embedded) return <div className="settings-embedded">{body}</div>;

  return (
    <div className="page page--wide settings-page">
      <SectionHeader level={1} title={t('settings.title')} description={t('settings.desc')} />

      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t('settings.navAria')}>
          {NAV_GROUPS.map((group) => (
            <div key={group.groupKey} className="settings-nav__group">
              <div className="settings-nav__group-label">{t(group.groupKey)}</div>
              <ul className="settings-nav__list">
                {group.items.map((item) => {
                  const current = item.id === active;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={`settings-nav__item${current ? ' settings-nav__item--active' : ''}`}
                        aria-current={current ? 'page' : undefined}
                        onClick={() => store.setUi({ settingsSection: item.id, params: {} })}
                      >
                        <Icon name={item.icon} size={15} />
                        <span className="settings-nav__label">{t(item.labelKey)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="settings-content">{body}</div>
      </div>
    </div>
  );
}
