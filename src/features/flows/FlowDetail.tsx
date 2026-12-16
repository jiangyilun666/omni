import type { Agent, Flow } from '../../core/types';
import { seedLabel } from '../../core/i18n/seed';
import { useI18n, useT } from '../../core/i18n';
import { Alert, Badge, Button, KeyValue } from '../../design/ui';
import { Icon } from '../../design/Icon';
import type { IconId } from '../../design/Icon';
import { AutoPauseNotice } from './FlowStatusNotice';
import type { FlowAction } from './FlowRow';
import {
  actionKindLabel,
  actionProblem,
  actionSummary,
  connectorLabel,
  cronSummary,
  formatFuture,
  statusTone,
  triggerKindLabel,
} from './flow-utils';

const SEED_DESCRIPTIONS: Record<string, string> = {
  'flow.morning.desc': 'flows.desc.morning',
  'flow.overflow.desc': 'flows.desc.overflow',
  'flow.weekly.desc': 'flows.desc.weekly',
};

const ACTION_ICONS: Record<string, IconId> = {
  dispatchAgent: 'i-users',
  notify: 'i-bell',
  connectorAction: 'i-server',
};

export interface FlowDetailProps {
  flow: Flow;
  agents: Agent[];
  drift: string[];
  onAction: (action: FlowAction) => void;
}

export function FlowDetail({ flow, agents, drift, onAction }: FlowDetailProps) {
  const t = useT();
  const { formatDate, formatRelative } = useI18n();
  const schedule = flow.trigger.kind === 'schedule';
  const descKey = flow.descriptionKey ? SEED_DESCRIPTIONS[flow.descriptionKey] : undefined;
  const nextRun = flow.status === 'enabled' && flow.nextRun ? formatFuture(flow.nextRun, t, formatDate) : '—';

  const runResult = (result: 'success' | 'failed' | 'paused') => {
    switch (result) {
      case 'success':
        return { tone: 'success' as const, key: 'flows.runSuccess', icon: 'i-check' as IconId };
      case 'failed':
        return { tone: 'danger' as const, key: 'flows.runFailed', icon: 'i-alert' as IconId };
      default:
        return { tone: 'warn' as const, key: 'flows.runPaused', icon: 'i-pause' as IconId };
    }
  };

  return (
    <section className="flow-detail" aria-label={seedLabel(flow.name, t)}>
      <div className="flow-detail__head">
        <div className="grow">
          <h2 className="flow-detail__title">{seedLabel(flow.name, t)}</h2>
          {descKey ? <p className="flow-detail__desc fs-sm muted">{t(descKey)}</p> : null}
        </div>
        <Badge tone={statusTone(flow.status)}>{t(`flowStatus.${flow.status}`)}</Badge>
      </div>

      <AutoPauseNotice flow={flow} drift={drift} />

      <div className="flow-detail__actions">
        <Button
          size="sm"
          variant="primary"
          icon="i-zap"
          disabled={flow.status !== 'enabled'}
          title={flow.status === 'enabled' ? t('flows.runNow') : t('flows.runBlocked')}
          onClick={() => onAction('run')}
        >
          {t('flows.runNow')}
        </Button>
        {flow.status === 'enabled' ? (
          <Button size="sm" variant="secondary" icon="i-pause" onClick={() => onAction('pause')}>
            {t('flows.pause')}
          </Button>
        ) : null}
        {flow.status === 'paused' || flow.status === 'autoPaused' ? (
          <Button size="sm" variant="secondary" icon="i-refresh" onClick={() => onAction('resume')}>
            {t('flows.resume')}
          </Button>
        ) : null}
        {flow.status === 'disabled' ? (
          <Button size="sm" variant="secondary" icon="i-zap" onClick={() => onAction('enable')}>
            {t('flows.enable')}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          icon="i-stop"
          disabled={flow.status === 'disabled'}
          onClick={() => onAction('disable')}
        >
          {t('flows.disable')}
        </Button>
        <Button size="sm" variant="secondary" icon="i-edit" onClick={() => onAction('edit')}>
          {t('flows.edit')}
        </Button>
        <Button size="sm" variant="secondary" icon="i-copy" onClick={() => onAction('duplicate')}>
          {t('flows.duplicate')}
        </Button>
        <Button size="sm" variant="danger-ghost" icon="i-trash" onClick={() => onAction('delete')}>
          {t('flows.delete')}
        </Button>
      </div>

      <KeyValue
        items={[
          {
            k: t('flows.trigger'),
            v: (
              <span className="flow-detail__kv">
                <Badge tone="neutral">{triggerKindLabel(flow, t)}</Badge>
                <span className="mono">
                  {schedule
                    ? flow.trigger.kind === 'schedule'
                      ? flow.trigger.cron
                      : ''
                    : flow.trigger.kind === 'condition'
                      ? flow.trigger.expression
                      : ''}
                </span>
              </span>
            ),
          },
          {
            k: schedule ? t('flows.triggerSchedule') : t('flows.connector'),
            v: schedule
              ? cronSummary(flow.trigger.kind === 'schedule' ? flow.trigger.cron : '', t)
              : connectorLabel(flow.trigger.kind === 'condition' ? flow.trigger.connector : 'local', t),
          },
          { k: t('flows.lastRun'), v: flow.lastRun ? formatRelative(flow.lastRun) : t('flows.neverRun') },
          { k: t('flows.nextRun'), v: nextRun },
          {
            k: t('flows.failureStreakLabel'),
            v: `${flow.failureStreak}`,
          },
          {
            k: t('flows.retryTitle'),
            v: t('flows.retryValue', {
              attempts: flow.retryPolicy.attempts,
              minutes: flow.retryPolicy.intervalMinutes,
            }),
          },
        ]}
      />

      <section className="flow-section">
        <h3 className="flow-section__title">{t('flows.actionsTitle')}</h3>
        {flow.actions.length === 0 ? (
          <p className="fs-sm muted">{t('flows.actionsEmpty')}</p>
        ) : (
          <ul className="flow-action-list">
            {flow.actions.map((action) => (
              <li key={action.id} className="flow-action">
                <span className="flow-action__icon" aria-hidden>
                  <Icon name={ACTION_ICONS[action.kind] ?? 'i-zap'} size={15} />
                </span>
                <div className="grow">
                  <div className="row row-gap-2 wrap">
                    <span className="fw-500 fs-sm">{actionKindLabel(action.kind, t)}</span>
                    {actionProblem(action, agents) ? (
                      <Badge tone="warn">
                        <Icon name="i-alert" size={11} />
                        {t('flows.dryRunProblem')}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="fs-sm muted">{actionSummary(action, agents, t)}</div>
                  {Object.keys(action.params).length > 0 ? (
                    <div className="fs-xs mono subtle flow-action__params">{JSON.stringify(action.params)}</div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flow-section">
        <div className="flow-section__head">
          <h3 className="flow-section__title">{t('flows.permissionsTitle')}</h3>
          <Badge tone="neutral">
            <Icon name="i-lock" size={11} />
            {t('flows.readOnly')}
          </Badge>
        </div>
        <p className="fs-sm muted">{t('flows.permissionsDesc')}</p>
        <div className="fs-xs subtle">
          {t('flows.permissionsCreator')}: {flow.permissionInherit === 'user' ? t('common.you') : flow.permissionInherit}
        </div>
        {flow.permissionSnapshot.length === 0 ? (
          <p className="fs-sm muted">{t('flows.permissionsEmpty')}</p>
        ) : (
          <ul className="flow-perm-chips">
            {flow.permissionSnapshot.map((permission) => (
              <li key={permission} className={`flow-perm-chip${drift.includes(permission) ? ' flow-perm-chip--missing' : ''}`}>
                <Icon name="i-key" size={12} />
                <span className="mono">{permission}</span>
              </li>
            ))}
          </ul>
        )}
        {drift.length > 0 ? (
          <Alert tone="danger" icon="i-alert" title={t('flows.driftTitle')}>
            <span className="fs-sm">{t('flows.driftBody', { list: drift.join(', ') })}</span>
          </Alert>
        ) : null}
      </section>

      <section className="flow-section">
        <h3 className="flow-section__title">{t('flows.historyTitle')}</h3>
        {flow.retryAt ? (
          <p className="fs-sm warn-text row row-gap-2" style={{ alignItems: 'center' }}>
            <Icon name="i-rotate" size={12} />
            {t('flows.retryScheduled', { time: formatDate(flow.retryAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
          </p>
        ) : null}
        {flow.runs.length === 0 ? (
          <p className="fs-sm muted">{t('flows.historyEmpty')}</p>
        ) : (
          <ul className="flow-run-list">
            {flow.runs.map((run, index) => {
              const meta = runResult(run.result);
              return (
                <li key={`${run.at}-${index}`} className="flow-run">
                  <Badge tone={meta.tone}>
                    <Icon name={meta.icon} size={11} />
                    {t(meta.key)}
                  </Badge>
                  {run.reason ? <span className="fs-xs subtle">{t(`flows.runReason.${run.reason}`)}</span> : null}
                  {run.errorCode ? <span className="fs-xs warn-text mono">{run.errorCode}</span> : null}
                  <span className="grow fs-sm">{formatDate(run.at, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                  <span className="fs-xs subtle">{formatRelative(run.at)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}
