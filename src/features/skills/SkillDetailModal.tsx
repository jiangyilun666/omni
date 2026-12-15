import { useState } from 'react';
import type { Skill } from '../../core/types';
import { useI18n, useT } from '../../core/i18n';
import { useStore } from '../../app/store-context';
import { Alert, Badge, Button, Modal, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { SignatureBadge } from './SkillCard';
import { localizeSkill, localizeVersionNote } from './builtin';
import { categoryKey, permissionDiff, scanMeta, sourceKey } from './skill-utils';

export interface SkillDetailModalProps {
  skill: Skill;
  open: boolean;
  onClose: () => void;
  onInstall: () => void;
  onReviewPermissions: () => void;
}

export function SkillDetailModal({ skill, open, onClose, onInstall, onReviewPermissions }: SkillDetailModalProps) {
  const t = useT();
  const { formatDate, formatNumber } = useI18n();
  const store = useStore();
  const toast = useToast();
  const [rollbackVersion, setRollbackVersion] = useState<string | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState(false);

  const diff = permissionDiff(skill);
  const scan = scanMeta(skill.scanResult);
  const blocked = skill.scanResult === 'blocked';
  const copy = localizeSkill(skill, t);

  const closeAll = () => {
    setRollbackVersion(null);
    setConfirmUninstall(false);
    onClose();
  };

  const footer = confirmUninstall ? (
    <>
      <Button variant="ghost" onClick={() => setConfirmUninstall(false)}>
        {t('common.cancel')}
      </Button>
      <Button
        variant="danger"
        icon="i-trash"
        onClick={() => {
          store.uninstallSkill(skill.id);
          toast.push({ message: t('skills.uninstalledToast', { name: copy.name }), tone: 'neutral' });
          closeAll();
        }}
      >
        {t('skills.uninstallConfirm')}
      </Button>
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={closeAll}>
        {t('common.close')}
      </Button>
      {skill.installed ? (
        <>
          <Button variant="danger-ghost" icon="i-trash" onClick={() => setConfirmUninstall(true)}>
            {t('skills.uninstall')}
          </Button>
          {diff.changed ? (
            <Button variant="primary" icon="i-key" onClick={onReviewPermissions}>
              {t('skills.reviewPermissions')}
            </Button>
          ) : null}
        </>
      ) : (
        <Button
          variant="primary"
          icon="i-download"
          disabled={blocked}
          title={blocked ? t('skills.scanBlockedCannotInstall') : undefined}
          onClick={onInstall}
        >
          {t('skills.install')}
        </Button>
      )}
    </>
  );

  return (
    <Modal
      open={open}
      onClose={closeAll}
      title={copy.name}
      description={t('skills.by', { developer: copy.developer })}
      size="lg"
      footer={footer}
    >
      <div className="stack" style={{ gap: 'var(--sp-5)' }}>
        <div className="row wrap row-gap-2">
          <SignatureBadge skill={skill} />
          <Badge tone="neutral">
            <Icon name="i-package" size={11} />
            {t('skills.versionLabel', { version: skill.version })}
          </Badge>
          <Badge tone="neutral">{t(categoryKey(skill.category))}</Badge>
          <Badge tone={skill.installed ? 'success' : 'neutral'}>
            <Icon name={skill.installed ? 'i-check' : 'i-power'} size={11} />
            {skill.installed ? t('skills.statusEnabled') : t('skills.statusDisabled')}
          </Badge>
          <span className="skill-card__stat fs-sm muted" title={t('skills.rating', { value: skill.rating.toFixed(1) })}>
            <Icon name="i-star" size={13} />
            <span className="tabular">{skill.rating.toFixed(1)}</span>
          </span>
          <span className="skill-card__stat fs-sm muted" title={t('skills.installs', { count: skill.installs })}>
            <Icon name="i-download" size={13} />
            <span className="tabular">{formatNumber(skill.installs)}</span>
          </span>
          <span className="fs-sm muted">{t(sourceKey(skill.source))}</span>
        </div>

        <p className="skill-status-hint fs-xs muted">
          {skill.installed ? t('skills.statusEnabledHint') : t('skills.statusDisabledHint')}
        </p>

        <p className="skill-detail__desc">{copy.description}</p>

        {copy.capabilities.length > 0 ? (
          <section className="skill-section">
            <div className="skill-section__head">
              <h3 className="skill-section__title">{t('skills.capabilitiesTitle')}</h3>
            </div>
            <ul className="skill-can-list">
              {copy.capabilities.map((line) => (
                <li key={line} className="skill-can-list__item">
                  <Icon name="i-check" size={13} />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="skill-section">
          <div className="skill-section__head">
            <h3 className="skill-section__title">{t('skills.permissionsTitle')}</h3>
            <Badge tone="warn">
              <Icon name="i-key" size={11} />
              {t('skills.permissionsRequired')}
            </Badge>
          </div>
          <p className="fs-sm muted">{t('skills.permissionsIntro')}</p>
          {skill.permissions.length === 0 ? (
            <p className="fs-sm muted">{t('skills.noPermissions')}</p>
          ) : (
            <ul className="skill-perm-list">
              {skill.permissions.map((permission) => (
                <li key={permission} className="skill-perm-list__item">
                  <Icon name="i-key" size={13} />
                  <span className="mono grow">{permission}</span>
                  <Badge tone="neutral">{t('skills.permissionsRequired')}</Badge>
                </li>
              ))}
            </ul>
          )}
          <p className="fs-xs subtle">{t('skills.permissionCount', { count: skill.permissions.length })}</p>
        </section>

        <section className="skill-section">
          <div className="skill-section__head">
            <h3 className="skill-section__title">{t('skills.signatureTitle')}</h3>
            <SignatureBadge skill={skill} />
          </div>
          <Alert
            tone={skill.signature === 'signed' ? 'success' : 'warn'}
            icon={skill.signature === 'signed' ? 'i-shield' : 'i-alert'}
            title={skill.signature === 'signed' ? t('skills.signed') : t('skills.unsigned')}
          >
            <span className="fs-sm">
              {skill.signature === 'signed'
                ? t('skills.signatureSignedBody', { developer: copy.developer })
                : t('skills.signatureUnsignedBody')}
            </span>
          </Alert>
        </section>

        <section className="skill-section">
          <div className="skill-section__head">
            <h3 className="skill-section__title">{t('skills.scanTitle')}</h3>
            <Badge tone={scan.tone}>
              <Icon name={scan.icon} size={11} />
              {t(scan.labelKey)}
            </Badge>
          </div>
          <Alert tone={scan.tone === 'success' ? 'success' : scan.tone === 'warn' ? 'warn' : 'danger'} icon={scan.icon}>
            <span className="fs-sm">{t(scan.bodyKey)}</span>
          </Alert>
        </section>

        {diff.changed ? (
          <Alert
            tone="warn"
            icon="i-key"
            title={diff.added.length > 0 ? t('skills.permissionDriftTitle') : t('skills.permissionChangeTitle')}
            action={
              <Button size="sm" variant="secondary" onClick={onReviewPermissions}>
                {t('skills.reviewPermissions')}
              </Button>
            }
          >
            <div className="stack" style={{ gap: 4 }}>
              <span className="fs-sm">{t('skills.permissionDriftBody')}</span>
              {diff.added.length > 0 ? (
                <span className="fs-xs mono">{t('skills.addedPermissions')}: {diff.added.join(', ')}</span>
              ) : null}
              {diff.removed.length > 0 ? (
                <span className="fs-xs mono">{t('skills.removedPermissions')}: {diff.removed.join(', ')}</span>
              ) : null}
            </div>
          </Alert>
        ) : null}

        <section className="skill-section">
          <div className="skill-section__head">
            <h3 className="skill-section__title">{t('skills.versionsTitle')}</h3>
          </div>
          <ul className="skill-version-list">
            {skill.versions.map((entry) => {
              const isCurrent = entry.version === skill.version;
              const released = Date.parse(entry.date);
              return (
                <li key={entry.version} className="skill-version">
                  <div className="grow">
                    <div className="row row-gap-2">
                      <span className="mono fw-500">{entry.version}</span>
                      {isCurrent ? <Badge tone="success">{t('skills.current')}</Badge> : null}
                    </div>
                    <div className="fs-xs subtle">
                      {Number.isFinite(released)
                        ? t('skills.releasedOn', { date: formatDate(released) })
                        : entry.date}
                      {' · '}
                      {localizeVersionNote(skill, entry.version, entry.note, t)}
                    </div>
                  </div>
                  {isCurrent ? null : rollbackVersion === entry.version ? (
                    <div className="row row-gap-2">
                      <span className="fs-xs muted">{t('skills.rollbackConfirm', { version: entry.version })}</span>
                      <Button size="sm" variant="ghost" onClick={() => setRollbackVersion(null)}>
                        {t('common.cancel')}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="i-undo"
                        onClick={() => {
                          store.rollbackSkill(skill.id, entry.version);
                          toast.push({ message: t('skills.rollbackDone', { version: entry.version }), tone: 'success' });
                          setRollbackVersion(null);
                        }}
                      >
                        {t('skills.rollback')}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="i-undo"
                      aria-label={t('skills.rollbackTo', { version: entry.version })}
                      onClick={() => setRollbackVersion(entry.version)}
                    >
                      {t('skills.rollback')}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        {confirmUninstall ? (
          <Alert tone="danger" title={t('skills.uninstallTitle', { name: copy.name })}>
            <span className="fs-sm">{t('skills.uninstallBody')}</span>
          </Alert>
        ) : null}
      </div>
    </Modal>
  );
}
