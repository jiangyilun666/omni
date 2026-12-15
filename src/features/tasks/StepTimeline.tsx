/**
 * Step timeline — the vertical trace used by both the task detail page and the
 * Observability "Trace" tab. Inputs/outputs are the persisted step payloads;
 * nothing is recomputed, and awaiting steps link straight to their approval.
 */
import { useState } from 'react';
import { Alert, Badge, Button, RiskChip, ReversibilityTag } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useI18n, useT } from '../../core/i18n';
import type { Approval, Task } from '../../core/types';
import { formatDuration } from '../../lib/format';
import { findApprovalForStep, maskedJson, stepDuration, stepStatusTone } from './shared';
import './tasks.css';
import './strings';

export function StepTimeline({
  task,
  approvals,
  onOpenApproval,
}: {
  task: Task;
  approvals: readonly Approval[];
  onOpenApproval: (approvalId: string) => void;
}) {
  const t = useT();
  const { locale, formatDate } = useI18n();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const steps = [...task.steps].sort((a, b) => a.index - b.index);

  return (
    <ol className="steps">
      {steps.map((step, position) => {
        const approval = findApprovalForStep(approvals, task.id, step.id);
        const approvalOpen =
          approval !== undefined &&
          (approval.status === 'pending' || approval.status === 'reviewing' || approval.status === 'frozen');
        const needsApproval = step.status === 'awaitingApproval' || approvalOpen;
        const open = Boolean(expanded[step.id]);
        const elapsed = stepDuration(step);
        return (
          <li className="step" key={step.id}>
            <div className="step__rail" aria-hidden>
              <span className="step__index tabular">{step.index + 1}</span>
              {position < steps.length - 1 ? <span className="step__line" /> : null}
            </div>
            <div className="step__body">
              <span className="sr-only">{t('task.step.index', { n: step.index + 1 })}</span>
              <div className="step__head">
                <div className="grow">
                  <div className="step__title">{t(step.titleKey)}</div>
                  <div className="step__meta">
                    <span className="mono truncate" title={`${t('task.step.tool')}: ${step.tool}`}>
                      {step.tool}
                    </span>
                    <Badge tone={stepStatusTone(step.status)}>{t(`task.step.status.${step.status}`)}</Badge>
                    <RiskChip level={step.riskLevel} lang={locale} />
                    <ReversibilityTag kind={step.reversibility} lang={locale} />
                    {typeof step.startedAt === 'number' ? (
                      <span className="subtle fs-xs nowrap" title={formatDate(step.startedAt, { timeStyle: 'medium' })}>
                        {formatDate(step.startedAt, { timeStyle: 'medium' })}
                      </span>
                    ) : null}
                    {elapsed !== undefined ? (
                      <span className="subtle fs-xs nowrap tabular">
                        {t('task.step.duration')} {formatDuration(elapsed, locale)}
                      </span>
                    ) : null}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={open ? 'i-chevron-up' : 'i-chevron-down'}
                  aria-expanded={open}
                  onClick={() => setExpanded((prev) => ({ ...prev, [step.id]: !open }))}
                >
                  {open ? t('task.step.collapse') : t('task.step.expand')}
                </Button>
              </div>

              {step.errorCode ? (
                <Alert tone="danger" title={t('task.step.error')}>
                  <span className="mono">{step.errorCode}</span> · {t(`error.${step.errorCode}`)}
                </Alert>
              ) : null}

              {needsApproval ? (
                <div className="step__approval">
                  <Icon name="i-shield" size={15} />
                  <span className="grow fs-sm">
                    {step.status === 'awaitingApproval'
                      ? t('task.step.approvalNeeded')
                      : t('task.step.approvalOpen', {
                          status: t(`approvalStatus.${approval?.status ?? 'pending'}`),
                        })}
                  </span>
                  {approval ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      iconRight="i-chevron-right"
                      onClick={() => onOpenApproval(approval.id)}
                    >
                      {t('task.step.reviewApproval')}
                    </Button>
                  ) : (
                    <span className="fs-xs subtle">{t('task.step.approvalGone')}</span>
                  )}
                </div>
              ) : null}

              {open ? (
                <div className="step__io">
                  <div className="step__ioBlock">
                    <div className="step__ioLabel">{t('task.step.input')}</div>
                    <pre className="mono step__pre">{maskedJson(step.input)}</pre>
                  </div>
                  <div className="step__ioBlock">
                    <div className="step__ioLabel">{t('task.step.output')}</div>
                    {step.output ? (
                      <pre className="mono step__pre">{maskedJson(step.output)}</pre>
                    ) : (
                      <p className="subtle fs-xs">{t('task.step.noOutput')}</p>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
