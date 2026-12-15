import type { Flow } from '../../core/types';
import { useT } from '../../core/i18n';
import { FLOW_FAILURE_THRESHOLD } from '../../core/engine/flows';
import { Icon } from '../../design/Icon';

/**
 * Auto-paused rows must state the cause, not just the status (§6.17):
 * consecutive failures, a revoked permission, or the emergency stop.
 */
export function AutoPauseNotice({ flow, drift, compact }: { flow: Flow; drift: string[]; compact?: boolean }) {
  const t = useT();
  if (flow.status !== 'autoPaused') return null;

  let title = t('flows.autoPausedFailTitle', { streak: flow.failureStreak });
  let body = t('flows.autoPausedFailBody', { threshold: FLOW_FAILURE_THRESHOLD });
  let evidence: string | null = t('flows.failureStreak', {
    streak: flow.failureStreak,
    threshold: FLOW_FAILURE_THRESHOLD,
  });

  if (flow.autoPauseReason === 'permissionRevoked') {
    title = t('flows.autoPausedPermTitle');
    body = t('flows.autoPausedPermBody', { list: drift.length > 0 ? drift.join(', ') : '—' });
    evidence = drift.length > 0 ? drift.join(', ') : null;
  } else if (flow.autoPauseReason === 'estop') {
    title = t('flows.autoPausedEstopTitle');
    body = t('flows.autoPausedEstopBody');
    evidence = null;
  }

  return (
    <div className={`flow-notice${compact ? ' flow-notice--compact' : ''}`} role="status">
      <Icon name="i-alert" size={14} />
      <div className="grow stack" style={{ gap: 2 }}>
        <span className="fw-500 fs-sm">{title}</span>
        <span className="fs-xs">{body}</span>
        {evidence && !compact ? <span className="fs-xs mono">{evidence}</span> : null}
      </div>
    </div>
  );
}
