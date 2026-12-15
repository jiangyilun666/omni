import { useState } from 'react';
import { useT } from '../../core/i18n';
import { Alert, Badge, Button, Field, Input, Modal } from '../../design/ui';
import { Icon } from '../../design/Icon';

/**
 * Import (§6.9): V1 reads skills from local files only. The dropzone is
 * deliberately simulated — no file is read, and the modal says so twice.
 */
export function ImportSkillModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const [fileName, setFileName] = useState<string | null>(null);

  const pick = () => setFileName('design-audit-1.2.0.omni-skill');

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('skills.importTitle')}
      description={t('skills.importDesc')}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('skills.importClose')}
        </Button>
      }
    >
      <div className="stack" style={{ gap: 'var(--sp-4)' }}>
        <p className="fs-sm muted">{t('skills.importBody')}</p>

        <button type="button" className="skill-dropzone" onClick={pick} aria-describedby="skill-import-simulated">
          <span className="skill-dropzone__icon">
            <Icon name="i-upload" size={22} />
          </span>
          <span className="skill-dropzone__title">{t('skills.importDrop')}</span>
          <span className="skill-dropzone__action">
            <Badge tone="neutral">
              <Icon name="i-file" size={11} />
              {t('skills.importBrowse')}
            </Badge>
          </span>
        </button>

        <div id="skill-import-simulated" className="row row-gap-2 wrap">
          <Badge tone="accent">{t('common.simulated')}</Badge>
          <span className="fs-xs muted">{t('skills.importSimulated')}</span>
        </div>

        {fileName ? (
          <Alert tone="info" icon="i-file" title={t('skills.importSelected', { name: fileName })}>
            <span className="fs-sm">{t('skills.importNoEffect')}</span>
          </Alert>
        ) : null}

        <Alert tone="info" icon="i-shield" title={t('skills.importSteps')} />
      </div>
    </Modal>
  );
}

/**
 * Publish (§6.9): private repository only in V1; the community catalogue is
 * explicitly Post-V1. No store action is exposed, so the modal never pretends
 * to publish.
 */
export function PublishSkillModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const [repo, setRepo] = useState('');

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('skills.publishTitle')}
      description={t('skills.publishDesc')}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      <div className="stack" style={{ gap: 'var(--sp-4)' }}>
        <Alert tone="warn" icon="i-globe" title={t('skills.publishPostV1')}>
          <span className="fs-sm">{t('skills.publishBody')}</span>
        </Alert>

        <Field label={t('skills.publishRepo')} htmlFor="skill-publish-repo" hint={t('skills.publishRepoHint')}>
          <Input
            id="skill-publish-repo"
            value={repo}
            onChange={(event) => setRepo(event.target.value)}
            placeholder={t('skills.publishRepoPlaceholder')}
            inputMode="url"
          />
        </Field>

        <div className="row row-gap-2 wrap">
          <Badge tone="neutral">{t('skills.sourcePrivateRepo')}</Badge>
          <span className="fs-xs muted">{t('skills.publishDisabled')}</span>
        </div>
      </div>
    </Modal>
  );
}
