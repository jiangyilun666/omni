/**
 * New-rule wizard — four narrow steps (§6.4).
 *
 * The wizard deliberately does not decide what is ruleable: every check is
 * delegated to `validateApprovalRule` / `ruleForbiddenReason` in the policy
 * kernel, and the returned keys are translated by this feature's table. If the
 * kernel changes its mind about a class of action, this screen follows.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import type { ConnectorService } from '../../core/types';
import { useAppState, useStore } from '../../app/store-context';
import { useT } from '../../core/i18n';
import { ACTION_CATALOG, actionDef } from '../../core/policy/risk';
import { validateApprovalRule } from '../../core/policy/kernel';
import {
  Alert,
  Button,
  Field,
  IconButton,
  Input,
  KeyValue,
  Modal,
  Segmented,
  Select,
  useToast,
} from '../../design/ui';
import { Icon } from '../../design/Icon';
import { ruleBlockedReason, ruleErrorTexts, serviceLabel, SERVICES } from './shared';

const DAY_MS = 24 * 60 * 60 * 1000;
const TOTAL_STEPS = 4;

type Lifetime = '7' | '30';

interface ParamRow {
  key: string;
  draft: string;
  values: string[];
}

const emptyParamRow = (): ParamRow => ({ key: '', draft: '', values: [] });

export function CreateRuleWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const store = useStore();
  const toast = useToast();
  const agents = useAppState((state) => state.agents);

  const [step, setStep] = useState(0);
  const [agentId, setAgentId] = useState('');
  const [service, setService] = useState<ConnectorService | ''>('');
  const [action, setAction] = useState('');
  const [params, setParams] = useState<ParamRow[]>([emptyParamRow()]);
  const [lifetime, setLifetime] = useState<Lifetime>('7');

  const employeeFieldId = useId();
  const serviceFieldId = useId();
  const actionFieldId = useId();

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setAgentId('');
    setService('');
    setAction('');
    setParams([emptyParamRow()]);
    setLifetime('7');
  }, [open]);

  const actionsForService = useMemo(
    () =>
      Object.values(ACTION_CATALOG)
        .filter((def) => def.service === service)
        .sort((left, right) => left.id.localeCompare(right.id)),
    [service],
  );

  /** Only services that actually have catalogue actions; the kernel defines them. */
  const servicesWithActions = useMemo(
    () =>
      SERVICES.filter((entry) =>
        Object.values(ACTION_CATALOG).some((def) => def.service === entry),
      ),
    [],
  );

  const forbiddenKey =
    service && action ? ruleBlockedReason(agentId || 'probe', service, action) : null;

  const paramsPattern = params
    .filter((row) => row.key.trim() !== '')
    .map((row) => ({ key: row.key.trim(), allowed: row.values }));

  const expiresAt = useMemo(() => Date.now() + Number(lifetime) * DAY_MS, [lifetime]);

  const validation =
    service && action
      ? validateApprovalRule({ service, action, paramsPattern, expiresAt }, Date.now())
      : null;

  const validationErrors = validation ? ruleErrorTexts(validation.errors) : [];

  const step2Ready = Boolean(service) && Boolean(action) && forbiddenKey === null;
  const step1Ready = agentId !== '';
  const canCreate =
    step1Ready && step2Ready && validation !== null && validation.ok && agents.length > 0;

  const goNext = () => setStep((current) => Math.min(TOTAL_STEPS - 1, current + 1));
  const goBack = () => setStep((current) => Math.max(0, current - 1));

  const updateParam = (index: number, patch: Partial<ParamRow>) => {
    setParams((current) =>
      current.map((row, position) => (position === index ? { ...row, ...patch } : row)),
    );
  };

  const addValue = (index: number) => {
    const row = params[index];
    if (!row) return;
    const value = row.draft.trim();
    if (!value) return;
    setParams((current) =>
      current.map((entry, position) =>
        position === index
          ? {
              ...entry,
              draft: '',
              values: entry.values.includes(value) ? entry.values : [...entry.values, value],
            }
          : entry,
      ),
    );
  };

  const removeValue = (index: number, value: string) => {
    setParams((current) =>
      current.map((entry, position) =>
        position === index
          ? { ...entry, values: entry.values.filter((existing) => existing !== value) }
          : entry,
      ),
    );
  };

  const removeParam = (index: number) => {
    setParams((current) =>
      current.length === 1 ? [emptyParamRow()] : current.filter((_, position) => position !== index),
    );
  };

  const submit = () => {
    if (!canCreate || !service) return;
    const created = store.createRule({
      agentId,
      service,
      action,
      paramsPattern,
      expiresAt,
      enabled: true,
    });
    if (!created.ok) return;
    // `createRule` writes its own audit entry — nothing to record here.
    toast.push({ message: t('rule.toast.created'), tone: 'success' });
    onClose();
  };

  const agentName = agents.find((agent) => agent.id === agentId)?.name ?? '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={t('rule.wizard.title')}
      description={t('rule.wizard.counter', { n: step + 1, total: TOTAL_STEPS })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <div className="grow" />
          {step > 0 ? (
            <Button variant="secondary" icon="i-chevron-left" onClick={goBack}>
              {t('common.back')}
            </Button>
          ) : null}
          {step < TOTAL_STEPS - 1 ? (
            <Button
              variant="primary"
              iconRight="i-chevron-right"
              disabled={(step === 0 && !step1Ready) || (step === 1 && !step2Ready)}
              onClick={goNext}
            >
              {t('common.next')}
            </Button>
          ) : (
            <Button variant="primary" icon="i-check" disabled={!canCreate} onClick={submit}>
              {t('rule.wizard.create')}
            </Button>
          )}
        </>
      }
    >
      <div className="appr-wizard__steps" aria-hidden>
        {Array.from({ length: TOTAL_STEPS }, (_, index) => (
          <span
            key={index}
            className={`appr-wizard__step${index <= step ? ' appr-wizard__step--done' : ''}`}
          />
        ))}
      </div>

      {step === 0 ? (
        <div className="stack" style={{ gap: 'var(--sp-3)' }}>
          <div>
            <div className="appr-subhead">{t('rule.wizard.step1.title')}</div>
            <p className="fs-sm subtle">{t('rule.wizard.step1.desc')}</p>
          </div>
          <Field label={t('rule.wizard.employeeLabel')} htmlFor={employeeFieldId} required>
            <Select
              id={employeeFieldId}
              value={agentId}
              onChange={(event) => setAgentId(event.target.value)}
            >
              <option value="">{t('rule.wizard.choose')}</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </Select>
          </Field>
          {!step1Ready ? <p className="fs-xs subtle">{t('rule.wizard.needEmployee')}</p> : null}
        </div>
      ) : null}

      {step === 1 ? (
        <div className="stack" style={{ gap: 'var(--sp-3)' }}>
          <div>
            <div className="appr-subhead">{t('rule.wizard.step2.title')}</div>
            <p className="fs-sm subtle">{t('rule.wizard.step2.desc')}</p>
          </div>
          <Field label={t('rule.wizard.serviceLabel')} htmlFor={serviceFieldId} required>
            <Select
              id={serviceFieldId}
              value={service}
              onChange={(event) => {
                setService(event.target.value as ConnectorService | '');
                setAction('');
              }}
            >
              <option value="">{t('rule.wizard.choose')}</option>
              {servicesWithActions.map((entry) => (
                <option key={entry} value={entry}>
                  {serviceLabel(entry, t)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('rule.wizard.actionLabel')} htmlFor={actionFieldId} required>
            <Select
              id={actionFieldId}
              value={action}
              disabled={!service}
              onChange={(event) => setAction(event.target.value)}
            >
              <option value="">{t('rule.wizard.choose')}</option>
              {actionsForService.map((def) => (
                <option key={def.id} value={def.id}>
                  {t(def.labelKey)} · {def.id}
                </option>
              ))}
            </Select>
          </Field>
          {forbiddenKey ? (
            <Alert tone="danger" title={t('rule.wizard.blockedTitle')}>
              {t(forbiddenKey)}
            </Alert>
          ) : null}
          <Alert tone="info" title={t('rule.constraint.title')}>
            {t('rule.constraint.body')}
          </Alert>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="stack" style={{ gap: 'var(--sp-3)' }}>
          <div>
            <div className="appr-subhead">{t('rule.wizard.step3.title')}</div>
            <p className="fs-sm subtle">{t('rule.wizard.step3.desc')}</p>
          </div>
          {params.map((row, index) => (
            <div className="appr-param-row" key={index}>
              <Field label={index === 0 ? t('rule.wizard.paramKey') : undefined}>
                <Input
                  value={row.key}
                  placeholder={t('rule.wizard.keyPlaceholder')}
                  aria-label={t('rule.wizard.paramKey')}
                  onChange={(event) => updateParam(index, { key: event.target.value })}
                />
              </Field>
              <Field
                label={index === 0 ? t('rule.wizard.paramValues') : undefined}
                hint={t('rule.regexLikeValue')}
              >
                <div className="appr-param-row__values">
                  <div className="appr-value-chips">
                    {row.values.map((value) => (
                      <span className="appr-value-chip" key={value}>
                        <span className="mono">{value}</span>
                        <button
                          type="button"
                          className="appr-value-chip__remove"
                          aria-label={t('rule.wizard.removeValue', { value })}
                          onClick={() => removeValue(index, value)}
                        >
                          <Icon name="i-x" size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="row" style={{ gap: 'var(--sp-2)' }}>
                    <Input
                      className="grow"
                      value={row.draft}
                      placeholder={t('rule.wizard.valuePlaceholder')}
                      aria-label={t('rule.wizard.paramValues')}
                      onChange={(event) => updateParam(index, { draft: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          addValue(index);
                        }
                      }}
                    />
                    <Button size="sm" variant="secondary" icon="i-plus" onClick={() => addValue(index)}>
                      {t('rule.wizard.addValue')}
                    </Button>
                  </div>
                </div>
              </Field>
              <IconButton
                size="sm"
                tone="danger"
                icon="i-trash"
                label={t('rule.wizard.removeParam', { key: row.key || String(index + 1) })}
                onClick={() => removeParam(index)}
              />
            </div>
          ))}
          <div>
            <Button variant="secondary" size="sm" icon="i-plus" onClick={() => setParams((current) => [...current, emptyParamRow()])}>
              {t('rule.wizard.addParam')}
            </Button>
          </div>
          <p className="fs-xs subtle">{t('rule.wizard.noParamsNote')}</p>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="stack" style={{ gap: 'var(--sp-3)' }}>
          <div>
            <div className="appr-subhead">{t('rule.wizard.step4.title')}</div>
            <p className="fs-sm subtle">{t('rule.wizard.step4.desc')}</p>
          </div>
          <Field label={t('rule.wizard.expiryLabel')}>
            <Segmented<Lifetime>
              ariaLabel={t('rule.wizard.expiryLabel')}
              value={lifetime}
              onChange={setLifetime}
              options={[
                { value: '7', label: t('rule.wizard.days7') },
                { value: '30', label: t('rule.wizard.days30') },
              ]}
            />
          </Field>
          <KeyValue
            items={[
              {
                k: t('rule.col.employee'),
                v: agentName || t('common.unknown'),
              },
              {
                k: t('rule.col.service'),
                v: service ? serviceLabel(service, t) : t('common.unknown'),
              },
              {
                k: t('rule.col.action'),
                v: action ? `${t(actionDef(action).labelKey)} · ${action}` : t('common.unknown'),
              },
              {
                k: t('rule.col.params'),
                v:
                  paramsPattern.length === 0
                    ? t('rule.wizard.summaryNone')
                    : paramsPattern
                        .map((entry) => `${entry.key} ∈ {${entry.allowed.join(', ')}}`)
                        .join(' · '),
              },
              {
                k: t('rule.col.expiry'),
                v: t('rule.wizard.summaryExpiry', { n: Number(lifetime) }),
              },
            ]}
          />
          {!validation || validation.ok ? null : (
            <Alert tone="danger" title={t('rule.wizard.validationTitle')}>
              <ul className="appr-errorlist">
                {validationErrors.map((error, index) => (
                  <li key={`${error.key}-${index}`}>{t(error.key, error.params)}</li>
                ))}
              </ul>
            </Alert>
          )}
          <Alert tone="info" title={t('rule.constraint.title')}>
            {t('rule.constraint.body')}
          </Alert>
        </div>
      ) : null}
    </Modal>
  );
}
