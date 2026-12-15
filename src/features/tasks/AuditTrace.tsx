/**
 * Audit trail for one task.
 *
 * Every field shown is the stored record itself — parameters were masked by
 * `appendAuditEvent` before persistence (§7.7), so this view never has to hide
 * anything at render time. That is the whole point of showing them here.
 */
import { Badge, EmptyState } from '../../design/ui';
import { useI18n, useT } from '../../core/i18n';
import { useStore } from '../../app/store-context';
import type { AuditEvent } from '../../core/types';
import { maskedJson, resultTone } from './shared';
import './tasks.css';
import './strings';

export function AuditTrace({ events }: { events: readonly AuditEvent[] }) {
  const t = useT();
  const { formatDate } = useI18n();
  const store = useStore();

  if (events.length === 0) {
    return <EmptyState icon="i-db" title={t('task.audit.empty')} />;
  }

  const ordered = [...events].sort((a, b) => a.seq - b.seq);

  return (
    <ol className="audit" aria-label={t('task.detail.audit')}>
      {ordered.map((event) => (
        <li className="audit__row" key={event.id}>
          <div className="audit__head">
            <span className="mono subtle nowrap">#{event.seq.toString().padStart(4, '0')}</span>
            <span className="fs-xs subtle nowrap tabular">
              {formatDate(event.ts, { dateStyle: 'short', timeStyle: 'medium' })}
            </span>
            <span className="fs-xs fw-500 truncate">{store.agent(event.agent)?.name ?? event.agent}</span>
            <span className="mono truncate">{event.action}</span>
            <span className="grow" />
            <span className="sr-only">{t('task.audit.result')} </span>
            <Badge tone={resultTone(event.result)}>{t(`task.result.${event.result}`)}</Badge>
          </div>
          <div className="audit__meta">
            <span className="fs-xs subtle">
              {`${t('task.audit.resource')}: `}
              <span className="mono">{event.resource}</span>
            </span>
            <span className="fs-xs subtle">
              {`${t('task.audit.actor')}: ${event.actor === 'you' ? t('common.you') : event.actor}`}
            </span>
            {event.errorCode ? (
              <span className="fs-xs danger-text">
                {`${t('task.audit.errorCode')}: `}
                <span className="mono">{event.errorCode}</span>
                {` · ${t(`error.${event.errorCode}`)}`}
              </span>
            ) : null}
          </div>
          <div className="audit__params">
            <span className="fs-tag subtle">{t('task.audit.params')}</span>
            <pre className="mono audit__json">{maskedJson(event.paramsMasked)}</pre>
          </div>
        </li>
      ))}
    </ol>
  );
}
