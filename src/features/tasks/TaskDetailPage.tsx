/**
 * Task detail — the single place a task can be steered (§6.3).
 *
 * Header → actions → steps → handoff → audit. Every control's availability is
 * derived from the task machine; the page itself makes no lifecycle decisions.
 */
import { useMemo, useState } from 'react';
import { agentRoleLabel } from '../../core/i18n/seed';
import { seedLabel } from '../../core/i18n/seed';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CopyButton,
  EmptyState,
  KeyValue,
  ReversibilityTag,
  RiskChip,
  SectionHeader,
  Skeleton,
  useToast,
} from '../../design/ui';
import { useI18n, hasKey, useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
import { formatDuration, shortId } from '../../lib/format';
import { StepTimeline } from './StepTimeline';
import { AuditTrace } from './AuditTrace';
import { HandoffChain } from './HandoffChain';
import { TaskActions } from './TaskActions';
import { TaskReplayModal } from './TaskReplay';
import { downloadJson, isArchived, stepDuration, taskStatusTone, useInitialLoading } from './shared';
import './tasks.css';
import './strings';

/** Known `cancelReason` / `rollbackReason` values, then any §8.4 error code. */
function useReasonLabel() {
  const t = useT();
  const { locale } = useI18n();
  return (code: string | undefined): string | null => {
    if (!code) return null;
    const known: Record<string, string> = {
      'user.cancelled': 'task.cancelReason.userCancelled',
      'user.rejected': 'task.cancelReason.userRejected',
      'agent.stopped': 'task.cancelReason.agentStopped',
    };
    const knownKey = known[code];
    if (knownKey) return t(knownKey);
    if (hasKey(locale, `error.${code}`)) return t(`error.${code}`);
    return code;
  };
}

export default function TaskDetailPage() {
  const t = useT();
  const { locale, formatDate } = useI18n();
  const store = useStore();
  const toast = useToast();
  const [replayOpen, setReplayOpen] = useState(false);
  const reasonLabel = useReasonLabel();
  const loading = useInitialLoading();

  const params = useAppState((state) => state.ui.params);
  const selectedTaskId = useAppState((state) => state.ui.selectedTaskId);
  const tasks = useAppState((state) => state.tasks);
  const agents = useAppState((state) => state.agents);
  const approvals = useAppState((state) => state.approvals);
  const audit = useAppState((state) => state.audit);

  const taskId = params.id ?? selectedTaskId ?? null;
  const task = useMemo(() => tasks.find((entry) => entry.id === taskId), [tasks, taskId]);
  const taskAudit = useMemo(
    () => audit.filter((event) => event.taskId === taskId),
    [audit, taskId],
  );

  if (loading) {
    return (
      <div className="page page--wide">
        <div className="stack" style={{ gap: 'var(--sp-3)' }} role="status" aria-label={t('common.loading')}>
          <Skeleton width="42%" height={22} />
          <Skeleton width="68%" height={14} />
          <Skeleton width="100%" height={64} style={{ marginTop: 'var(--sp-4)' }} />
          <Skeleton width="100%" height={180} />
          <Skeleton width="100%" height={120} />
        </div>
      </div>
    );
  }

  if (!task) {
    return (
      <div className="page page--narrow">
        <EmptyState
          icon="i-inbox"
          title={t('task.detail.notFound.title')}
          description={t('task.detail.notFound.desc')}
          action={
            <Button variant="primary" icon="i-chevron-left" onClick={() => store.navigate('tasks')}>
              {t('task.detail.notFound.action')}
            </Button>
          }
        />
      </div>
    );
  }

  const agent = agents.find((entry) => entry.id === task.agentId);
  const cancelReason = reasonLabel(task.cancelReason);
  const rollbackReason = reasonLabel(task.rollbackReason);
  const archived = isArchived(task);
  const executedSteps = task.steps.filter((step) => step.status === 'done').length;
  const cumulative = task.steps.reduce((total, step) => total + (stepDuration(step) ?? 0), 0);
  const reversibleDone = task.steps.filter((step) => step.status === 'done' && step.reversibility === 'reversible').length;
  const compensableDone = task.steps.filter((step) => step.status === 'done' && step.reversibility !== 'reversible').length;
  const openApproval = approvals.find(
    (approval) =>
      approval.taskId === task.id &&
      (approval.status === 'pending' || approval.status === 'reviewing' || approval.status === 'frozen'),
  );
  const awaitingDecision =
    openApproval !== undefined &&
    (task.status === 'awaitingApproval' || task.status === 'inApproval' || task.status === 'paused');

  const exportTask = () => {
    downloadJson(`omni-task-${shortId(task.id)}.json`, {
      schema: 'omni.task.v1',
      exportedAt: new Date().toISOString(),
      task,
      audit: taskAudit,
    });
    toast.push({ message: t('task.detail.exported'), tone: 'success' });
  };

  return (
    <div className="page page--wide">
      <Button variant="ghost" size="sm" icon="i-chevron-left" onClick={() => store.navigate('tasks')}>
        {t('task.detail.back')}
      </Button>

      <div className="mt-2">
        <SectionHeader
          level={1}
          title={seedLabel(task.title, t)}
          description={task.prompt}
          actions={
            <>
              <Button variant="secondary" icon="i-activity" onClick={() => setReplayOpen(true)}>
                {t('task.replay.open')}
              </Button>
              <Button variant="secondary" icon="i-download" onClick={exportTask}>
                {t('task.detail.export')}
              </Button>
            </>
          }
        />
      </div>

      <div className="task-badges">
        <Badge tone={taskStatusTone(task.status)}>{t(`status.${task.status}`)}</Badge>
        <RiskChip level={task.riskLevel} lang={locale} />
        <ReversibilityTag kind={task.reversibility} lang={locale} />
        {archived ? <Badge tone="outline">{t('tasks.archived')}</Badge> : null}
        <span className="grow" />
        <span className="fs-xs subtle tabular">
          {t('task.detail.stepsCount', { count: task.steps.length })} ·{' '}
          {t('task.detail.stepsDone', { done: executedSteps, total: task.steps.length })}
        </span>
      </div>

      <Card padded className="mt-3">
        <KeyValue
          items={[
            {
              k: t('task.detail.employee'),
              v: (
                <span className="row" style={{ gap: 'var(--sp-2)' }}>
                  <Avatar name={agent?.name ?? '?'} size={24} />
                  <span>{agent?.name ?? t('common.unknown')}</span>
                  {agent ? <span className="fs-xs subtle">{agentRoleLabel(agent, t)}</span> : null}
                </span>
              ),
            },
            {
              k: t('task.detail.created'),
              v: formatDate(task.createdAt, { dateStyle: 'medium', timeStyle: 'short' }),
            },
            {
              k: t('task.detail.updated'),
              v: (
                <span className="row wrap" style={{ gap: 'var(--sp-2)' }}>
                  <span>{formatDate(task.updatedAt, { dateStyle: 'medium', timeStyle: 'short' })}</span>
                  <span className="fs-xs subtle tabular">
                    {`(${formatDuration(task.updatedAt - task.createdAt, locale)})`}
                  </span>
                </span>
              ),
            },
            {
              k: t('task.detail.deadline'),
              v: formatDate(task.timeoutAt, { dateStyle: 'medium', timeStyle: 'short' }),
            },
            {
              k: t('task.detail.id'),
              v: (
                <span className="row" style={{ gap: 'var(--sp-1)' }}>
                  <span className="mono">{task.id}</span>
                  <CopyButton text={task.id} label={t('common.copy')} />
                </span>
              ),
            },
            ...(task.prePauseState
              ? [{ k: t('task.detail.prePauseState'), v: t(`task.prePause.${task.prePauseState}`) }]
              : []),
          ]}
        />
      </Card>

      <Card padded className="mt-3">
        <TaskActions task={task} />
      </Card>

      {awaitingDecision && openApproval ? (
        <div className="mt-3">
          <Alert
            tone="warn"
            title={t('task.detail.awaitingApproval')}
            action={
              <Button
                size="sm"
                variant="secondary"
                icon="i-shield"
                onClick={() => store.navigate('approvals', { id: openApproval.id })}
              >
                {t('task.step.reviewApproval')}
              </Button>
            }
          >
            {t('task.detail.awaitingApprovalBody')}
          </Alert>
        </div>
      ) : null}

      {cancelReason ? (
        <div className="mt-3">
          <Alert tone="warn" title={t('task.detail.cancelReason')}>
            {cancelReason}
            {task.cancelReason ? <span className="mono fs-tag subtle"> · {task.cancelReason}</span> : null}
          </Alert>
        </div>
      ) : null}

      {rollbackReason ? (
        <div className="mt-3">
          <Alert tone="warn" title={t('task.detail.rollbackReason')}>
            {rollbackReason}
            {task.rollbackReason ? <span className="mono fs-tag subtle"> · {task.rollbackReason}</span> : null}
          </Alert>
        </div>
      ) : null}

      {task.compensatedBy ? (
        <div className="mt-3">
          <Alert
            tone="info"
            title={t('task.detail.compensatedBy')}
            action={
              <Button
                size="sm"
                variant="secondary"
                iconRight="i-chevron-right"
                onClick={() => store.navigate('task', { id: task.compensatedBy ?? '' })}
              >
                {t('task.detail.openCompensation')}
              </Button>
            }
          >
            <span className="mono">{task.compensatedBy}</span>
          </Alert>
        </div>
      ) : null}

      <Card padded className="mt-4">
        <div className="task-section__head">
          <div>
            <h2 className="task-section__title">{t('task.detail.steps')}</h2>
            <p className="task-section__desc">{t('task.detail.stepsDesc')}</p>
          </div>
          <span className="fs-xs subtle tabular nowrap">{formatDuration(cumulative, locale)}</span>
        </div>
        {task.hasReversibleSideEffects || task.hasCompensableSideEffects ? (
          <p className="fs-xs subtle mb-3">
            {t('task.detail.sideEffects', {
              rev: reversibleDone,
              comp: compensableDone,
            })}
          </p>
        ) : null}
        <StepTimeline
          task={task}
          approvals={approvals}
          onOpenApproval={(approvalId) => store.navigate('approvals', { id: approvalId })}
        />
      </Card>

      <Card padded className="mt-4">
        <div className="task-section__head">
          <div>
            <h2 className="task-section__title">{t('task.detail.handoff')}</h2>
            <p className="task-section__desc">{t('task.detail.handoffDesc')}</p>
          </div>
          <span className="fs-xs subtle tabular nowrap">{task.handoffChain.length}</span>
        </div>
        <HandoffChain chain={task.handoffChain} />
      </Card>

      <Card padded className="mt-4">
        <div className="task-section__head">
          <div>
            <h2 className="task-section__title">{t('task.detail.audit')}</h2>
            <p className="task-section__desc">{t('task.detail.auditDesc')}</p>
          </div>
          <span className="fs-xs subtle tabular nowrap">{taskAudit.length}</span>
        </div>
        {taskAudit.length === 0 ? (
          <EmptyState icon="i-db" title={t('task.detail.auditEmpty')} />
        ) : (
          <AuditTrace events={taskAudit} />
        )}
      </Card>

      <TaskReplayModal
        task={task}
        audit={taskAudit}
        approvals={approvals}
        open={replayOpen}
        onClose={() => setReplayOpen(false)}
      />
    </div>
  );
}
