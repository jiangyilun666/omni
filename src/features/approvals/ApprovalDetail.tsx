/**
 * Approval detail — the surface where a human actually decides.
 *
 * Safety properties that are structural here, not cosmetic:
 *  - the dry-run snapshot is resolved by id; if it is missing, approving is
 *    disabled instead of silently guessing what the action would do;
 *  - the fingerprint is shown so "the parameters changed"
 *    (`APPR_SNAPSHOT_EXPIRED`) can be explained in place;
 *  - e-stop disables approve everywhere, with the reason spelled out;
 *  - rejecting always collects a reason.
 */
import { useId, useMemo, useState } from 'react';
import { seedLabel } from '../../core/i18n/seed';
import { useAppState, useStore } from '../../app/store-context';
import { useI18n, useT } from '../../core/i18n';
import { clampApprovalTimeout, reminderAt } from '../../core/machines/approval';
import { shortHash } from '../../core/lib/hash';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CopyButton,
  Divider,
  Dropdown,
  EmptyState,
  KeyValue,
  ReversibilityTag,
  RiskChip,
  useToast,
  type MenuItemSpec,
} from '../../design/ui';
import { RejectModal } from './RejectModal';
import type { ApprovalRow } from './ApprovalList';
import {
  approvalStatusKey,
  approvalTone,
  countdownFor,
  describeStoreError,
  formatParamValue,
  isActionable,
  humaniseParamKey,
  paramLabelKey,
  serviceLabel,
  windowHours,
} from './shared';

const DECIDED_STATUSES: readonly string[] = ['approved', 'rejected', 'timedOut', 'redline'];

export function ApprovalDetail({
  row,
  now,
  onDecided,
  onBack,
}: {
  row: ApprovalRow | null;
  now: number;
  onDecided: (id: string, outcome: 'approved' | 'rejected' | 'timedOut') => void;
  onBack: () => void;
}) {
  const t = useT();
  const { locale, formatDate } = useI18n();
  const store = useStore();
  const toast = useToast();
  const dryRunHeadingId = useId();
  const eStop = useAppState((state) => state.eStop);
  const approvalTimeoutMs = useAppState((state) => state.settings.approvalTimeoutMs);

  const [actionError, setActionError] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);

  const snapshot = row?.snapshot;
  const dryRunItems = useMemo(() => {
    if (!snapshot) return [];
    return Object.entries(snapshot.dryRunParams).map(([key, value]) => {
      const labelKey = paramLabelKey(key);
      return {
        k: labelKey ? t(labelKey) : <span title={key}>{humaniseParamKey(key)}</span>,
        v: <span className="mono">{formatParamValue(value, t('common.yes'), t('common.no'))}</span>,
      };
    });
  }, [snapshot, t]);

  if (!row) {
    return (
      <Card padded className="appr-detail">
        <EmptyState
          icon="i-shield"
          title={t('appr.select.none.title')}
          description={t('appr.select.none.body')}
        />
      </Card>
    );
  }

  const approval = row.approval;
  const { agent, step, task } = row;
  const stepTitle = step ? t(step.titleKey) : t('common.unknown');
  const agentName = agent?.name ?? t('common.unknown');
  const actionable = isActionable(approval);
  const decided = DECIDED_STATUSES.includes(approval.status);
  const countdown = countdownFor(now, approval.deadlineAt);
  const timeoutWindow = clampApprovalTimeout(approvalTimeoutMs);
  const remindAt = reminderAt(approval.createdAt, approval.deadlineAt);
  const errorText = actionError ? describeStoreError(actionError, t) : null;
  const missingRefs = !task || !step;
  const missingSnapshot = !snapshot;

  const openTask = () => {
    if (task) store.navigate('task', { id: task.id });
  };

  const approveBlockedReason =
    eStop || approval.status === 'frozen'
      ? t('appr.estop.approveDisabled')
      : !actionable
        ? t('appr.error.terminal')
        : missingSnapshot
          ? t('appr.error.missingSnapshot.title')
          : missingRefs
            ? t('appr.error.missingRef.title')
            : undefined;
  const approveDisabled = Boolean(approveBlockedReason);

  const handleApprove = () => {
    const result = store.approve(approval.id);
    if (result.ok) {
      setActionError(null);
      toast.push({ message: t('appr.toast.approved'), tone: 'success' });
      onDecided(approval.id, 'approved');
      return;
    }
    setActionError(result.error ?? 'unknown');
  };

  const handleSimulate = () => {
    store.expireApproval(approval.id);
    toast.push({ message: t('appr.toast.simulated'), tone: 'warn' });
    onDecided(approval.id, 'timedOut');
  };

  const menuItems: (MenuItemSpec | 'separator')[] = [
    {
      id: 'open-task',
      label: t('appr.action.openTask'),
      icon: 'i-arrow-right',
      disabled: !task,
      onSelect: openTask,
    },
    'separator',
    {
      id: 'simulate-deadline',
      label: t('appr.action.simulate'),
      icon: 'i-clock',
      hint: t('appr.action.simulateHint'),
      disabled: !actionable,
      onSelect: handleSimulate,
    },
  ];

  const decidedTime = formatDate(approval.decidedAt ?? now, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const deadlineText = formatDate(approval.deadlineAt, { dateStyle: 'medium', timeStyle: 'short' });
  const createdText = formatDate(approval.createdAt, { dateStyle: 'medium', timeStyle: 'short' });
  const reminderText = formatDate(remindAt, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <Card padded className="appr-detail">
      <div className="appr-detail__head">
        <div className="grow">
          <div className="appr-tags">
            <RiskChip level={approval.riskLevel} lang={locale} />
            <Badge tone={approvalTone(approval.status)}>{t(approvalStatusKey(approval.status))}</Badge>
            <ReversibilityTag kind={approval.reversibility} lang={locale} />
          </div>
          <div className="appr-detail__title">{stepTitle}</div>
          <div className="appr-detail__who">
            <Avatar name={agentName} size={22} />
            <span className="truncate">{agentName}</span>
            {task ? (
              <>
                <span aria-hidden>·</span>
                <span className="truncate subtle">{seedLabel(task.title, t)}</span>
              </>
            ) : null}
          </div>
        </div>
        <Dropdown
          label={t('appr.action.more')}
          items={menuItems}
          trigger={
            <Button variant="ghost" size="sm" icon="i-more">
              {t('appr.action.more')}
            </Button>
          }
        />
      </div>

      {approval.status === 'frozen' ? (
        <Alert tone="warn" title={t('appr.detail.frozenTitle')}>
          {t('appr.frozen.from', {
            state: t(approvalStatusKey(approval.frozenFromState ?? 'pending')),
          })}
        </Alert>
      ) : null}

      {approval.status === 'redline' ? (
        <Alert tone="danger" title={t('approvalStatus.redline')}>
          {t('appr.redline.note')}
        </Alert>
      ) : null}

      {approval.lastErrorCode === 'APPR_SNAPSHOT_EXPIRED' || actionError === 'APPR_SNAPSHOT_EXPIRED' ? (
        <Alert
          tone="danger"
          title={t('error.APPR_SNAPSHOT_EXPIRED')}
          action={
            task ? (
              <Button size="sm" variant="secondary" onClick={openTask}>
                {t('appr.action.openTask')}
              </Button>
            ) : undefined
          }
        >
          {t('appr.snapshot.body')}
        </Alert>
      ) : null}

      {errorText && actionError !== 'APPR_SNAPSHOT_EXPIRED' ? (
        <Alert tone="danger" title={errorText.title}>
          {errorText.body}
        </Alert>
      ) : null}

      {missingRefs ? (
        <Alert tone="danger" title={t('appr.error.missingRef.title')}>
          {t('appr.error.missingRef.body')} {t('appr.error.recovery')}
        </Alert>
      ) : null}

      {!missingRefs && missingSnapshot ? (
        <Alert tone="danger" title={t('appr.error.missingSnapshot.title')}>
          {t('appr.error.missingSnapshot.body')} {t('appr.error.recovery')}
        </Alert>
      ) : null}

      {decided ? (
        <Alert
          tone={approval.status === 'approved' ? 'success' : 'warn'}
          title={t('appr.decided.title')}
          action={
            <Button size="sm" variant="secondary" onClick={onBack}>
              {t('appr.decided.back')}
            </Button>
          }
        >
          <div>
            {approval.status === 'approved'
              ? t('appr.decided.approved', { time: decidedTime })
              : approval.status === 'rejected'
                ? t('appr.decided.rejected', { time: decidedTime })
                : approval.status === 'timedOut'
                  ? t('appr.decided.timedOut', { time: decidedTime })
                  : t('appr.decided.redline', { time: decidedTime })}
          </div>
          {approval.reason ? (
            <div className="mt-1">
              <span className="subtle">{t('appr.decided.reason')}: </span>
              {approval.reason}
            </div>
          ) : null}
        </Alert>
      ) : null}

      <KeyValue
        items={[
          { k: t('appr.detail.employee'), v: agentName },
          { k: t('appr.detail.step'), v: stepTitle },
          {
            k: t('appr.detail.service'),
            v: step ? serviceLabel(step.service, t) : t('common.unknown'),
          },
          { k: t('appr.detail.created'), v: <span className="tabular">{createdText}</span> },
          {
            k: t('appr.detail.deadline'),
            v: (
              <span className="row wrap" style={{ gap: 'var(--sp-2)' }}>
                <span className="tabular">{deadlineText}</span>
                <span className="subtle fs-xs" title={t('appr.detail.timeLeft')}>
                  {t(countdown.key, countdown.params)}
                </span>
              </span>
            ),
          },
          {
            k: t('appr.detail.deadlinePolicy'),
            v: t('appr.detail.deadlinePolicyValue', { h: windowHours(timeoutWindow) }),
          },
          {
            k: t('appr.detail.reminderAt', { time: reminderText }),
            v: (
              <span className="subtle">
                {t('appr.detail.reminderPolicy')}
                {approval.remindedAt
                  ? ` · ${t('appr.detail.reminderSent', {
                      time: formatDate(approval.remindedAt, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }),
                    })}`
                  : ''}
              </span>
            ),
          },
        ]}
      />

      <Divider />

      <section className="appr-section" aria-labelledby={dryRunHeadingId}>
        <h3 className="appr-subhead" id={dryRunHeadingId}>
          {t('dryrun.title')}
        </h3>
        {missingSnapshot ? (
          <p className="fs-sm subtle">{t('appr.error.missingSnapshot.body')}</p>
        ) : dryRunItems.length === 0 ? (
          <p className="fs-sm subtle">{t('appr.detail.noParams')}</p>
        ) : (
          <KeyValue items={dryRunItems} />
        )}
        <KeyValue
          items={[
            {
              k: t('dryrun.risk'),
              v: <RiskChip level={approval.riskLevel} lang={locale} />,
            },
            {
              k: t('dryrun.reversibility'),
              v: <ReversibilityTag kind={approval.reversibility} lang={locale} />,
            },
            {
              k: t('dryrun.hash'),
              v: snapshot ? (
                <span className="row wrap" style={{ gap: 'var(--sp-2)' }}>
                  <span className="mono tabular" title={snapshot.hash}>
                    {shortHash(snapshot.hash, 12)}
                  </span>
                  <CopyButton text={snapshot.hash} label={t('common.copy')} />
                  <span className="subtle fs-xs">{t('dryrun.version', { n: snapshot.version })}</span>
                </span>
              ) : (
                <span className="subtle">{t('common.unknown')}</span>
              ),
            },
          ]}
        />
      </section>

      {!decided ? (
        <>
          <div className="appr-actions" role="group" aria-label={t('appr.detail.actions')}>
            <Button
              variant="primary"
              icon="i-check"
              disabled={approveDisabled}
              title={approveBlockedReason}
              onClick={handleApprove}
            >
              {t('appr.action.approve')}
            </Button>
            <Button
              variant="danger-ghost"
              icon="i-x"
              disabled={!actionable || eStop}
              title={!actionable || eStop ? approveBlockedReason : undefined}
              onClick={() => setRejectOpen(true)}
            >
              {t('appr.action.reject')}
            </Button>
            <div className="grow" />
            <Button variant="text" icon="i-arrow-right" disabled={!task} onClick={openTask}>
              {t('appr.action.openTask')}
            </Button>
          </div>
          {approveDisabled ? <p className="fs-xs subtle appr-actions__note">{approveBlockedReason}</p> : null}
        </>
      ) : null}

      <RejectModal
        open={rejectOpen}
        title={t('appr.reject.title')}
        description={t('appr.reject.desc')}
        onClose={() => setRejectOpen(false)}
        onSubmit={(reason) => {
          const result = store.reject(approval.id, reason);
          if (result.ok) {
            setActionError(null);
            toast.push({ message: t('appr.toast.rejected'), tone: 'success' });
            onDecided(approval.id, 'rejected');
            return true;
          }
          setActionError(result.error ?? 'unknown');
          return false;
        }}
      />
    </Card>
  );
}
