/**
 * Shortcut manager: save a sentence (often a compound one) as a one-click button, edit
 * or rename it, reorder buttons, run it, or delete it. Shortcuts only store prompt text;
 * running one sends that text through the ordinary router/planner/policy pipeline, so
 * nothing bypasses review or approvals. `{编号}` style placeholders are filled by the
 * caller through the fill dialog before the prompt is sent.
 */
import { useEffect, useState } from 'react';
import { useAppState, useStore } from '../../app/store-context';
import { useT } from '../../core/i18n';
import { Alert, Button, Field, IconButton, Input, Modal, Textarea } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { extractPlaceholders } from '../../core/chat/shortcuts';
import type { Shortcut, ShortcutError } from '../../core/types';

function errorCopy(error: ShortcutError, t: (key: string, params?: Record<string, string | number>) => string, name: string): string {
  switch (error) {
    case 'SHORTCUT_NAME_REQUIRED':
      return t('chat.shortcut.nameRequired');
    case 'SHORTCUT_PROMPT_REQUIRED':
      return t('chat.shortcut.promptRequired');
    case 'SHORTCUT_TOO_LONG':
      return t('chat.shortcut.tooLong');
    case 'SHORTCUT_DUPLICATE':
      return t('chat.shortcut.duplicate', { name: name.trim() });
    case 'SHORTCUT_NOT_FOUND':
      return t('chat.shortcut.notFound');
  }
}

export function ShortcutManager({
  open,
  defaultName = '',
  defaultPrompt,
  onRun,
  onClose,
}: {
  open: boolean;
  defaultName?: string;
  defaultPrompt: string;
  onRun: (shortcut: Shortcut) => void;
  onClose: () => void;
}) {
  const store = useStore();
  const t = useT();
  const shortcuts = useAppState((state) => state.shortcuts);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(defaultName);
    setPrompt(defaultPrompt);
    setEditingId(null);
    setError(null);
    setFormKey((key) => key + 1);
  }, [open, defaultName, defaultPrompt]);

  const resetForm = () => {
    setName('');
    setPrompt('');
    setEditingId(null);
    setError(null);
    setFormKey((key) => key + 1);
  };

  const edit = (shortcut: Shortcut) => {
    setEditingId(shortcut.id);
    setName(shortcut.name);
    setPrompt(shortcut.prompt);
    setError(null);
    setFormKey((key) => key + 1);
  };

  const save = () => {
    const result = editingId ? store.updateShortcut(editingId, { name, prompt }) : store.saveShortcut(name, prompt);
    if (!result.ok) {
      setError(errorCopy(result.error, t, name));
      return;
    }
    resetForm();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('chat.shortcut.title')}
      description={t('chat.shortcut.desc')}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
          {editingId ? (
            <Button variant="ghost" onClick={resetForm}>
              {t('chat.shortcut.cancelEdit')}
            </Button>
          ) : null}
          <Button variant="primary" icon={editingId ? 'i-check' : 'i-zap'} onClick={save} disabled={!name.trim() || !prompt.trim()}>
            {t(editingId ? 'chat.shortcut.update' : 'chat.shortcut.save')}
          </Button>
        </>
      }
    >
      <div className="stack row-gap-3">
        <p className="shortcut-manager__hint">{t('chat.shortcut.hint')}</p>
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {shortcuts.length > 0 ? (
          <ul className="shortcut-list">
            {shortcuts.map((shortcut, index) => (
              <li key={shortcut.id} className={`shortcut-item${editingId === shortcut.id ? ' shortcut-item--editing' : ''}`}>
                <div className="shortcut-item__main">
                  <span className="shortcut-item__name">
                    <Icon name="i-zap" size={12} />
                    {shortcut.name}
                  </span>
                  <span className="shortcut-item__prompt">{shortcut.prompt}</span>
                  <span className="shortcut-item__meta">
                    {t('chat.shortcut.runs', { n: shortcut.runs })}
                    {extractPlaceholders(shortcut.prompt).map((placeholder) => (
                      <span key={placeholder} className="shortcut-placeholder">{`{${placeholder}}`}</span>
                    ))}
                  </span>
                </div>
                <div className="shortcut-item__actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      onRun(shortcut);
                      onClose();
                    }}
                  >
                    {t('chat.shortcut.run')}
                  </Button>
                  <IconButton icon="i-edit" label={t('chat.shortcut.edit')} size="sm" onClick={() => edit(shortcut)} />
                  <IconButton
                    icon="i-chevron-up"
                    label={t('chat.shortcut.moveUp')}
                    size="sm"
                    disabled={index === 0}
                    onClick={() => store.moveShortcut(shortcut.id, -1)}
                  />
                  <IconButton
                    icon="i-chevron-down"
                    label={t('chat.shortcut.moveDown')}
                    size="sm"
                    disabled={index === shortcuts.length - 1}
                    onClick={() => store.moveShortcut(shortcut.id, 1)}
                  />
                  <IconButton
                    icon="i-trash"
                    label={t('chat.shortcut.delete')}
                    size="sm"
                    tone="danger"
                    onClick={() => {
                      store.removeShortcut(shortcut.id);
                      if (editingId === shortcut.id) resetForm();
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="shortcut-manager__empty">{t('chat.shortcut.empty')}</p>
        )}
        <div className="shortcut-form" key={formKey}>
          <Field label={t('chat.shortcut.nameLabel')} htmlFor="shortcut-name">
            <Input
              id="shortcut-name"
              value={name}
              maxLength={40}
              placeholder={t('chat.shortcut.namePlaceholder')}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label={t('chat.shortcut.promptLabel')} hint={t('chat.shortcut.promptHint')} htmlFor="shortcut-prompt">
            <Textarea
              id="shortcut-prompt"
              rows={3}
              value={prompt}
              maxLength={1000}
              placeholder={t('chat.shortcut.promptPlaceholder')}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
