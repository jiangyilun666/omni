/**
 * Fill dialog for shortcuts that contain `{编号}` / `{repo}` placeholders. The dialog
 * collects one value per placeholder (trimmed, capped by the helper) and only then calls
 * the runner, which substitutes and sends the prompt through the normal pipeline.
 */
import { useEffect, useState } from 'react';
import { useT } from '../../core/i18n';
import { extractPlaceholders } from '../../core/chat/shortcuts';
import { Alert, Button, Field, Input, Modal } from '../../design/ui';
import type { Shortcut } from '../../core/types';

export function ShortcutFillDialog({
  shortcut,
  onRun,
  onClose,
}: {
  shortcut: Shortcut | null;
  onRun: (shortcut: Shortcut, values: Record<string, string>) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const placeholders = shortcut ? extractPlaceholders(shortcut.prompt) : [];

  useEffect(() => {
    if (!shortcut) return;
    setValues({});
    setError(null);
  }, [shortcut]);

  const submit = () => {
    if (!shortcut) return;
    const missing = placeholders.filter((placeholder) => !(values[placeholder] ?? '').trim());
    if (missing.length > 0) {
      setError(t('chat.shortcut.fillMissing', { names: missing.join('、') }));
      return;
    }
    onRun(shortcut, values);
    onClose();
  };

  return (
    <Modal
      open={Boolean(shortcut)}
      onClose={onClose}
      title={t('chat.shortcut.fillTitle', { name: shortcut?.name ?? '' })}
      description={t('chat.shortcut.fillDesc')}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" icon="i-zap" onClick={submit}>
            {t('chat.shortcut.run')}
          </Button>
        </>
      }
    >
      <div className="stack row-gap-3">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {shortcut ? <p className="shortcut-fill__preview">{shortcut.prompt}</p> : null}
        {placeholders.map((placeholder, index) => (
          <Field key={placeholder} label={placeholder} htmlFor={`shortcut-fill-${index}`}>
            <Input
              id={`shortcut-fill-${index}`}
              value={values[placeholder] ?? ''}
              maxLength={200}
              autoFocus={index === 0}
              onChange={(event) => setValues((previous) => ({ ...previous, [placeholder]: event.target.value }))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') submit();
              }}
            />
          </Field>
        ))}
      </div>
    </Modal>
  );
}
