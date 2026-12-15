/**
 * Settings §10–11: network & proxy, updates.
 *
 * §7.5 is the reason the exit table is read-only here: every exit is switched on
 * at the page that owns the action, and this table exists so the user can see the
 * whole egress surface in one place — all off by default.
 */
import { useMemo, useState } from 'react';
import { useAppState, useStore } from '../../../app/store-context';
import { useT } from '../../../core/i18n';
import { validateConfiguredBase } from '../../../core/policy/ssrf';
import type { ConnectorService, NetworkExit } from '../../../core/types';
import { Alert, Badge, Button, Card, Field, Input, Select, useToast } from '../../../design/ui';
import { Icon, type IconId } from '../../../design/Icon';
import { Block, RowSwitch, Section, SettingRow, SimulatedBadge } from './shared';

const EGRESS_ORDER: { service: ConnectorService; icon: IconId; labelKey: string }[] = [
  { service: 'github', icon: 'i-gitpr', labelKey: 'settings.egress.github' },
  { service: 'gitea', icon: 'i-server', labelKey: 'settings.egress.gitea' },
  { service: 'gmail', icon: 'i-mail', labelKey: 'settings.egress.gmail' },
  { service: 'notion', icon: 'i-file', labelKey: 'settings.egress.notion' },
  { service: 'qq', icon: 'i-chat', labelKey: 'settings.egress.qq' },
  { service: 'filesystem', icon: 'i-db', labelKey: 'settings.egress.filesystem' },
  { service: 'local', icon: 'i-cpu', labelKey: 'settings.egress.local' },
];

const AUTH_KEY: Record<NetworkExit['authorization'], string> = {
  perUse: 'settings.network.authPerUse',
  once: 'settings.network.authOnce',
  'n/a': 'settings.network.authNone',
};

export function NetworkSection() {
  const t = useT();
  const store = useStore();
  const settings = useAppState((state) => state.settings);
  const exits = useAppState((state) => state.networkExits);
  const [proxyUrl, setProxyUrl] = useState(settings.proxy.url);

  const proxyVerdict = useMemo(
    () => (proxyUrl.trim() ? validateConfiguredBase(proxyUrl) : null),
    [proxyUrl],
  );
  const proxyError = proxyVerdict && !proxyVerdict.ok ? t('settings.network.proxyInvalid') : null;

  const enabledExits = exits.filter((exit) => exit.enabled).length;

  return (
    <Section titleKey="settings.network.title" descKey="settings.network.desc">
      <Alert tone="warn" title={t('settings.network.defaultOffTitle')} icon="i-wifi-off">
        {t('settings.network.defaultOffBody')}
      </Alert>

      <Block title={t('settings.network.proxy')}>
        <SettingRow label={t('settings.network.proxyEnable')} description={t('settings.network.proxyEnableHint')}>
          <RowSwitch
            checked={settings.proxy.enabled}
            onChange={(next) => store.setSettings({ proxy: { ...settings.proxy, enabled: next } })}
            label={t('settings.network.proxyEnable')}
          />
        </SettingRow>
        <Field
          label={t('settings.network.proxyUrl')}
          hint={t('settings.network.proxyUrlHint')}
          error={proxyError}
          htmlFor="set-proxy"
        >
          <div className="row row-gap-2">
            <Input
              id="set-proxy"
              className="mono"
              inputSize="sm"
              placeholder={t('settings.network.proxyPlaceholder')}
              value={proxyUrl}
              onChange={(event) => setProxyUrl(event.target.value)}
            />
            <Button
              size="sm"
              variant="secondary"
              icon="i-check"
              disabled={Boolean(proxyError)}
              onClick={() => store.setSettings({ proxy: { ...settings.proxy, url: proxyUrl.trim() } })}
            >
              {t('common.save')}
            </Button>
          </div>
        </Field>
        <p className="field__hint">{t('settings.network.proxyNote')}</p>
      </Block>

      <Block title={t('settings.network.egress')}>
        <p className="field__hint">{t('settings.network.egressHint')}</p>
        {EGRESS_ORDER.map((entry) => (
          <SettingRow key={entry.service} label={<span className="row row-gap-2"><Icon name={entry.icon} size={14} />{t(entry.labelKey)}</span>}>
            <RowSwitch
              checked={settings.egress[entry.service]}
              onChange={(next) =>
                store.setSettings({ egress: { ...settings.egress, [entry.service]: next } })
              }
              label={t(entry.labelKey)}
            />
          </SettingRow>
        ))}
      </Block>

      <Card padded>
        <div className="row between mb-3">
          <span className="fs-sm fw-600">{t('settings.network.exits')}</span>
          <Badge tone={enabledExits === 0 ? 'success' : 'warn'}>
            <Icon name={enabledExits === 0 ? 'i-shield' : 'i-alert'} size={11} />
            {t('settings.network.exitsOn', { n: enabledExits, total: exits.length })}
          </Badge>
        </div>
        <ul className="set-entry-list">
          {exits.map((exit) => (
            <li key={exit.id} className="set-entry">
              <div className="set-entry__head">
                <div className="set-entry__title">
                  <span className="fw-500">{t(exit.nameKey)}</span>
                  <span className="subtle fs-tag mono">{exit.settingPath}</span>
                </div>
                <div className="set-entry__actions">
                  <Badge tone={exit.enabled ? 'warn' : 'neutral'}>
                    <Icon name={exit.enabled ? 'i-alert' : 'i-shield'} size={11} />
                    {exit.enabled ? t('common.enabled') : t('common.disabled')}
                  </Badge>
                </div>
              </div>
              <div className="set-entry__meta">
                <span className="set-meta">
                  <span className="set-meta__k">{t('settings.network.colScope')}</span>
                  {exit.scope}
                </span>
                <span className="set-meta">
                  <span className="set-meta__k">{t('settings.network.colAuth')}</span>
                  {t(AUTH_KEY[exit.authorization])}
                </span>
                <span className="set-meta">
                  <span className="set-meta__k">{t('settings.network.colDefault')}</span>
                  {exit.defaultOn ? t('common.on') : t('common.off')}
                </span>
              </div>
            </li>
          ))}
        </ul>
        <p className="field__hint mt-3">{t('settings.network.exitNote')}</p>
      </Card>
    </Section>
  );
}

/* ----------------------------------------------------------------- updates */

const CHANNELS = ['manual', 'auto', 'beta'] as const;

export function UpdatesSection() {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const settings = useAppState((state) => state.settings);
  const [checking, setChecking] = useState(false);

  const check = () => {
    setChecking(true);
    window.setTimeout(() => {
      setChecking(false);
      toast.push({ message: t('settings.updates.result', { version: '1.0.0' }), tone: 'success' });
    }, 900);
  };

  return (
    <Section titleKey="settings.updates.title" descKey="settings.updates.desc">
      <Block>
        <SettingRow label={t('settings.updates.version')} description={t('settings.updates.versionHint')}>
          <div className="row row-gap-2">
            <Badge tone="neutral">
              <Icon name="i-package" size={11} />
              1.0.0
            </Badge>
            <Button size="sm" variant="secondary" icon="i-refresh" loading={checking} onClick={check}>
              {t('settings.updates.check')}
            </Button>
            <SimulatedBadge labelKey="settings.updates.simulated" />
          </div>
        </SettingRow>

        <SettingRow label={t('settings.updates.channel')} description={t('settings.updates.channelHint')} htmlFor="set-channel">
          <Select
            id="set-channel"
            value={settings.updateChannel}
            onChange={(event) => store.setSettings({ updateChannel: event.target.value as typeof settings.updateChannel })}
          >
            {CHANNELS.map((channel) => (
              <option key={channel} value={channel}>
                {t(`settings.updates.channel.${channel}`)}
              </option>
            ))}
          </Select>
        </SettingRow>
      </Block>

      <Alert tone="info" title={t('settings.updates.optInTitle')}>
        {t('settings.updates.optInBody')}
      </Alert>
    </Section>
  );
}
