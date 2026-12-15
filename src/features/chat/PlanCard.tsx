import { useState } from 'react';
import { useT } from '../../core/i18n';
import { Alert, Badge, Button, IconButton, Progress, ReversibilityTag, RiskChip } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { shortHash } from '../../core/lib/hash';
import { useAppState, useStore } from '../../app/store-context';

/**
 * The plan card is where the trust model becomes visible to a user: what will
 * happen, how risky it is, what the dry run saw, and the one action that is
 * actually allowed at this point.
 */
const SERVICE_LABELS: Record<string, string> = {
  gmail: 'Gmail',
  github: 'GitHub',
  notion: 'Notion',
  slack: 'Slack',
  calendar: 'Calendar',
  drive: 'Drive',
  filesystem: 'Files',
  shell: 'Shell',
  http: 'HTTP',
  browser: 'Browser',
};

/** "gmail" → "Gmail"; unknown services keep their identifier but get a capital. */
const serviceLabel = (service: string): string =>
  SERVICE_LABELS[service] ?? service.charAt(0).toUpperCase() + service.slice(1);

/**
 * "gmail.messages.list" → "List messages".
 *
 * The wire name is what the audit log stores, but users read this row; repeating the
 * service inside the action ("gmail gmail.messages.list") was noise.
 */
const actionLabel = (tool: string, service: string): string => {
  const parts = tool.split('.').filter(Boolean);
  if (parts[0] === service) parts.shift();
  if (parts.length === 0) return tool;
  const verb = parts[parts.length - 1] ?? '';
  const noun = parts.length > 1 ? parts[0] : '';
  const humanVerb = verb.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const sentence = noun ? `${humanVerb} ${noun}` : humanVerb;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
};

export function PlanCard({ planId, compact }: { planId: string; compact?: boolean }) {
  const store = useStore();
  const t = useT();
  const plan = useAppState((state) => state.plans[planId]);
  const task = useAppState((state) => state.tasks.find((entry) => entry.planId === planId));
  const approvals = useAppState((state) => state.approvals);
  const snapshots = useAppState((state) => state.snapshots);
  const [showDryRun, setShowDryRun] = useState(false);

  if (!plan) return null;

  const stepStatus = (index: number) => task?.steps.find((step) => step.index === index)?.status ?? 'pending';
  const doneCount = task ? task.steps.filter((step) => step.status === 'done').length : 0;
  const total = task?.steps.length ?? plan.steps.length;
  const focusIndex = task?.steps.find((step) => step.status === 'awaitingApproval')?.index ?? 0;
  const focusStep = plan.steps[focusIndex] ?? plan.steps[0];
  const relatedApproval = task
    ? approvals.find((approval) => approval.taskId === task.id && (approval.status === 'pending' || approval.status === 'reviewing' || approval.status === 'frozen'))
    : undefined;
  const snapshot = task
    ? snapshots.find((entry) => entry.taskId === task.id && entry.stepId === task.steps[focusIndex]?.id)
    : undefined;

  const iconFor = (index: number) => {
    const status = stepStatus(index);
    if (status === 'done') return <Icon name="i-check" size={11} />;
    if (status === 'failed') return <Icon name="i-x" size={11} />;
    if (status === 'running') return <Icon name="i-loader" size={11} />;
    if (status === 'awaitingApproval') return <Icon name="i-shield" size={11} />;
    return String(index + 1);
  };
  const numTone = (index: number) => {
    const status = stepStatus(index);
    if (status === 'done') return 'plan__num--done';
    if (status === 'failed') return 'plan__num--error';
    if (status === 'running') return 'plan__num--running';
    if (status === 'awaitingApproval') return 'plan__num--waiting';
    return '';
  };

  // The card settles once every step reached a terminal state; that is the only
  // "the task is over" signal the UI has, so it must be unmistakable.
  const terminal = task ? task.steps.every((step) => ['done', 'failed', 'skipped', 'rolledBack'].includes(step.status)) : false;
  const failed = task ? task.steps.some((step) => step.status === 'failed') : false;
  const outcome = !terminal ? 'running' : failed ? 'failed' : 'succeeded';
  // Rollback is a *task* state; the steps are replayed one by one in reverse.
  const rewinding = task ? ['rollingBack', 'rolledBack', 'compensating', 'compensated'].includes(task.status) : false;

  return (
    <div className="plan" data-outcome={outcome} data-rewinding={rewinding ? 'true' : undefined}>
      <div className="plan__head">
        <Icon name="i-sparkle" size={14} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="plan__title truncate">{t(plan.titleKey)}</div>
          <div className="plan__sub">
            {t('chat.planSteps', { n: total })} · {store.agent(plan.agentId)?.name ?? plan.agentId}
          </div>
        </div>
        <RiskChip level={plan.riskLevel} lang={store.state.settings.locale === 'zh' ? 'zh' : 'en'} />
        <ReversibilityTag kind={plan.reversibility} lang={store.state.settings.locale === 'zh' ? 'zh' : 'en'} />
      </div>

      <div className="plan__steps">
        {plan.steps.map((step) => (
          <div
            className="plan__step"
            key={step.id}
            data-state={stepStatus(step.index)}
            style={
              {
                '--rewind-index': step.index,
                '--step-total': plan.steps.length,
              } as React.CSSProperties
            }
          >
            <span className={`plan__num ${numTone(step.index)}`}>{iconFor(step.index)}</span>
            <div className="plan__body">
              <div className="plan__steptitle">{t(step.titleKey)}</div>
              <div className="plan__stepmeta">
                <span className="tool-label">
                  <span className="tool-label__service">{(() => { const key = `service.${step.service}`; const v = t(key); return v !== key ? v : serviceLabel(step.service); })()}</span>
                  <span className="tool-label__sep" aria-hidden="true">·</span>
                  <span className="mono subtle">{actionLabel(step.tool, step.service)}</span>
                </span>
                {stepStatus(step.index) === 'running' ? (
                  <span className="tool-live" aria-label={t('chat.toolCalling')} title={step.tool}>
                    <i />
                    <i />
                    <i />
                  </span>
                ) : null}
                <RiskChip level={step.riskLevel} lang={store.state.settings.locale === 'zh' ? 'zh' : 'en'} compact />
                {stepStatus(step.index) === 'awaitingApproval' ? (
                  <span className="fs-tag warn-text fw-500">{t('chat.planApprovalPending')}</span>
                ) : null}
                {stepStatus(step.index) === 'failed' ? (
                  <span className="fs-tag danger-text">{t('common.failed')}</span>
                ) : null}
              </div>
            </div>
          </div>
        ))}
      </div>

      {showDryRun && focusStep ? (
        <div className="plan__dry">
          <div className="between mb-2">
            <span className="fs-xs fw-600">{t('dryrun.title')}</span>
            <div className="row" style={{ gap: 6 }}>
              {snapshot ? <Badge tone="neutral">{t('dryrun.version', { n: snapshot.version })}</Badge> : null}
              {snapshot ? (
                <span className="mono subtle" title={snapshot.hash}>
                  {t('dryrun.hash')}: {shortHash(snapshot.hash)}
                </span>
              ) : null}
            </div>
          </div>
          <dl className="plan__drygrid">
            {focusStep.describe.map((field) => (
              <div key={field.k} style={{ display: 'contents' }}>
                <dt>{t(field.k)}</dt>
                <dd>
                  {field.v}
                  {field.unitKey ? ` ${t(field.unitKey)}` : ''}
                </dd>
              </div>
            ))}
          </dl>
          <p className="fs-tag text-3 mt-2">{t('chat.dryRunNote')}</p>
        </div>
      ) : null}

      <div className="plan__foot" data-invite={task?.status === 'awaitingApproval' || task?.status === 'inApproval' ? 'true' : undefined}>
        {plan.blocked ? (
          <div className="grow">
            <Alert tone="danger" title={t('chat.blocked')}>
              {t('chat.blockedBody', { n: (plan.blocked.stepIndex ?? 0) + 1 })}
              <div className="mt-1">{plan.blocked.reasonKeys.map((key) => t(key)).join(' · ')}</div>
              <div className="row mt-2" style={{ gap: 8 }}>
                <Button
                  variant="secondary"
                  size="sm"
                  icon="i-users"
                  onClick={() => store.navigate('workbench', { id: plan.agentId })}
                >
                  {t('chat.blockedOpenAgent', { agent: store.agent(plan.agentId)?.name ?? plan.agentId })}
                </Button>
                <Button variant="ghost" size="sm" icon="i-edit" onClick={() => store.navigate('approvals')}>
                  {t('chat.blockedReviewRules')}
                </Button>
              </div>
            </Alert>
          </div>
        ) : task?.status === 'awaitingConfirm' ? (
          <>
            <Button variant="primary" size={compact ? 'sm' : 'md'} icon="i-check" onClick={() => store.confirmTask(task.id)}>
              {t('chat.confirmRun')}
            </Button>
            <Button variant="ghost" size={compact ? 'sm' : 'md'} onClick={() => store.rejectTask(task.id)}>
              {t('common.cancel')}
            </Button>
            <span className="plan__note">
              <Icon name="i-help" size={12} />
              {t('chat.needsConfirmNote')}
            </span>
          </>
        ) : task?.status === 'awaitingApproval' || task?.status === 'inApproval' ? (
          <>
            <Button
              variant="primary"
              size={compact ? 'sm' : 'md'}
              icon="i-shield"
              onClick={() => store.navigate('approvals', relatedApproval ? { id: relatedApproval.id } : {})}
            >
              {t('chat.reviewInApprovals')}
            </Button>
            <span className="plan__note">
              <Icon name="i-help" size={12} />
              {t('chat.needsApprovalNote')}
            </span>
          </>
        ) : task?.status === 'executing' || task?.status === 'paused' ? (
          <>
            <div className="plan__progress">
              <Progress value={(doneCount / Math.max(1, total)) * 100} label={t('chat.executing')} />
              <span className="nowrap">{t('chat.planRunning', { n: Math.min(doneCount + 1, total), total })}</span>
            </div>
            <Button variant="secondary" size="sm" icon="i-arrow-right" onClick={() => store.navigate('task', { id: task.id })}>
              {t('chat.openTask')}
            </Button>
            {task.status === 'executing' ? (
              <Button variant="ghost" size="sm" icon="i-pause" onClick={() => store.pauseTask(task.id)}>
                {t('common.pause')}
              </Button>
            ) : (
              <Button variant="ghost" size="sm" icon="i-refresh" onClick={() => store.resumeTask(task.id)}>
                {t('common.resume')}
              </Button>
            )}
          </>
        ) : task ? (
          <>
            <StatusSummary status={task.status} />
            <div className="grow" />
            <Button variant="secondary" size="sm" icon="i-arrow-right" onClick={() => store.navigate('task', { id: task.id })}>
              {t('chat.openTask')}
            </Button>
            {task.status === 'succeeded' && task.reversibility === 'reversible' ? (
              <Button variant="ghost" size="sm" icon="i-undo" onClick={() => store.undoTask(task.id)}>
                {t('common.undo')}
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <span className="fs-tag text-3">{t('chat.thinking')}</span>
            <div className="grow" />
            <Badge tone="neutral">{t('common.pending')}</Badge>
          </>
        )}

        {!plan.blocked ? (
          <IconButton
            icon={showDryRun ? 'i-chevron-up' : 'i-chevron-down'}
            label={showDryRun ? t('chat.planExpanded') : t('chat.planExpand')}
            size="sm"
            onClick={() => setShowDryRun((value) => !value)}
          />
        ) : null}
      </div>
    </div>
  );
}

function StatusSummary({ status }: { status: string }) {
  const t = useT();
  const tone =
    status === 'succeeded'
      ? 'success'
      : status === 'failed' || status === 'manual' || status === 'rollbackFailed'
        ? 'danger'
        : status === 'cancelled'
          ? 'neutral'
          : 'warn';
  return (
    <span className="row" style={{ gap: 6 }}>
      <span className={`dot dot--${tone === 'success' ? 'duty' : tone === 'danger' ? 'error' : 'idle'}`} aria-hidden />
      <span className="fs-xs fw-500">{t(`status.${status}`)}</span>
    </span>
  );
}
