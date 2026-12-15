/**
 * One confirm dialog for every destructive employee action.
 *
 * The body always states what is cancelled, because §6.5 requires the stop and
 * delete flows to say that running tasks die with them — a warning that is only
 * implied is a warning that gets missed.
 */
import { Button, Modal } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useT } from '../../core/i18n';

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'danger',
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name={tone === 'danger' ? 'i-alert' : 'i-help'} size={17} />
          {title}
        </span>
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {cancelLabel ?? t('common.cancel')}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="fs-sm muted" style={{ margin: 0, lineHeight: 'var(--lh-normal)' }}>
        {description}
      </p>
    </Modal>
  );
}
