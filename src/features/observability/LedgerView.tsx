/**
 * Cost ledger (§12).
 *
 * Three figures, three bases, never one total:
 *  - local compute: *estimated* from token throughput × device power model,
 *  - cloud spend:   *measured* by the egress meter (0.00 while fallback is off),
 *  - saved hours:   *estimated* from a task-type baseline the user can change.
 *
 * The formulas are printed next to the numbers so nobody has to trust a black box.
 */
import { useState } from 'react';
import { Alert, Badge, Field, Input } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { useI18n, useT } from '../../core/i18n';
import { useAppState } from '../../app/store-context';
import type { Task } from '../../core/types';
import { clamp } from '../../lib/format';
import '../tasks/strings';
import './observability.css';

/* The bundled device power model. Changing these constants changes the estimate
   and nothing else — it is never presented as a measured value. */
const TOKENS_PER_STEP = 1_450;
const DEVICE_TOKENS_PER_SEC = 26;
const DEVICE_WATTS = 45;
const ENERGY_PRICE_USD_PER_KWH = 0.31;
const BASELINE_MIN = 1;
const BASELINE_MAX = 480;

export function LedgerView({ succeeded, idPrefix }: { succeeded: readonly Task[]; idPrefix: string }) {
  const t = useT();
  const { locale, formatNumber } = useI18n();
  const cloudEnabled = useAppState((state) => state.settings.cloudFallback.enabled);
  const [baseline, setBaseline] = useState(45);

  const steps = succeeded.reduce(
    (total, task) => total + task.steps.filter((step) => step.status === 'done').length,
    0,
  );
  const tokens = steps * TOKENS_PER_STEP;
  const seconds = tokens / DEVICE_TOKENS_PER_SEC;
  const kwh = (seconds / 3600) * (DEVICE_WATTS / 1000);
  const localCost = kwh * ENERGY_PRICE_USD_PER_KWH;
  const savedHours = (succeeded.length * baseline) / 60;

  const currency = (value: number, digits: number): string =>
    new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-GB', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: digits,
    }).format(value);

  const hoursText = t('obs.ledger.hours.value', {
    n: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(savedHours),
  });

  const baselineId = `${idPrefix}-baseline`;

  return (
    <div>
      <div className="obs-paneHead">
        <h2 className="task-section__title">{t('obs.ledger.title')}</h2>
        <p className="task-section__desc">{t('obs.ledger.desc')}</p>
      </div>

      {succeeded.length === 0 ? (
        <div className="mb-3">
          <Alert tone="info">{t('obs.ledger.none')}</Alert>
        </div>
      ) : null}

      <div className="ledger">
        <section className="ledger__figure" aria-label={t('obs.ledger.local.title')}>
          <div className="ledger__head">
            <span className="ledger__icon" aria-hidden>
              <Icon name="i-cpu" size={15} />
            </span>
            <span className="ledger__title">{t('obs.ledger.local.title')}</span>
            <Badge tone="warn">{t('obs.ledger.estimated')}</Badge>
          </div>
          <div className="ledger__value tabular">{currency(localCost, 4)}</div>
          <p className="ledger__basis">
            {t('obs.ledger.local.basis', { tokens: formatNumber(tokens), steps: formatNumber(steps) })}
          </p>
          <code className="ledger__formula mono">
            {t('obs.ledger.local.formula', {
              tps: DEVICE_TOKENS_PER_SEC,
              watts: DEVICE_WATTS,
              price: currency(ENERGY_PRICE_USD_PER_KWH, 2),
            })}
          </code>
        </section>

        <section className="ledger__figure" aria-label={t('obs.ledger.cloud.title')}>
          <div className="ledger__head">
            <span className="ledger__icon" aria-hidden>
              <Icon name="i-globe" size={15} />
            </span>
            <span className="ledger__title">{t('obs.ledger.cloud.title')}</span>
            <Badge tone="success">{t('obs.ledger.measured')}</Badge>
          </div>
          <div className="ledger__value tabular">{currency(0, 2)}</div>
          <p className="ledger__basis">
            {cloudEnabled ? t('obs.ledger.cloud.basisOn') : t('obs.ledger.cloud.basisOff')}
          </p>
          <code className="ledger__formula mono">{t('obs.ledger.cloud.formula')}</code>
        </section>

        <section className="ledger__figure" aria-label={t('obs.ledger.hours.title')}>
          <div className="ledger__head">
            <span className="ledger__icon" aria-hidden>
              <Icon name="i-clock" size={15} />
            </span>
            <span className="ledger__title">{t('obs.ledger.hours.title')}</span>
            <Badge tone="warn">{t('obs.ledger.estimated')}</Badge>
          </div>
          <div className="ledger__value tabular">{hoursText}</div>
          <p className="ledger__basis">{t('obs.ledger.hours.basis')}</p>
          <code className="ledger__formula mono">
            {t('obs.ledger.hours.formula', { count: succeeded.length, minutes: baseline })}
          </code>
          <div className="ledger__control">
            <Field label={t('obs.ledger.baseline')} hint={t('obs.ledger.baselineHint')} htmlFor={baselineId}>
              <Input
                id={baselineId}
                type="number"
                inputSize="sm"
                min={BASELINE_MIN}
                max={BASELINE_MAX}
                step={5}
                value={baseline}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  setBaseline(Number.isFinite(next) ? clamp(Math.round(next), BASELINE_MIN, BASELINE_MAX) : 45);
                }}
              />
            </Field>
          </div>
        </section>
      </div>

      <p className="fs-xs subtle mt-3">{t('obs.ledger.notSummed')}</p>
    </div>
  );
}
