import { useState } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import { useI18n, useT } from '../../core/i18n';
import { Alert, Badge, Button, Card, CopyButton, EmptyState, KeyValue, SectionHeader } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { formatBytes } from '../../lib/format';
import { useAppState, useStore } from '../../app/store-context';
import { PassphraseDialog } from '../../app/PassphraseDialog';
import type { Backup } from '../../core/types';

function mapBackupError(t: (key: string) => string, code: string): string {
  if (code === 'BACKUP_BAD_PASSPHRASE') return t('backup.passphrase.wrong');
  if (code === 'BACKUP_NOT_RESTORABLE') return t('backup.passphrase.notRestorable');
  if (code === 'BACKUP_SNAPSHOT_INVALID') return t('backup.passphrase.snapshotInvalid');
  if (code === 'BACKUP_AUDIT_INVALID') return t('backup.passphrase.auditInvalid');
  if (code === 'BACKUP_CRYPTO_UNAVAILABLE' || code === 'BACKUP_BLOB_INVALID') return t('backup.passphrase.cryptoUnavailable');
  if (code === 'BACKUP_PASSPHRASE_TOO_SHORT') return t('backup.passphrase.tooShort');
  return t('backup.passphrase.failed');
}

export function BackupsPage() {
  const store = useStore();
  const t = useT();
  const { formatDate, formatRelative } = useI18n();
  const state = useAppState((snapshot) => snapshot);
  const [backupPath, setBackupPath] = useState<string | null>(null);
  const [restored, setRestored] = useState<{ sessions: number; tasks: number } | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<Backup | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [keyShown, setKeyShown] = useState(false);

  const recoveryKey = state.backups[0]?.restoreKeyRef ?? 'OMNI-RECOVERY-0000';

  const createBackup = async (passphrase: string) => {
    setBusy(true);
    setDialogError(null);
    const result = await store.createBackup(passphrase);
    setBusy(false);
    if (!result.ok) {
      setDialogError(mapBackupError(t, result.error));
      return;
    }
    setCreateOpen(false);
    setRestored(null);
    setBackupPath(result.backup.location);
  };

  const restoreBackup = async (passphrase: string) => {
    const target = restoreTarget;
    if (!target) return;
    setBusy(true);
    setDialogError(null);
    const result = await store.restoreBackup(target.id, passphrase);
    setBusy(false);
    if (!result.ok) {
      setDialogError(mapBackupError(t, result.error));
      return;
    }
    setRestoreTarget(null);
    setBackupPath(null);
    setRestored(result.restored);
  };

  return (
    <div className="page page--narrow">
      <SectionHeader
        title={t('backups.title')}
        description={t('backups.desc')}
        actions={
          <Button
            variant="primary"
            icon="i-archive"
            onClick={() => {
              setDialogError(null);
              setCreateOpen(true);
            }}
          >
            {t('backups.create')}
          </Button>
        }
      />

      {backupPath ? (
        <div className="mb-4">
          <Alert tone="success" title={t('backups.created', { path: backupPath })}>
            {t('backups.encrypted')}
          </Alert>
        </div>
      ) : null}
      {restored ? (
        <div className="mb-4">
          <Alert tone="success" title={t('backups.restored', { sessions: restored.sessions, tasks: restored.tasks })}>
            {t('backups.encrypted')}
          </Alert>
        </div>
      ) : null}

      <div className="stack" style={{ gap: 16 }}>
        <Card padded>
          <div className="between mb-3">
            <span className="fw-600">{t('backups.recoveryKey')}</span>
            <Button
              size="sm"
              variant="secondary"
              icon="i-eye"
              onClick={() => setKeyShown((current) => !current)}
            >
              {t('backups.exportKey')}
            </Button>
          </div>
          <Alert tone="warn" icon="i-lock" title={t('backups.recoveryKeyWarn')}>
            {t('backups.rotationWarn')}
          </Alert>
          {keyShown ? (
            <div className="row mt-3" style={{ gap: 8 }}>
              <code className="mono grow" style={{ padding: '8px 10px', background: 'var(--surface-2)', borderRadius: 8 }}>
                {recoveryKey}
              </code>
              <CopyButton text={recoveryKey} label={t('common.copy')} />
            </div>
          ) : null}
        </Card>

        {state.backups.length === 0 ? (
          <EmptyState icon="i-archive" title={t('backups.empty')} description={t('backups.desc')} />
        ) : (
          <div className="list">
            {state.backups.map((backup) => {
              const restorable = Boolean(backup.blob);
              return (
                <Card key={backup.id} padded>
                  <div className="between" style={{ alignItems: 'flex-start' }}>
                    <div className="row" style={{ gap: 10 }}>
                      <span className="empty__icon" style={{ width: 32, height: 32, borderRadius: 8, marginBottom: 0 }}>
                        <Icon name="i-archive" size={15} />
                      </span>
                      <div>
                        <div className="row" style={{ gap: 8 }}>
                          <span className="fw-500 truncate">{backup.location.split('/').pop()}</span>
                          <Badge tone={backup.encrypted ? 'success' : 'danger'}>
                            {backup.encrypted ? t('backups.encrypted') : t('backups.notEncrypted')}
                          </Badge>
                        </div>
                        <div className="fs-tag text-3">
                          {formatDate(backup.createdAt)} · {formatRelative(backup.createdAt)}
                        </div>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon="i-undo"
                      disabled={!restorable}
                      title={restorable ? undefined : t('backups.notRestorable')}
                      onClick={() => {
                        setDialogError(null);
                        setRestoreTarget(backup);
                      }}
                    >
                      {t('backups.restore')}
                    </Button>
                  </div>
                  <div className="mt-3">
                    <KeyValue
                      items={[
                        { k: t('backups.location'), v: <span className="mono">{backup.location}</span> },
                        { k: t('backups.size'), v: <span className="mono">{formatBytes(backup.sizeBytes, state.settings.locale)}</span> },
                        { k: t('backups.scope'), v: seedLabel(backup.scope, t) },
                      ]}
                    />
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      <PassphraseDialog
        open={createOpen}
        mode="create"
        busy={busy}
        error={dialogError}
        onSubmit={(passphrase) => void createBackup(passphrase)}
        onClose={() => {
          if (!busy) setCreateOpen(false);
        }}
      />
      <PassphraseDialog
        open={restoreTarget !== null}
        mode="restore"
        busy={busy}
        error={dialogError}
        onSubmit={(passphrase) => void restoreBackup(passphrase)}
        onClose={() => {
          if (!busy) setRestoreTarget(null);
        }}
      />
    </div>
  );
}
