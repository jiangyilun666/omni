/**
 * Audit integrity card (§7.7).
 *
 * The verdict is the store's own `verifyAuditChain` result — the card never
 * recomputes a second opinion. The anchor root is labelled local-only on
 * purpose: V1 does not push it to an external service yet.
 */
import { useMemo } from 'react';
import { Alert, Badge, Button, Card, useToast } from '../../design/ui';
import { useI18n, useT } from '../../core/i18n';
import { useAppState, useStore } from '../../app/store-context';
import { computeAnchor } from '../../core/security/audit';
import '../tasks/strings';
import './observability.css';

export function AuditIntegrityCard() {
  const t = useT();
  const { formatNumber } = useI18n();
  const store = useStore();
  const toast = useToast();
  const verdict = useAppState((state) => state.auditVerdict);
  const audit = useAppState((state) => state.audit);
  const anchor = useMemo(() => computeAnchor(audit), [audit]);

  const reason = verdict.reason ? t(`obs.integrity.reason.${verdict.reason}`) : t('obs.integrity.unknownError');

  return (
    <Card padded className="mt-4">
      <div className="task-section__head">
        <div>
          <h2 className="task-section__title">{t('obs.integrity.title')}</h2>
          <p className="task-section__desc">{t('obs.integrity.desc')}</p>
        </div>
        <div className="row wrap" style={{ gap: 'var(--sp-2)' }}>
          <Badge tone={verdict.ok ? 'success' : 'danger'}>
            {verdict.ok ? t('obs.integrity.ok') : t('obs.integrity.broken')}
          </Badge>
          <Button
            size="sm"
            variant="secondary"
            icon="i-shield"
            onClick={() => {
              store.reloadAuditVerdict();
              toast.push({ message: t('obs.integrity.reverified'), tone: 'success' });
            }}
          >
            {t('obs.integrity.verify')}
          </Button>
        </div>
      </div>

      {!verdict.ok ? (
        <div className="mb-3">
          <Alert tone="danger" title={t('obs.integrity.errorTitle')}>
            <span>{t('obs.integrity.brokenAt', { seq: verdict.brokenAtSeq ?? '?', reason })} </span>
            <span>{t('obs.integrity.errorDesc', { seq: verdict.brokenAtSeq ?? '?' })}</span>
          </Alert>
        </div>
      ) : null}

      <div className="integrity__grid">
        <div className="integrity__item">
          <span className="integrity__label">{t('obs.integrity.records')}</span>
          <span className="integrity__value tabular">{formatNumber(anchor.count)}</span>
          <span className="fs-xs subtle">{t('obs.integrity.checkedCount', { n: formatNumber(verdict.checked) })}</span>
        </div>
        <div className="integrity__item integrity__item--wide">
          <span className="integrity__label">{t('obs.integrity.anchor')}</span>
          <span className="integrity__value mono truncate" title={anchor.root}>
            {anchor.root}
          </span>
          <span className="fs-xs subtle">{t('obs.integrity.anchorNote')}</span>
        </div>
      </div>
    </Card>
  );
}
