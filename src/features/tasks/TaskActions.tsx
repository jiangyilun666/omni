/**
 * Task action bar.
 *
 * Which controls are *usable* is never decided here: it comes from
 * `availableTaskActions()` + `undoAffordance()` in the task machine. The bar
 * renders the full vocabulary (so the UI never hides what a state can do) and
 * disables the rest with a tooltip that says why.
 */
import { useId, useState } from 'react';
import {
  Alert,
  Button,
  Modal,
  Tooltip,
  useToast,
  type ButtonVariant,
} from '../../design/ui';
import { useT } from '../../core/i18n';
import type { IconId } from '../../design/Icon';
import { useStore } from '../../app/store-context';
import { availableTaskActions, taskMachine, undoAffordance, type TaskAction } from '../../core/machines/task';
import type { Task } from '../../core/types';
import { taskCtx } from './shared';

interface ActionSpec {
  id: TaskAction;
  icon: IconId;
  variant: ButtonVariant;
}

/** Everything the user may attempt; `undo`/`compensate` live in the recovery row. */
const ACTION_SPECS: ActionSpec[] = [
  { id: 'confirm', icon: 'i-check', variant: 'primary' },
  { id: 'reject', icon: 'i-x', variant: 'secondary' },
  { id: 'pause', icon: 'i-pause', variant: 'secondary' },
  { id: 'resume', icon: 'i-chevron-right', variant: 'secondary' },
  { id: 'retry', icon: 'i-rotate', variant: 'secondary' },
  { id: 'cancel', icon: 'i-stop', variant: 'danger-ghost' },
  { id: 'toManual', icon: 'i-user', variant: 'secondary' },
  { id: 'archive', icon: 'i-archive', variant: 'ghost' },
];

export function TaskActions({ task }: { task: Task }) {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const [cancelOpen, setCancelOpen] = useState(false);
  const headingId = useId();

  const ctx = taskCtx(task);
  const available = new Set<TaskAction>(availableTaskActions(task.status, ctx));
  const affordance = undoAffordance(task.status, task.reversibility);
  const statusLabel = t(`status.${task.status}`);

  const blockedReason = (action: TaskAction): string =>
    `${t(`task.action.${action}.help`)} ${t('task.action.blocked', { status: statusLabel })}`;

  const run = (action: TaskAction): void => {
    switch (action) {
      case 'confirm':
        store.confirmTask(task.id);
        break;
      case 'reject':
        store.rejectTask(task.id);
        break;
      case 'pause':
        store.pauseTask(task.id);
        break;
      case 'resume':
        store.resumeTask(task.id);
        break;
      case 'retry':
        store.retryTask(task.id);
        break;
      case 'undo':
        store.undoTask(task.id);
        break;
      case 'compensate':
        store.compensateTask(task.id);
        break;
      case 'toManual':
        store.handoffTaskToManual(task.id);
        break;
      case 'archive':
        store.archiveTask(task.id);
        break;
      case 'cancel':
        setCancelOpen(true);
        return;
      default:
        return;
    }
    toast.push({
      message: t(`task.action.done.${action}`),
      tone: action === 'reject' ? 'warn' : 'success',
    });
  };

  const renderAction = (spec: ActionSpec) => {
    const enabled = available.has(spec.id);
    const button = (
      <Button
        size="sm"
        variant={spec.variant}
        icon={spec.icon}
        disabled={!enabled}
        onClick={() => run(spec.id)}
      >
        {t(`task.action.${spec.id}`)}
      </Button>
    );
    return enabled ? (
      <span key={spec.id}>{button}</span>
    ) : (
      <Tooltip key={spec.id} label={blockedReason(spec.id)}>
        {button}
      </Tooltip>
    );
  };

  const recoveryId: TaskAction | null = affordance === 'undo' ? 'undo' : affordance === 'compensate' ? 'compensate' : null;
  const recoveryEnabled = recoveryId !== null && available.has(recoveryId);

  const cancelResult = taskMachine.send(task.status, 'cancel', ctx);
  const willRollback = cancelResult.ok && cancelResult.to === 'rollingBack';
  const hasIrreversibleStep = task.steps.some((step) => step.reversibility === 'irreversible');

  return (
    <section className="task-actions" aria-labelledby={headingId}>
      <div className="task-actions__head">
        <h2 className="task-actions__title" id={headingId}>
          {t('task.detail.actions')}
        </h2>
        <span className="fs-xs subtle tabular">{statusLabel}</span>
      </div>

      <div className="task-actions__row">{ACTION_SPECS.map(renderAction)}</div>

      {recoveryId !== null || affordance === 'manual' ? (
        <div className="task-actions__recovery">
          <span className="fs-xs subtle fw-500">{t('task.action.recovery')}</span>
          {recoveryId === null ? (
            <Tooltip label={t('task.action.manualOnly.help')}>
              <Button size="sm" variant="secondary" icon="i-user" disabled>
                {t('task.action.manualOnly')}
              </Button>
            </Tooltip>
          ) : recoveryEnabled ? (
            <Button
              size="sm"
              variant="secondary"
              icon={recoveryId === 'undo' ? 'i-undo' : 'i-refresh'}
              onClick={() => run(recoveryId)}
            >
              {t(`task.action.${recoveryId}`)}
            </Button>
          ) : (
            <Tooltip label={blockedReason(recoveryId)}>
              <Button size="sm" variant="secondary" icon={recoveryId === 'undo' ? 'i-undo' : 'i-refresh'} disabled>
                {t(`task.action.${recoveryId}`)}
              </Button>
            </Tooltip>
          )}
        </div>
      ) : null}

      <Modal
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title={t('task.cancel.title')}
        description={statusLabel}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCancelOpen(false)}>
              {t('task.cancel.keep')}
            </Button>
            <Button
              variant="danger"
              icon="i-stop"
              onClick={() => {
                store.cancelTask(task.id, 'user.cancelled');
                setCancelOpen(false);
                toast.push({ message: t('task.action.done.cancel'), tone: 'warn' });
              }}
            >
              {t('task.cancel.confirm')}
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 'var(--sp-3)' }}>
          <p className="fs-sm">
            {willRollback ? t('task.cancel.bodyRollback') : t('task.cancel.bodyPlain')}
          </p>
          <Alert tone={hasIrreversibleStep ? 'danger' : 'info'} icon={hasIrreversibleStep ? 'i-lock' : 'i-undo'}>
            {t('task.cancel.irreversible')}
          </Alert>
        </div>
      </Modal>
    </section>
  );
}
