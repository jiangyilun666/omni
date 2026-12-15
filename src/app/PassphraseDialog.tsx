/**
 * Backup passphrase dialog (create + restore).
 *
 * Shared by the Backups page and the Data settings section. For creation it asks twice
 * and enforces the minimum length; for restore it asks once. The passphrase never leaves
 * this component except as the argument to the caller's async handler.
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Field, Input, Modal } from '../design/ui';
import { useT } from '../core/i18n';

export function PassphraseDialog({
  open,
  mode,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  open: boolean;
  mode: 'create' | 'restore';
  busy: boolean;
  error: string | null;
  onSubmit: (passphrase: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPassphrase('');
      setConfirm('');
      setLocalError(null);
    }
  }, [open]);

  const submit = () => {
    if (busy) return;
    if (passphrase.length < 8) {
      setLocalError(t('backup.passphrase.tooShort'));
      return;
    }
    if (mode === 'create' && passphrase !== confirm) {
      setLocalError(t('backup.passphrase.mismatch'));
      return;
    }
    setLocalError(null);
    onSubmit(passphrase);
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t(mode === 'create' ? 'backup.passphrase.titleCreate' : 'backup.passphrase.titleRestore')}
      description={t(mode === 'create' ? 'backup.passphrase.descCreate' : 'backup.passphrase.descRestore')}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            icon={mode === 'create' ? 'i-lock' : 'i-undo'}
            loading={busy}
            disabled={busy || passphrase.length < 8 || (mode === 'create' && confirm.length === 0)}
            onClick={submit}
          >
            {busy ? t('backup.passphrase.busy') : t(mode === 'create' ? 'backup.passphrase.createAction' : 'backup.passphrase.restoreAction')}
          </Button>
        </>
      }
    >
      <div className="stack row-gap-3">
        {error || localError ? <Alert tone="danger">{error ?? localError}</Alert> : null}
        <Field label={t('backup.passphrase.label')} hint={t('backup.passphrase.hint')} htmlFor="backup-passphrase">
          <Input
            id="backup-passphrase"
            type="password"
            autoComplete="new-password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit();
            }}
          />
        </Field>
        {mode === 'create' ? (
          <Field label={t('backup.passphrase.confirmLabel')} htmlFor="backup-passphrase-confirm">
            <Input
              id="backup-passphrase-confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') submit();
              }}
            />
          </Field>
        ) : null}
        {mode === 'create' ? <p className="field__hint">{t('backup.passphrase.noRecovery')}</p> : null}
      </div>
    </Modal>
  );
}
