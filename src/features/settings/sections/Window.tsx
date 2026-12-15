/**
 * Settings §5–6: mini window, notifications.
 *
 * RFC-004 removed the capsule form, so this section is about the mini window
 * only: the compact conversation window summoned by the hotkey or the tray. The
 * tray is the process's only anchor — if the platform has no tray, closing the
 * main window would strand the user, and the copy says so.
 */
import { useAppState, useStore } from '../../../app/store-context';
import { useT } from '../../../core/i18n';
import { Alert, Badge, Field, Input } from '../../../design/ui';
import { Icon } from '../../../design/Icon';
import { Block, RowSwitch, Section, SettingRow } from './shared';

export function MiniWindowSection() {
  const t = useT();
  const store = useStore();
  const settings = useAppState((state) => state.settings);
  const windowState = useAppState((state) => state.window);

  return (
    <Section titleKey="settings.mini.title" descKey="settings.mini.desc">
      <Block>
        <SettingRow
          label={t('settings.mini.clickOutside')}
          description={t('settings.mini.clickOutsideHint')}
        >
          <RowSwitch
            checked={settings.miniClickOutsideHides}
            onChange={(next) => store.setSettings({ miniClickOutsideHides: next })}
            label={t('settings.mini.clickOutside')}
          />
        </SettingRow>

        <SettingRow
          label={t('settings.mini.hideOnHotkey')}
          description={t('settings.mini.hideOnHotkeyHint')}
        >
          <RowSwitch
            checked={settings.hotkeyHideWhenFocused}
            onChange={(next) => store.setSettings({ hotkeyHideWhenFocused: next })}
            label={t('settings.mini.hideOnHotkey')}
          />
        </SettingRow>

        <SettingRow label={t('settings.mini.launchAtLogin')} description={t('settings.mini.launchAtLoginHint')}>
          <RowSwitch
            checked={settings.launchAtLogin}
            onChange={(next) => store.setSettings({ launchAtLogin: next })}
            label={t('settings.mini.launchAtLogin')}
          />
        </SettingRow>

        <SettingRow
          label={t('settings.mini.alwaysShowMain')}
          description={t('settings.mini.alwaysShowMainHint')}
        >
          <RowSwitch
            checked={settings.alwaysShowMainOnStart}
            onChange={(next) => store.setSettings({ alwaysShowMainOnStart: next })}
            label={t('settings.mini.alwaysShowMain')}
          />
        </SettingRow>
      </Block>

      <Block title={t('settings.mini.stateTitle')}>
        <div className="setrow">
          <div className="setrow__text">
            <span className="setrow__label">{t('settings.mini.currentState')}</span>
            <p className="setrow__desc">{t('settings.mini.currentStateHint')}</p>
          </div>
          <div className="setrow__control">
            <Badge tone={windowState.state === 'mainShown' ? 'success' : 'neutral'}>
              <Icon name="i-monitor" size={11} />
              <span className="mono">{windowState.state}</span>
            </Badge>
            <Badge tone={windowState.ctx.trayAvailable ? 'success' : 'warn'}>
              <Icon name={windowState.ctx.trayAvailable ? 'i-check' : 'i-alert'} size={11} />
              {windowState.ctx.trayAvailable ? t('settings.mini.trayYes') : t('settings.mini.trayNo')}
            </Badge>
          </div>
        </div>
      </Block>

      <Alert tone="warn" title={t('settings.mini.trayTitle')} icon="i-alert">
        {t('settings.mini.trayBody')}
      </Alert>
    </Section>
  );
}

export function NotificationsSection() {
  const t = useT();
  const store = useStore();
  const settings = useAppState((state) => state.settings);
  const unread = useAppState((state) => state.notifications.filter((entry) => !entry.read).length);
  const notifications = settings.notifications;

  const patch = (next: Partial<typeof notifications>) => {
    store.setSettings({ notifications: { ...notifications, ...next } });
  };

  return (
    <Section titleKey="settings.notifications.title" descKey="settings.notifications.desc">
      <Block>
        <SettingRow label={t('settings.notifications.enable')} description={t('settings.notifications.enableHint')}>
          <RowSwitch
            checked={notifications.enabled}
            onChange={(next) => patch({ enabled: next })}
            label={t('settings.notifications.enable')}
          />
        </SettingRow>

        <SettingRow label={t('settings.notifications.dnd')} description={t('settings.notifications.dndHint')}>
          <RowSwitch
            checked={notifications.dnd}
            disabled={!notifications.enabled}
            onChange={(next) => patch({ dnd: next })}
            label={t('settings.notifications.dnd')}
          />
        </SettingRow>

        <SettingRow label={t('settings.notifications.quiet')} description={t('settings.notifications.quietHint')}>
          <div className="row row-gap-2">
            <Field label={t('settings.notifications.from')} htmlFor="set-quiet-from">
              <Input
                id="set-quiet-from"
                type="time"
                inputSize="sm"
                disabled={!notifications.enabled}
                value={notifications.quietFrom}
                onChange={(event) => patch({ quietFrom: event.target.value })}
              />
            </Field>
            <Field label={t('settings.notifications.to')} htmlFor="set-quiet-to">
              <Input
                id="set-quiet-to"
                type="time"
                inputSize="sm"
                disabled={!notifications.enabled}
                value={notifications.quietTo}
                onChange={(event) => patch({ quietTo: event.target.value })}
              />
            </Field>
          </div>
        </SettingRow>
      </Block>

      <div className="row between">
        <span className="fs-sm subtle">{t('settings.notifications.unread', { n: unread })}</span>
        {!notifications.enabled ? <Badge tone="neutral">{t('common.disabled')}</Badge> : null}
      </div>

      <Alert tone="info">{t('settings.notifications.approvalNote')}</Alert>
    </Section>
  );
}
