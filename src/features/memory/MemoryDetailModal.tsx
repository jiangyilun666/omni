import { useState } from 'react';
import type { Memory } from '../../core/types';
import { useI18n, useT } from '../../core/i18n';
import { useStore } from '../../app/store-context';
import { Alert, Badge, Button, Checkbox, KeyValue, Modal, Textarea, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import {
  freshnessBand,
  partitionIcon,
  partitionKey,
  privacyIcon,
  privacyKey,
  trustKey,
} from './memory-utils';

export interface MemoryDetailModalProps {
  memory: Memory;
  important: boolean;
  onToggleImportant: () => void;
  onClose: () => void;
}

export function MemoryDetailModal({ memory, important, onToggleImportant, onClose }: MemoryDetailModalProps) {
  const t = useT();
  const { formatDate } = useI18n();
  const store = useStore();
  const toast = useToast();

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(memory.content);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);

  const band = freshnessBand(memory.freshness);
  const percent = Math.round(memory.freshness * 100);

  const save = () => {
    if (!draft.trim()) return;
    store.editMemory(memory.id, draft.trim());
    setEditing(false);
    toast.push({ message: t('memory.saved'), tone: 'success' });
  };

  const footer = confirmDelete ? (
    <>
      <Button
        variant="ghost"
        onClick={() => {
          setConfirmDelete(false);
          setAcknowledged(false);
        }}
      >
        {t('common.cancel')}
      </Button>
      <Button
        variant="danger"
        icon="i-trash"
        disabled={!acknowledged}
        onClick={() => {
          store.forgetMemory(memory.id);
          toast.push({ message: t('memory.deleted'), tone: 'neutral' });
          onClose();
        }}
      >
        {t('memory.deleteConfirm')}
      </Button>
    </>
  ) : editing ? (
    <>
      <Button
        variant="ghost"
        onClick={() => {
          setEditing(false);
          setDraft(memory.content);
        }}
      >
        {t('common.cancel')}
      </Button>
      <Button variant="primary" icon="i-check" disabled={!draft.trim()} onClick={save}>
        {t('common.save')}
      </Button>
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={onClose}>
        {t('common.close')}
      </Button>
      <Button
        variant={important ? 'secondary' : 'ghost'}
        icon="i-star"
        onClick={() => {
          onToggleImportant();
          toast.push({
            message: important ? t('memory.unmarkedImportant') : t('memory.markedImportant'),
            tone: 'neutral',
          });
        }}
      >
        {important ? t('memory.unmarkImportant') : t('memory.markImportant')}
      </Button>
      <Button
        variant="secondary"
        icon="i-refresh"
        onClick={() => {
          store.refreshMemory(memory.id);
          toast.push({ message: t('memory.refreshed'), tone: 'success' });
        }}
      >
        {t('memory.refresh')}
      </Button>
      <Button
        variant="danger-ghost"
        icon="i-trash"
        onClick={() => {
          setConfirmDelete(true);
          setAcknowledged(false);
        }}
      >
        {t('memory.delete')}
      </Button>
    </>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={t('memory.detailTitle')}
      description={memory.source}
      size="lg"
      footer={footer}
    >
      <div className="stack" style={{ gap: 'var(--sp-4)' }}>
        <div className="row wrap row-gap-2">
          <Badge tone="neutral">
            <Icon name={partitionIcon(memory.type)} size={11} />
            {t(partitionKey(memory.type))}
          </Badge>
          <Badge tone="neutral">
            <Icon name={privacyIcon(memory.privacyZone)} size={11} />
            {t(privacyKey(memory.privacyZone))}
          </Badge>
          <Badge tone={memory.trustLevel === 'untrusted' ? 'danger' : memory.trustLevel === 'unknown' ? 'warn' : 'success'}>
            {t(trustKey(memory.trustLevel))}
          </Badge>
          {important ? (
            <Badge tone="accent">
              <Icon name="i-star" size={11} />
              {t('memory.importantBadge')}
            </Badge>
          ) : null}
          {memory.flaggedPoison ? (
            <Badge tone="danger">
              <Icon name="i-alert" size={11} />
              {t('memory.needsReview')}
            </Badge>
          ) : null}
          {memory.expired ? <Badge tone="neutral">{t('memory.expired')}</Badge> : null}
        </div>

        {memory.flaggedPoison ? (
          <Alert
            tone="danger"
            icon="i-alert"
            title={t('memory.poisonTitle')}
            action={
              <div className="row row-gap-2">
                <Button
                  size="sm"
                  variant="danger-ghost"
                  icon="i-trash"
                  onClick={() => {
                    setConfirmDelete(true);
                    setAcknowledged(false);
                  }}
                >
                  {t('memory.discard')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  icon="i-check"
                  onClick={() => {
                    store.flagMemory(memory.id, false);
                    toast.push({ message: t('memory.cleared'), tone: 'success' });
                  }}
                >
                  {t('memory.keepClear')}
                </Button>
              </div>
            }
          >
            <div className="stack" style={{ gap: 4 }}>
              <span className="fs-sm">{t('memory.poisonBody')}</span>
              <span className="fs-xs">
                <span className="fw-500">{t('memory.poisonReason')}: </span>
                {t('memory.poisonEvidence')}
              </span>
              <span className="fs-xs">{t('memory.poisonRule')}</span>
            </div>
          </Alert>
        ) : null}

        {memory.expired ? (
          <Alert
            tone="warn"
            icon="i-clock"
            title={t('memory.expired')}
            action={
              <Button
                size="sm"
                variant="secondary"
                icon="i-refresh"
                onClick={() => {
                  store.refreshMemory(memory.id);
                  toast.push({ message: t('memory.refreshed'), tone: 'success' });
                }}
              >
                {t('memory.refresh')}
              </Button>
            }
          >
            <span className="fs-sm">{t('memory.expiredHint')}</span>
          </Alert>
        ) : null}

        <section className="mem-detail__content">
          <div className="mem-section__head">
            <h3 className="mem-section__title">{t('memory.contentTitle')}</h3>
            {!editing ? (
              <Button size="sm" variant="ghost" icon="i-edit" onClick={() => setEditing(true)}>
                {t('memory.edit')}
              </Button>
            ) : null}
          </div>
          {editing ? (
            <>
              <Textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                rows={5}
                aria-label={t('memory.edit')}
              />
              <p className="fs-xs subtle">{t('memory.editHint')}</p>
            </>
          ) : (
            <p className="mem-detail__text">{memory.content}</p>
          )}
        </section>

        <div className="mem-detail__meter-row">
          <span className="fs-xs subtle">{t('memory.freshnessLabel')}</span>
          <div
            className="mem-fresh mem-fresh--wide"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t('memory.freshnessLabel')}
          >
            <span className={`mem-fresh__fill mem-fresh__fill--${band}`} style={{ width: `${percent}%` }} />
          </div>
          <span className="fs-xs tabular">{percent}%</span>
        </div>

        <KeyValue
          items={[
            { k: t('memory.type'), v: t(partitionKey(memory.type)) },
            { k: t('memory.source'), v: memory.source },
            { k: t('memory.trust'), v: t(trustKey(memory.trustLevel)) },
            { k: t('memory.privacy'), v: t(privacyKey(memory.privacyZone)) },
            { k: t('memory.confidence'), v: `${Math.round(memory.confidence * 100)}%` },
            { k: t('memory.citationsLabel'), v: String(memory.citations) },
            { k: t('memory.createdAt'), v: formatDate(memory.createdAt, { dateStyle: 'medium', timeStyle: 'short' }) },
            { k: t('memory.updatedAt'), v: formatDate(memory.updatedAt, { dateStyle: 'medium', timeStyle: 'short' }) },
            {
              k: t('memory.tagsLabel'),
              v: (
                <span className="mem-card__tags">
                  {memory.tags.map((tag) => (
                    <span key={tag} className="mem-tag">
                      {tag}
                    </span>
                  ))}
                </span>
              ),
            },
          ]}
        />

        {memory.trustLevel === 'untrusted' && !memory.flaggedPoison ? (
          <Alert tone="warn" icon="i-shield">
            <span className="fs-sm">{t('memory.untrustedNote')}</span>
          </Alert>
        ) : null}

        {important ? <p className="fs-xs subtle">{t('memory.importantNote')}</p> : null}

        {confirmDelete ? (
          <Alert tone="danger" icon="i-alert" title={t('memory.deleteTitle')}>
            <div className="stack" style={{ gap: 'var(--sp-2)' }}>
              <span className="fs-sm">{t('memory.deleteBody')}</span>
              <Checkbox checked={acknowledged} onChange={setAcknowledged} label={t('memory.deleteCheck')} />
            </div>
          </Alert>
        ) : null}
      </div>
    </Modal>
  );
}
