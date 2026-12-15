/**
 * Settings §7–8: data & backup, privacy & permissions.
 *
 * Backup is the one place where a generated secret is shown to the user exactly
 * once, so the panel is explicit that losing it means losing the backups — an
 * honest warning beats a comforting one.
 */
import { useState } from 'react';
import { seedLabel } from '../../../core/i18n/seed';
import { useAppState, useStore } from '../../../app/store-context';
import { useI18n, useT } from '../../../core/i18n';
import { maskToken } from '../../../core/security/vault';
import type { AppSettings } from '../../../core/types';
import { Alert, Badge, Button, Card, CopyButton, EmptyState, Field, Input, Select, useToast } from '../../../design/ui';
import { Icon, type IconId } from '../../../design/Icon';
import { Block, RowSwitch, Section, SettingRow, SimulatedBadge } from './shared';
import { PassphraseDialog } from '../../../app/PassphraseDialog';

const RETENTION_OPTIONS = [1, 3, 7, 14, 30];

function formatSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

export function DataBackupSection() {
  const t = useT();
  const { formatDate, formatRelative } = useI18n();
  const store = useStore();
  const toast = useToast();
  const settings = useAppState((state) => state.settings);
  const backups = useAppState((state) => state.backups);

  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupOpen, setBackupOpen] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);

  const backup = settings.backup;
  const patch = (next: Partial<AppSettings['backup']>) => {
    store.setSettings({ backup: { ...backup, ...next } });
  };

  /* The snapshot is sealed with a passphrase-derived key (WebCrypto), so creating a
     backup is asynchronous; the dialog stays open with the error on failure. */
  const openBackup = () => {
    setBackupError(null);
    setBackupOpen(true);
  };

  const runBackup = async (passphrase: string) => {
    setBackupBusy(true);
    setBackupError(null);
    const result = await store.createBackup(passphrase);
    setBackupBusy(false);
    if (!result.ok) {
      setBackupError(result.error === 'BACKUP_PASSPHRASE_TOO_SHORT' ? t('backup.passphrase.tooShort') : t('backup.passphrase.failed'));
      return;
    }
    setBackupOpen(false);
    toast.push({ message: t('settings.backup.created', { path: result.backup.location }), tone: 'success' });
  };

  const exportKey = () => {
    setRecoveryKey(generateRecoveryKey());
  };

  return (
    <Section titleKey="settings.backup.title" descKey="settings.backup.desc">
      <Block>
        <SettingRow label={t('settings.backup.auto')} description={t('settings.backup.autoHint')}>
          <RowSwitch
            checked={backup.autoEnabled}
            onChange={(next) => patch({ autoEnabled: next })}
            label={t('settings.backup.auto')}
          />
        </SettingRow>

        <SettingRow label={t('settings.backup.interval')} description={t('settings.backup.intervalHint')} htmlFor="set-backup-interval">
          <Select
            id="set-backup-interval"
            value={String(backup.intervalDays)}
            disabled={!backup.autoEnabled}
            onChange={(event) => patch({ intervalDays: Number(event.target.value) })}
          >
            {RETENTION_OPTIONS.map((days) => (
              <option key={days} value={days}>
                {t('settings.backup.everyDays', { n: days })}
              </option>
            ))}
          </Select>
        </SettingRow>

        <SettingRow label={t('settings.backup.location')} description={t('settings.backup.locationHint')} htmlFor="set-backup-location">
          <Input
            id="set-backup-location"
            value={backup.location}
            inputSize="sm"
            className="mono"
            onChange={(event) => patch({ location: event.target.value })}
          />
        </SettingRow>

        <div className="row between">
          <span className="field__hint">{t('settings.backup.encryptedNote')}</span>
          <Button variant="primary" size="sm" icon="i-db" onClick={openBackup}>
            {t('settings.backup.now')}
          </Button>
        </div>
        <p className="field__hint">{t('settings.backup.retentionNote')}</p>
        {backupError ? (
          <Alert tone="danger" title={t('settings.backup.failed')} action={<Button size="sm" variant="secondary" icon="i-refresh" onClick={openBackup}>{t('common.tryAgain')}</Button>}>
            {backupError}
          </Alert>
        ) : null}
      </Block>

      <Card padded>
        <div className="row between mb-3">
          <span className="fs-sm fw-600">{t('settings.backup.list')}</span>
          <span className="subtle fs-xs">{t('settings.backup.count', { n: backups.length })}</span>
        </div>
        {backups.length === 0 ? (
          <EmptyState
            icon="i-db"
            title={t('settings.backup.emptyTitle')}
            description={t('settings.backup.emptyDesc')}
            action={
              <Button variant="primary" size="sm" icon="i-db" onClick={openBackup}>
                {t('settings.backup.now')}
              </Button>
            }
          />
        ) : (
          <ul className="set-entry-list">
            {backups.map((entry) => (
              <li key={entry.id} className="set-entry">
                <div className="set-entry__head">
                  <div className="set-entry__title">
                    <span className="fw-500">{formatDate(entry.createdAt)}</span>
                    <span className="subtle fs-tag">{formatRelative(entry.createdAt)}</span>
                    <Badge tone={entry.encrypted ? 'success' : 'danger'}>
                      <Icon name={entry.encrypted ? 'i-lock' : 'i-alert'} size={11} />
                      {entry.encrypted ? t('settings.backup.encrypted') : t('settings.backup.plain')}
                    </Badge>
                  </div>
                  <span className="tabular fs-sm">{formatSize(entry.sizeBytes)}</span>
                </div>
                <div className="set-entry__meta">
                  <span className="set-meta">
                    <span className="set-meta__k">{t('settings.backup.col.scope')}</span>
                    {seedLabel(entry.scope, t)}
                  </span>
                  <span className="set-meta">
                    <span className="set-meta__k">{t('settings.backup.col.key')}</span>
                    <span className="mono">{maskToken(entry.restoreKeyRef)}</span>
                  </span>
                </div>
                <div className="set-entry__path">
                  <span className="mono subtle">{entry.location}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card padded>
        <div className="row between mb-2">
          <span className="fs-sm fw-600">{t('settings.recovery.title')}</span>
          <Badge tone="neutral">
            <Icon name="i-key" size={11} />
            {t('settings.recovery.badge')}
          </Badge>
        </div>
        <p className="field__hint mb-3">{t('settings.recovery.desc')}</p>

        {recoveryKey ? (
          <div className="recovery-key">
            <span className="recovery-key__value mono">{recoveryKey}</span>
            <CopyButton text={recoveryKey} label={t('settings.recovery.copy')} />
          </div>
        ) : (
          <Button variant="secondary" size="sm" icon="i-download" onClick={exportKey}>
            {t('settings.recovery.export')}
          </Button>
        )}
        {recoveryKey ? <p className="field__hint">{t('settings.recovery.shownOnce')}</p> : null}

        <Alert tone="danger" title={t('settings.recovery.warnTitle')} icon="i-alert">
          <ul className="set-impact">
            <li>
              <Icon name="i-alert" size={12} />
              {t('settings.recovery.warnLose')}
            </li>
            <li>
              <Icon name="i-alert" size={12} />
              {t('settings.recovery.warnReset')}
            </li>
          </ul>
        </Alert>
        <div className="row row-gap-2">
          <SimulatedBadge labelKey="settings.recovery.simulated" />
          <span className="subtle fs-xs">{t('settings.recovery.simulatedHint')}</span>
        </div>
      </Card>
      <PassphraseDialog
        open={backupOpen}
        mode="create"
        busy={backupBusy}
        error={backupError}
        onSubmit={(passphrase) => void runBackup(passphrase)}
        onClose={() => {
          if (!backupBusy) setBackupOpen(false);
        }}
      />
    </Section>
  );
}

/** Base32-ish, grouped like a paper backup key. Never stored by the app. */
function generateRecoveryKey(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (byte) => alphabet[byte % alphabet.length] ?? 'A').join('');
  return (chars.match(/.{1,4}/g) ?? []).join('-');
}

/* ----------------------------------------------------------------- privacy */

interface PerceptionSpec {
  key: keyof AppSettings['perception'];
  icon: IconId;
  labelKey: string;
  descKey: string;
}

const PERCEPTION_SWITCHES: PerceptionSpec[] = [
  { key: 'screen', icon: 'i-monitor', labelKey: 'settings.privacy.screen', descKey: 'settings.privacy.screenDesc' },
  { key: 'clipboard', icon: 'i-clipboard', labelKey: 'settings.privacy.clipboard', descKey: 'settings.privacy.clipboardDesc' },
  { key: 'calendar', icon: 'i-calendar', labelKey: 'settings.privacy.calendar', descKey: 'settings.privacy.calendarDesc' },
  { key: 'files', icon: 'i-file', labelKey: 'settings.privacy.files', descKey: 'settings.privacy.filesDesc' },
  { key: 'screenshotReplay', icon: 'i-image', labelKey: 'settings.privacy.replay', descKey: 'settings.privacy.replayDesc' },
  { key: 'voice', icon: 'i-mic', labelKey: 'settings.privacy.voice', descKey: 'settings.privacy.voiceDesc' },
];

export function PrivacySection() {
  const t = useT();
  const store = useStore();
  const settings = useAppState((state) => state.settings);
  const enabled = PERCEPTION_SWITCHES.filter((spec) => settings.perception[spec.key]);

  const patch = (key: keyof AppSettings['perception'], next: boolean) => {
    store.setSettings({ perception: { ...settings.perception, [key]: next } });
  };

  return (
    <Section titleKey="settings.privacy.title" descKey="settings.privacy.desc">
      <Alert tone="info" title={t('settings.privacy.defaultTitle')}>
        {t('settings.privacy.defaultBody')}
      </Alert>

      <Block>
        {PERCEPTION_SWITCHES.map((spec) => (
          <div key={spec.key} className="perception-row">
            <span className={`perception-row__icon${settings.perception[spec.key] ? ' perception-row__icon--on' : ''}`} aria-hidden>
              <Icon name={spec.icon} size={15} />
            </span>
            <div className="grow">
              <div className="perception-row__label">{t(spec.labelKey)}</div>
              <p className="perception-row__desc">{t(spec.descKey)}</p>
            </div>
            <div className="row row-gap-2">
              <Badge tone={settings.perception[spec.key] ? 'warn' : 'neutral'}>
                {settings.perception[spec.key] ? t('common.on') : t('common.off')}
              </Badge>
              <RowSwitch
                checked={settings.perception[spec.key]}
                onChange={(next) => patch(spec.key, next)}
                label={t(spec.labelKey)}
              />
            </div>
          </div>
        ))}
      </Block>

      {enabled.length === 0 ? (
        <Card padded>
          <EmptyState
            icon="i-shield"
            title={t('settings.privacy.noneTitle')}
            description={t('settings.privacy.noneDesc')}
          />
        </Card>
      ) : (
        <Alert tone="warn" title={t('settings.privacy.someTitle', { n: enabled.length })}>
          <p className="mb-2">{t('settings.privacy.someBody')}</p>
          <ul className="set-impact">
            {enabled.map((spec) => (
              <li key={spec.key}>
                <Icon name="i-alert" size={12} />
                {t(spec.labelKey)} — {t(spec.descKey)}
              </li>
            ))}
          </ul>
        </Alert>
      )}
    </Section>
  );
}
