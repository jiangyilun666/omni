import type { Flow } from '../../core/types';
import { seedLabel } from '../../core/i18n/seed';
import { useI18n, useT } from '../../core/i18n';
import { Badge, Button, Card, Dropdown, IconButton } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { AutoPauseNotice } from './FlowStatusNotice';
import { FLOW_FAILURE_THRESHOLD } from '../../core/engine/flows';
import { formatFuture, statusTone, triggerHeadline, triggerKindLabel } from './flow-utils';

export type FlowAction = 'run' | 'enable' | 'pause' | 'resume' | 'disable' | 'edit' | 'duplicate' | 'delete';

export interface FlowRowProps {
  flow: Flow;
  selected: boolean;
  drift: string[];
  onSelect: () => void;
  onAction: (action: FlowAction) => void;
}

export function FlowRow({ flow, selected, drift, onSelect, onAction }: FlowRowProps) {
  const t = useT();
  const { formatRelative, formatDate } = useI18n();
  const schedule = flow.trigger.kind === 'schedule';

  const primary: { action: FlowAction; label: string; icon: 'i-pause' | 'i-refresh' | 'i-zap' } =
    flow.status === 'enabled'
      ? { action: 'pause', label: t('flows.pause'), icon: 'i-pause' }
      : flow.status === 'disabled'
        ? { action: 'enable', label: t('flows.enable'), icon: 'i-zap' }
        : { action: 'resume', label: t('flows.resume'), icon: 'i-refresh' };

  const nextLabel = flow.status === 'enabled' && flow.nextRun ? formatFuture(flow.nextRun, t, formatDate) : '—';

  return (
    <Card padded className={`flow-row${selected ? ' flow-row--active' : ''}`} onClick={onSelect}>
      <div className="flow-row__head">
        <div className="grow">
          <button
            type="button"
            className="flow-row__name"
            onClick={(event) => {
              event.stopPropagation();
              onSelect();
            }}
            aria-label={t('flows.selectFlow', { name: seedLabel(flow.name, t) })}
          >
            {seedLabel(flow.name, t)}
          </button>
          <div className="flow-row__trigger fs-xs muted">
            <Icon name={schedule ? 'i-calendar' : 'i-filter'} size={12} />
            <span>{triggerKindLabel(flow, t)}</span>
            <span aria-hidden>·</span>
            <span className="truncate">{triggerHeadline(flow, t)}</span>
            {schedule ? <span className="mono">{flow.trigger.kind === 'schedule' ? flow.trigger.cron : ''}</span> : null}
          </div>
        </div>
        <Badge tone={statusTone(flow.status)}>{t(`flowStatus.${flow.status}`)}</Badge>
      </div>

      <div className="flow-row__meta fs-xs">
        <span className="flow-row__stat">
          <Icon name="i-history" size={12} />
          {flow.lastRun ? formatRelative(flow.lastRun) : t('flows.neverRun')}
        </span>
        <span className="flow-row__stat">
          <Icon name="i-clock" size={12} />
          {nextLabel}
        </span>
        {flow.failureStreak > 0 ? (
          <span className="flow-row__stat danger-text">
            <Icon name="i-alert" size={12} />
            {t('flows.failureStreak', { streak: flow.failureStreak, threshold: FLOW_FAILURE_THRESHOLD })}
          </span>
        ) : null}
      </div>

      <AutoPauseNotice flow={flow} drift={drift} compact />

      <div
        className="flow-row__actions"
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <Button
          size="sm"
          variant="secondary"
          icon="i-zap"
          disabled={flow.status !== 'enabled'}
          title={flow.status === 'enabled' ? t('flows.runNow') : t('flows.runBlocked')}
          onClick={() => onAction('run')}
        >
          {t('flows.runNow')}
        </Button>
        <Button size="sm" variant="ghost" icon={primary.icon} onClick={() => onAction(primary.action)}>
          {primary.label}
        </Button>
        <IconButton
          icon="i-stop"
          size="sm"
          label={t('flows.disable')}
          disabled={flow.status === 'disabled'}
          onClick={() => onAction('disable')}
        />
        <Dropdown
          label={t('flows.moreActions', { name: seedLabel(flow.name, t) })}
          items={[
            {
              id: 'edit',
              label: t('flows.edit'),
              icon: 'i-edit',
              onSelect: () => onAction('edit'),
            },
            {
              id: 'duplicate',
              label: t('flows.duplicate'),
              icon: 'i-copy',
              onSelect: () => onAction('duplicate'),
            },
            {
              id: 'delete',
              label: t('flows.delete'),
              icon: 'i-trash',
              danger: true,
              onSelect: () => onAction('delete'),
            },
          ]}
        />
      </div>
    </Card>
  );
}
