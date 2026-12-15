import type { Skill } from '../../core/types';
import { useI18n, useT } from '../../core/i18n';
import { Badge, Button, Card } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { localizeSkill } from './builtin';
import { categoryKey, permissionDiff, skillIcon } from './skill-utils';

export function SignatureBadge({ skill }: { skill: Skill }) {
  const t = useT();
  return skill.signature === 'signed' ? (
    <Badge tone="success">
      <Icon name="i-shield" size={11} />
      {t('skills.signed')}
    </Badge>
  ) : (
    <Badge tone="warn">
      <Icon name="i-alert" size={11} />
      {t('skills.unsigned')}
    </Badge>
  );
}

export interface SkillCardProps {
  skill: Skill;
  onOpen: () => void;
  onInstall: () => void;
  onReviewPermissions: () => void;
}

export function SkillCard({ skill, onOpen, onInstall, onReviewPermissions }: SkillCardProps) {
  const t = useT();
  const { formatNumber } = useI18n();
  const copy = localizeSkill(skill, t);
  const diff = permissionDiff(skill);
  const blocked = skill.scanResult === 'blocked';
  const detailsLabel = t('skills.detailsFor', { name: copy.name });

  return (
    <Card padded className={`skill-card${skill.installed ? ' skill-card--installed' : ''}`}>
      {/*
        One real button covers the card so the whole surface is clickable and
        keyboard-operable (Tab → Enter/Space). It is the element focused before the
        detail modal opens, which is what the modal's focus restore returns to.
        Action buttons in the footer sit above it (z-index) and stay independent.
      */}
      <button
        type="button"
        className="skill-card__overlay"
        aria-label={detailsLabel}
        title={detailsLabel}
        onClick={onOpen}
      />

      <div className="skill-card__top">
        <span className="skill-card__icon" aria-hidden>
          <Icon name={skillIcon(skill.category)} size={20} />
        </span>
        <div className="grow">
          <span className="skill-card__name">{copy.name}</span>
          <div className="skill-card__dev muted fs-xs">{copy.developer}</div>
        </div>
        <SignatureBadge skill={skill} />
      </div>

      <p className="skill-card__desc">{copy.description}</p>

      <div className="skill-card__meta">
        <span className="skill-card__stat" title={t('skills.rating', { value: skill.rating.toFixed(1) })}>
          <Icon name="i-star" size={13} />
          <span className="tabular">{skill.rating.toFixed(1)}</span>
        </span>
        <span className="skill-card__stat" title={t('skills.installs', { count: skill.installs })}>
          <Icon name="i-download" size={13} />
          <span className="tabular">{formatNumber(skill.installs)}</span>
        </span>
        <span className="skill-card__stat subtle">{t(categoryKey(skill.category))}</span>
      </div>

      <div className="skill-card__foot">
        {skill.installed ? (
          <>
            <Button size="sm" variant="ghost" icon="i-check" onClick={onOpen}>
              {t('skills.installed')}
            </Button>
            {diff.changed ? (
              <Button size="sm" variant="secondary" icon="i-key" onClick={onReviewPermissions}>
                {t('skills.reviewPermissions')}
              </Button>
            ) : null}
          </>
        ) : (
          <Button
            size="sm"
            variant="primary"
            icon="i-download"
            disabled={blocked}
            title={blocked ? t('skills.scanBlockedCannotInstall') : undefined}
            onClick={onInstall}
          >
            {t('skills.install')}
          </Button>
        )}
      </div>
    </Card>
  );
}
