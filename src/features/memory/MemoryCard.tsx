import type { Memory } from '../../core/types';
import { useT } from '../../core/i18n';
import { Badge, Button, Card } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { freshnessBand, partitionIcon, partitionKey, privacyIcon, privacyKey } from './memory-utils';

export interface MemoryCardProps {
  memory: Memory;
  important: boolean;
  onOpen: () => void;
  onRefresh: () => void;
}

export function MemoryCard({ memory, important, onOpen, onRefresh }: MemoryCardProps) {
  const t = useT();
  const band = freshnessBand(memory.freshness);
  const percent = Math.round(memory.freshness * 100);

  const classes = [
    'mem-card',
    memory.flaggedPoison ? 'mem-card--poison' : '',
    memory.expired ? 'mem-card--expired' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <Card padded className={classes} onClick={onOpen}>
      <div className="mem-card__head">
        <Badge tone="neutral">
          <Icon name={partitionIcon(memory.type)} size={11} />
          {t(partitionKey(memory.type))}
        </Badge>
        <Badge tone="neutral">
          <Icon name={privacyIcon(memory.privacyZone)} size={11} />
          {t(privacyKey(memory.privacyZone))}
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

      <p className="mem-card__content">{memory.content}</p>

      <div className="mem-card__source fs-xs muted">
        <Icon name="i-at" size={12} />
        <span className="truncate">{memory.source}</span>
      </div>

      <div className="mem-card__meters">
        <div className="mem-meter">
          <span className="mem-meter__label">{t('memory.freshnessLabel')}</span>
          <div
            className="mem-fresh"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t('memory.freshnessLabel')}
          >
            <span className={`mem-fresh__fill mem-fresh__fill--${band}`} style={{ width: `${percent}%` }} />
          </div>
          <span className="fs-xs tabular text-2">{percent}%</span>
        </div>
        <div className="mem-card__stats fs-xs">
          <span className="mem-card__stat">
            <Icon name="i-activity" size={12} />
            {t('memory.confidence')} {Math.round(memory.confidence * 100)}%
          </span>
          <span className="mem-card__stat">
            <Icon name="i-clipboard" size={12} />
            {t('memory.citations', { count: memory.citations })}
          </span>
        </div>
      </div>

      <div className="mem-card__tags">
        {memory.tags.map((tag) => (
          <span key={tag} className="mem-tag">
            {tag}
          </span>
        ))}
      </div>

      <div
        className="mem-card__foot"
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        {memory.expired ? (
          <Button size="sm" variant="secondary" icon="i-refresh" onClick={onRefresh}>
            {t('memory.refresh')}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" icon="i-eye" onClick={onOpen}>
          {t('memory.openDetails')}
        </Button>
      </div>
    </Card>
  );
}
