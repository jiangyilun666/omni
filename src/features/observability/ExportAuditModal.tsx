/**
 * Audit export (§7.7): a two-step, explicit confirmation because even a masked
 * log is operational data. Nothing is uploaded — the JSON is a local Blob.
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Modal } from '../../design/ui';
import { useT } from '../../core/i18n';
import type { AuditEvent } from '../../core/types';
import { downloadJson } from '../tasks/shared';
import '../tasks/strings';
import './observability.css';

export function ExportAuditModal({
  open,
  onClose,
  events,
  scopeLabel,
  anchorRoot,
}: {
  open: boolean;
  onClose: () => void;
  events: readonly AuditEvent[];
  scopeLabel: string;
  anchorRoot: string;
}) {
  const t = useT();
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    if (!open) setConfirmed(false);
  }, [open]);

  const download = () => {
    downloadJson(`omni-audit-${new Date().toISOString().slice(0, 10)}.json`, {
      schema: 'omni.audit.v1',
      exportedAt: new Date().toISOString(),
      masked: true,
      scope: scopeLabel,
      anchorRoot,
      count: events.length,
      records: events,
    });
    setConfirmed(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('obs.export.title')}
      description={t('obs.export.desc', { count: events.length })}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" icon="i-download" disabled={!confirmed || events.length === 0} onClick={download}>
            {t('obs.export.confirm')}
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 'var(--sp-3)' }}>
        {events.length === 0 ? <Alert tone="warn">{t('obs.export.empty')}</Alert> : null}
        <Alert tone="info" icon="i-lock">
          {t('obs.export.maskedNote')}
        </Alert>
        <p className="fs-xs subtle">{scopeLabel}</p>
        <Checkbox checked={confirmed} onChange={setConfirmed} label={t('obs.export.confirmLabel')} />
      </div>
    </Modal>
  );
}
