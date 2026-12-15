/**
 * Reject modal — the reason is mandatory (contract §6.4: a rejection without a
 * reason is not a decision, it is a disappearance). Shared by the single-item
 * and the batch path so both enforce the same rule.
 */
import { useEffect, useId, useState } from 'react';
import { Button, Field, Modal, Textarea } from '../../design/ui';
import { useT } from '../../core/i18n';

export function RejectModal({
  open,
  title,
  description,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  description: string;
  onClose: () => void;
  /** Return true when the rejection went through; the modal then closes itself. */
  onSubmit: (reason: string) => boolean;
}) {
  const t = useT();
  const fieldId = useId();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setError(null);
  }, [open]);

  const submit = () => {
    if (!reason.trim()) {
      setError(t('appr.reject.reasonRequired'));
      return;
    }
    if (onSubmit(reason.trim())) onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" icon="i-x" onClick={submit}>
            {t('appr.reject.confirm')}
          </Button>
        </>
      }
    >
      <Field
        label={t('appr.reject.reasonLabel')}
        htmlFor={fieldId}
        required
        error={error ?? undefined}
      >
        <Textarea
          id={fieldId}
          value={reason}
          rows={4}
          aria-invalid={error ? true : undefined}
          placeholder={t('appr.reject.reasonPlaceholder')}
          onChange={(event) => {
            setReason(event.target.value);
            if (error) setError(null);
          }}
        />
      </Field>
    </Modal>
  );
}
