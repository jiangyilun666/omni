/**
 * Inbox list — the left column of the approval split view.
 *
 * Each row answers the four questions a reviewer needs *before* opening the
 * detail: how risky, who wants it, what exactly, and how long is left.
 */
import type { Agent, Approval, ApprovalSnapshot, Step, Task } from '../../core/types';
import { useI18n, useT } from '../../core/i18n';
import { Avatar, Badge, Checkbox, RiskChip } from '../../design/ui';
import { Icon } from '../../design/Icon';
import {
  countdownFor,
  isActionable,
  isPinnedApproval,
  isUrgent,
  serviceLabel,
} from './shared';

export interface ApprovalRow {
  approval: Approval;
  agent: Agent | undefined;
  step: Step | undefined;
  task: Task | undefined;
  snapshot: ApprovalSnapshot | undefined;
}

export function ApprovalList({
  rows,
  now,
  selectedId,
  selectedIds,
  onOpen,
  onToggle,
}: {
  rows: ApprovalRow[];
  now: number;
  selectedId: string | null;
  selectedIds: readonly string[];
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
}) {
  const t = useT();
  const { locale } = useI18n();

  return (
    <div className="list appr-list" role="list">
      {rows.map((row) => {
        const { approval, agent, step, snapshot } = row;
        const stepTitle = step ? t(step.titleKey) : t('common.unknown');
        const countdown = countdownFor(now, approval.deadlineAt);
        const urgent = isUrgent(now, approval.deadlineAt);
        const active = approval.id === selectedId;
        const checked = selectedIds.includes(approval.id);
        const pinned = isPinnedApproval(approval);
        return (
          <div
            key={approval.id}
            role="listitem"
            className={[
              'list-row',
              'appr-row',
              active ? 'list-row--active' : '',
              pinned ? 'appr-row--pinned' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <span className={`risk__bar risk__bar--${approval.riskLevel}`} aria-hidden />
            <Checkbox
              checked={checked}
              onChange={() => onToggle(approval.id)}
              disabled={!isActionable(approval)}
              label={
                <span className="sr-only">{t('appr.row.checkbox', { step: stepTitle })}</span>
              }
            />
            <button
              type="button"
              className="appr-row__main"
              onClick={() => onOpen(approval.id)}
              aria-current={active ? 'true' : undefined}
            >
              <span className="appr-row__who">
                <Avatar name={agent?.name ?? t('common.unknown')} size={20} />
                <span className="truncate">{agent?.name ?? t('common.unknown')}</span>
                {approval.status === 'frozen' ? (
                  <Badge
                    tone="warn"
                    title={t('appr.frozen.from', {
                      state: t(`approvalStatus.${approval.frozenFromState ?? 'pending'}`),
                    })}
                  >
                    <Icon name="i-lock" size={11} />
                    {t('approvalStatus.frozen')}
                  </Badge>
                ) : null}
                {approval.status === 'redline' ? (
                  <Badge tone="danger">
                    <Icon name="i-alert" size={11} />
                    {t('approvalStatus.redline')}
                  </Badge>
                ) : null}
                {approval.status === 'reviewing' ? (
                  <Badge tone="accent">{t('approvalStatus.reviewing')}</Badge>
                ) : null}
                {pinned ? (
                  <span className="appr-row__pin" title={t('appr.pinned')}>
                    <Icon name="i-pin" size={11} />
                  </span>
                ) : null}
              </span>
              <span className="appr-row__title truncate">{stepTitle}</span>
              <span className="appr-row__meta">
                <RiskChip level={approval.riskLevel} lang={locale} />
                <span>{step ? serviceLabel(step.service, t) : t('common.unknown')}</span>
                <span aria-hidden>·</span>
                <span className="mono">
                  {snapshot ? t('dryrun.version', { n: snapshot.version }) : t('common.unknown')}
                </span>
                <span className={urgent ? 'appr-countdown appr-countdown--urgent' : 'appr-countdown'}>
                  <Icon name="i-clock" size={11} />
                  {t(countdown.key, countdown.params)}
                </span>
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
