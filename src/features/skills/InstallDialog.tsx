import { useEffect, useState } from 'react';
import type { Skill } from '../../core/types';
import { useT } from '../../core/i18n';
import { useStore } from '../../app/store-context';
import { Alert, Badge, Button, Checkbox, Modal, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { localizeSkill } from './builtin';
import { permissionDiff, scanMeta } from './skill-utils';

export type InstallStage = 'consent' | 'second';

export interface InstallDialogProps {
  skill: Skill | null;
  open: boolean;
  initialStage: InstallStage;
  onClose: () => void;
}

/**
 * Consent before `installSkill` (§7.4 / §6.9): permissions + scan result first,
 * and a second, separate consent whenever the package grew its permissions.
 */
export function InstallDialog({ skill, open, initialStage, onClose }: InstallDialogProps) {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const [stage, setStage] = useState<InstallStage>(initialStage);
  const [consent, setConsent] = useState(false);
  const [override, setOverride] = useState(false);
  const [secondConsent, setSecondConsent] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStage(initialStage);
    setConsent(false);
    setOverride(false);
    setSecondConsent(false);
  }, [open, initialStage, skill?.id]);

  if (!skill) return null;

  const copy = localizeSkill(skill, t);
  const diff = permissionDiff(skill);
  const scan = scanMeta(skill.scanResult);
  const unsigned = skill.signature === 'unsigned';
  const blocked = skill.scanResult === 'blocked';
  const scanLabel = t(scan.labelKey);
  const canConsent = !blocked && consent && (!unsigned || override);
  const canAcceptSecond = diff.changed && secondConsent;

  const finish = () => {
    const target = skill;
    const wasInstalled = target.installed;
    if (!wasInstalled) store.installSkill(target.id);
    if (diff.changed) store.acceptSkillPermissions(target.id);
    if (!wasInstalled) {
      toast.push({ message: t('skills.installedToast', { name: copy.name }), tone: 'success' });
    } else {
      toast.push({ message: t('skills.permissionsAccepted'), tone: 'success' });
    }
    onClose();
  };

  const permissionsBlock = (
    <div className="skill-consent__block">
      <div className="skill-consent__label">{t('skills.installConsent')}</div>
      {skill.permissions.length === 0 ? (
        <p className="muted fs-sm">{t('skills.noPermissions')}</p>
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
    </div>
  );

  const body =
    stage === 'consent' ? (
      <div className="stack" style={{ gap: 'var(--sp-4)' }}>
        <Alert tone={scan.tone === 'success' ? 'success' : scan.tone === 'warn' ? 'warn' : 'danger'} title={t('skills.scanTitle')} icon={scan.icon}>
          <div className="stack" style={{ gap: 2 }}>
            <span className="fw-500">{t('skills.installScanResult', { result: scanLabel })}</span>
            <span className="fs-sm">{t(scan.bodyKey)}</span>
          </div>
        </Alert>

        {unsigned ? (
          <Alert tone="warn" title={t('skills.unsigned')} icon="i-alert">
            <span className="fs-sm">{t('skills.signatureUnsignedBody')}</span>
          </Alert>
        ) : null}

        {permissionsBlock}

        {blocked ? (
          <Alert tone="danger" title={t('skills.scanBlockedCannotInstall')}>
            <span className="fs-sm">{t('skills.scanBlockedBody')}</span>
          </Alert>
        ) : (
          <div className="stack" style={{ gap: 'var(--sp-2)' }}>
            <Checkbox checked={consent} onChange={setConsent} label={t('skills.consentCheck')} />
            {unsigned ? <Checkbox checked={override} onChange={setOverride} label={t('skills.unsignedOverride')} /> : null}
            {unsigned && !override ? <p className="fs-xs muted">{t('skills.unsignedBlocked')}</p> : null}
          </div>
        )}
      </div>
    ) : (
      <div className="stack" style={{ gap: 'var(--sp-4)' }}>
        <p className="fs-sm muted">{t('skills.secondConsentDesc')}</p>
        {diff.added.length > 0 ? (
          <div className="skill-consent__block">
            <div className="skill-consent__label">{t('skills.addedPermissions')}</div>
            <ul className="skill-perm-list">
              {diff.added.map((permission) => (
                <li key={permission} className="skill-perm-list__item skill-perm-list__item--new">
                  <Icon name="i-plus" size={13} />
                  <span className="mono grow">{permission}</span>
                  <Badge tone="warn">{t('skills.permissionsRequired')}</Badge>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {diff.removed.length > 0 ? (
          <div className="skill-consent__block">
            <div className="skill-consent__label">{t('skills.removedPermissions')}</div>
            <ul className="skill-perm-list">
              {diff.removed.map((permission) => (
                <li key={permission} className="skill-perm-list__item">
                  <Icon name="i-minus" size={13} />
                  <span className="mono grow">{permission}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <Checkbox checked={secondConsent} onChange={setSecondConsent} label={t('skills.secondConsentCheck')} />
      </div>
    );

  const footer =
    stage === 'consent' ? (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        {diff.changed ? (
          <Button variant="primary" disabled={!canConsent} onClick={() => setStage('second')}>
            {t('common.continue')}
          </Button>
        ) : (
          <Button variant="primary" disabled={!canConsent} onClick={finish}>
            {t('skills.confirmInstall')}
          </Button>
        )}
      </>
    ) : (
      <>
        <Button variant="ghost" onClick={() => setStage('consent')}>
          {t('common.back')}
        </Button>
        <Button variant="primary" disabled={!canAcceptSecond} onClick={finish}>
          {t('skills.confirmUpdate')}
        </Button>
      </>
    );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        stage === 'consent'
          ? t('skills.installTitle', { name: copy.name })
          : diff.added.length > 0
            ? t('skills.permissionDriftTitle')
            : t('skills.permissionChangeTitle')
      }
      description={stage === 'consent' ? t('skills.installDesc') : undefined}
      footer={footer}
    >
      {body}
    </Modal>
  );
}
