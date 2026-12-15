import { useEffect, useState } from 'react';
import type { Flow } from '../../core/types';
import { useT } from '../../core/i18n';
import { FLOW_FAILURE_THRESHOLD } from '../../core/engine/flows';
import { Alert, Button, Checkbox, Modal } from '../../design/ui';
import { AutoPauseNotice } from './FlowStatusNotice';

export interface ResumeFlowModalProps {
  flow: Flow | null;
  drift: string[];
  open: boolean;
  onClose: () => void;
  onResume: () => void;
}

/**
 * Auto-paused flows never resume by themselves (§6.17). The user confirms the
 * concrete cause — failure streak, revoked permission or e-stop — first.
 */
export function ResumeFlowModal({ flow, drift, open, onClose, onResume }: ResumeFlowModalProps) {
  const t = useT();
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    if (open) setConfirmed(false);
  }, [open, flow?.id]);

  if (!flow) return null;

  const lastRun = flow.runs[0];
  const lastRunKey = lastRun
    ? lastRun.result === 'success'
      ? 'flows.runSuccess'
      : lastRun.result === 'failed'
        ? 'flows.runFailed'
        : 'flows.runPaused'
    : null;

  const evidence =
    flow.autoPauseReason === 'failureStreak'
      ? [
          {
            k: t('flows.failureStreakLabel'),
            v: t('flows.failureStreak', { streak: flow.failureStreak, threshold: FLOW_FAILURE_THRESHOLD }),
          },
          { k: t('flows.lastRun'), v: lastRunKey ? t(lastRunKey) : '—' },
        ]
      : flow.autoPauseReason === 'permissionRevoked'
        ? [{ k: t('flows.permissionsSnapshot'), v: drift.length > 0 ? drift.join(', ') : '—' }]
        : [{ k: t('flows.resumeCause'), v: t('flows.autoPausedEstopTitle') }];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('flows.resumeTitle')}
      description={t('flows.resumeDesc')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" icon="i-refresh" disabled={!confirmed} onClick={onResume}>
            {t('flows.resumeConfirm')}
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 'var(--sp-4)' }}>
        <AutoPauseNotice flow={flow} drift={drift} />

        <div>
          <div className="fs-xs subtle mb-1">{t('flows.resumeCause')}</div>
          <dl className="kv">
            {evidence.map((item, index) => (
              <div key={index} style={{ display: 'contents' }}>
                <dt>{item.k}</dt>
                <dd>{item.v}</dd>
              </div>
            ))}
          </dl>
        </div>

        {flow.autoPauseReason === 'estop' ? (
          <Alert tone="warn" icon="i-stop" title={t('flows.autoPausedEstopTitle')}>
            <span className="fs-sm">{t('flows.autoPausedEstopBody')}</span>
          </Alert>
        ) : null}

        <Checkbox checked={confirmed} onChange={setConfirmed} label={t('flows.resumeCheck')} />
      </div>
    </Modal>
  );
}
