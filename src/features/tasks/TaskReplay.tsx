/**
 * Timeline replay modal: walks the stored events of one task (created → planned →
 * approvals → steps → outcome) one at a time. Read-only; it never touches state,
 * approvals or connectors. Controls are plain buttons and the current event is
 * announced through an aria-live region.
 */
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Modal, type BadgeTone } from '../../design/ui';
import { Icon, type IconId } from '../../design/Icon';
import { useI18n, useT } from '../../core/i18n';
import { buildTaskReplay, type ReplayKind, type ReplayTone } from '../../core/tasks/timeline';
import type { Approval, AuditEvent, Task } from '../../core/types';
import './tasks.css';
import './strings';

const KIND_ICON: Record<ReplayKind, IconId> = {
  created: 'i-sparkle',
  planned: 'i-task',
  clarified: 'i-help',
  clarifyAnswered: 'i-chat',
  approvalRequested: 'i-shield',
  approved: 'i-check',
  rejected: 'i-x',
  approvalTimeout: 'i-clock',
  blocked: 'i-lock',
  stepStarted: 'i-activity',
  stepFinished: 'i-check',
  stepFailed: 'i-alert',
  cancelled: 'i-stop',
  archived: 'i-archive',
  event: 'i-db',
};

const TONE_TAG: Record<ReplayTone, BadgeTone> = {
  neutral: 'outline',
  accent: 'accent',
  ok: 'success',
  warn: 'warn',
  danger: 'danger',
};

export function TaskReplayModal({
  task,
  audit,
  approvals,
  open,
  onClose,
}: {
  task: Task;
  audit: readonly AuditEvent[];
  approvals: readonly Approval[];
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const { formatDate } = useI18n();
  const events = useMemo(() => buildTaskReplay(task, audit, approvals), [task, audit, approvals]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!open) {
      setPlaying(false);
      return;
    }
    setIndex(0);
    setPlaying(events.length > 1);
  }, [open, events.length]);

  useEffect(() => {
    if (!open || !playing || events.length === 0) return;
    if (index >= events.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => setIndex((current) => Math.min(current + 1, events.length - 1)), 700);
    return () => window.clearTimeout(timer);
  }, [open, playing, index, events.length]);

  const current = events[Math.min(index, Math.max(events.length - 1, 0))];
  const last = events.length - 1;

  return (
    <Modal open={open} onClose={onClose} title={t('task.replay.title')} description={t('task.replay.desc')} size="lg">
      {events.length === 0 || !current ? (
        <p className="replay__empty">{t('task.replay.empty')}</p>
      ) : (
        <div className="replay">
          <div className="replay__bar">
            <span className="replay__count tabular">{t('task.replay.position', { n: index + 1, total: events.length })}</span>
            <div
              className="replay__progress"
              role="progressbar"
              aria-label={t('task.replay.progress')}
              aria-valuemin={1}
              aria-valuemax={events.length}
              aria-valuenow={index + 1}
            >
              <span className="replay__progressFill" style={{ width: `${((index + 1) / events.length) * 100}%` }} />
            </div>
            <div className="replay__controls">
              <Button
                size="sm"
                variant="ghost"
                icon="i-refresh"
                onClick={() => {
                  setIndex(0);
                  setPlaying(events.length > 1);
                }}
              >
                {t('task.replay.restart')}
              </Button>
              <Button
                size="sm"
                variant={playing ? 'secondary' : 'primary'}
                onClick={() => {
                  if (index >= last) {
                    setIndex(0);
                    setPlaying(true);
                  } else {
                    setPlaying((value) => !value);
                  }
                }}
              >
                {playing ? t('task.replay.pause') : t('task.replay.play')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                iconRight="i-chevron-right"
                disabled={index >= last}
                onClick={() => {
                  setPlaying(false);
                  setIndex((value) => Math.min(value + 1, last));
                }}
              >
                {t('task.replay.next')}
              </Button>
            </div>
          </div>

          <div className="replay__now" aria-live="polite">
            <span className={`replay__icon replay__icon--${current.tone}`}>
              <Icon name={KIND_ICON[current.kind]} size={16} />
            </span>
            <div className="grow">
              <div className="replay__nowHead">
                <span className="replay__kind">{t(`task.replay.kind.${current.kind}`)}</span>
                <Badge tone={TONE_TAG[current.tone]}>{t(`task.replay.kind.${current.kind}`)}</Badge>
              </div>
              <div className="replay__meta">
                {current.stepTitleKey ? (
                  <span>{t('task.replay.stepTag', { n: (current.stepIndex ?? 0) + 1, title: t(current.stepTitleKey) })}</span>
                ) : null}
                <span className="tabular">{formatDate(current.at, { timeStyle: 'medium' })}</span>
                {current.detail ? <span className="mono">{current.detail}</span> : null}
              </div>
              {current.errorCode ? (
                <div className="replay__error">
                  <span className="mono">{current.errorCode}</span> · {t(`error.${current.errorCode}`)}
                </div>
              ) : null}
            </div>
          </div>

          <ol className="replay__list" aria-label={t('task.replay.title')}>
            {events.map((event, position) => {
              const state = position === index ? 'current' : position < index ? 'past' : 'future';
              return (
                <li key={event.id} className={`replay__row replay__row--${state}`}>
                  <button
                    type="button"
                    className="replay__rowbtn"
                    aria-current={position === index ? 'step' : undefined}
                    onClick={() => {
                      setPlaying(false);
                      setIndex(position);
                    }}
                  >
                    <span className={`replay__dot replay__dot--${event.tone}`} aria-hidden />
                    <span className="replay__rowkind">{t(`task.replay.kind.${event.kind}`)}</span>
                    {event.stepTitleKey ? (
                      <span className="replay__rowstep">{t('task.replay.stepShort', { n: (event.stepIndex ?? 0) + 1 })}</span>
                    ) : null}
                    <span className="grow" />
                    <span className="replay__time tabular">{formatDate(event.at, { timeStyle: 'medium' })}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </Modal>
  );
}
