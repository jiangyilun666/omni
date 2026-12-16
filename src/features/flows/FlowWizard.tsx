import { useEffect, useState } from 'react';
import type { Agent, ConnectorService, Flow, FlowStep } from '../../core/types';
import { useI18n, useT } from '../../core/i18n';
import { useStore } from '../../app/store-context';
import { Alert, Badge, Button, Field, Input, Modal, Select, Segmented, Spinner, useToast } from '../../design/ui';
import { Icon } from '../../design/Icon';
import { CRON_PRESETS, describeCron, parseCron } from '../../core/engine/cron';
import { evaluateCondition } from '../../core/engine/flows';
import {
  CONNECTORS,
  FLOW_INTENTS,
  SAMPLE_METRICS,
  actionKindLabel,
  actionProblem,
  actionSummary,
  actionValid,
  connectorLabel,
  cronSummary,
  intentLabel,
  newFlowStep,
  presetForCron,
  upcomingRuns,
} from './flow-utils';
import { FLOW_TEMPLATE_IDS, buildFlowTemplateDraft, type FlowTemplateId } from './templates';

type TriggerKind = 'schedule' | 'condition';
type DryRunPhase = 'idle' | 'running' | 'done';

const STEP_KEYS = [
  'flows.stepTrigger',
  'flows.stepActions',
  'flows.stepPermissions',
  'flows.stepDryRun',
  'flows.stepReview',
] as const;

const TOTAL_STEPS = STEP_KEYS.length;

export interface FlowWizardProps {
  open: boolean;
  agents: Agent[];
  snapshot: string[];
  /** When set, the wizard edits this flow instead of creating a new one. */
  editing?: Flow | null;
  onClose: () => void;
  onCreated: (flowId: string) => void;
}

function initialActions(agents: Agent[]): FlowStep[] {
  return [
    {
      id: 'draft-action-0',
      kind: 'dispatchAgent',
      agentId: agents[0]?.id,
      intentId: 'triageInbox',
      params: {},
    },
  ];
}

function cloneParams(params: Record<string, unknown>): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(JSON.stringify(params ?? {}));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Fresh copies of a flow's actions so cancelling the wizard never touches the store's flow. */
function editingActions(flow: Flow): FlowStep[] {
  return flow.actions.map((action) => ({ ...action, params: cloneParams(action.params) }));
}

/** Raw JSON drafts for connector actions so existing params show up in the JSON field. */
function paramsDraftsFor(actions: FlowStep[]): Record<string, string> {
  const drafts: Record<string, string> = {};
  for (const action of actions) {
    if (action.kind !== 'connectorAction') continue;
    try {
      drafts[action.id] = JSON.stringify(action.params ?? {});
    } catch {
      drafts[action.id] = '{}';
    }
  }
  return drafts;
}

export function FlowWizard({ open, agents, snapshot, editing = null, onClose, onCreated }: FlowWizardProps) {
  const t = useT();
  const { formatDate } = useI18n();
  const store = useStore();
  const toast = useToast();

  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [triggerKind, setTriggerKind] = useState<TriggerKind>('schedule');
  const [presetId, setPresetId] = useState<string>(CRON_PRESETS[2]?.id ?? 'weekdays9');
  const [cronMode, setCronMode] = useState<'preset' | 'custom'>('preset');
  const [customCron, setCustomCron] = useState('0 9 * * 1-5');
  const [condition, setCondition] = useState('pending_approvals >= 1');
  const [connector, setConnector] = useState<ConnectorService>('gmail');
  const [actions, setActions] = useState<FlowStep[]>(() => initialActions(agents));
  /** Raw JSON text per connectorAction, so a half-typed object is not lost or treated as valid. */
  const [paramsText, setParamsText] = useState<Record<string, string>>({});
  const [dryRun, setDryRun] = useState<DryRunPhase>('idle');

  const editingId = editing?.id ?? null;

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setDryRun('idle');
    if (editing) {
      // Edit mode: every field starts from the stored flow.
      setName(editing.name);
      if (editing.trigger.kind === 'schedule') {
        const cron = editing.trigger.cron;
        const presetMatch = presetForCron(cron);
        setTriggerKind('schedule');
        setPresetId(presetMatch?.id ?? CRON_PRESETS[2]?.id ?? 'weekdays9');
        setCronMode(presetMatch ? 'preset' : 'custom');
        setCustomCron(cron);
        setCondition('pending_approvals >= 1');
        setConnector('gmail');
      } else {
        setTriggerKind('condition');
        setPresetId(CRON_PRESETS[2]?.id ?? 'weekdays9');
        setCronMode('preset');
        setCustomCron('0 9 * * 1-5');
        setCondition(editing.trigger.expression);
        setConnector(editing.trigger.connector);
      }
      const cloned = editingActions(editing);
      setActions(cloned);
      setParamsText(paramsDraftsFor(cloned));
    } else {
      // Create mode: start from the same blank draft as before.
      setName('');
      setTriggerKind('schedule');
      setPresetId(CRON_PRESETS[2]?.id ?? 'weekdays9');
      setCronMode('preset');
      setCustomCron('0 9 * * 1-5');
      setCondition('pending_approvals >= 1');
      setConnector('gmail');
      setActions(initialActions(agents));
      setParamsText({});
    }
    // Reset when the modal opens or switches between create/edit (or between flows);
    // employee changes while open are fine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingId]);

  const preset = CRON_PRESETS.find((entry) => entry.id === presetId) ?? CRON_PRESETS[2];
  const effectiveCron = cronMode === 'preset' ? preset?.expression ?? '' : customCron;
  const cronValid = parseCron(effectiveCron) !== null;
  const conditionPreview = evaluateCondition(condition, SAMPLE_METRICS);

  // Any change to the trigger or actions invalidates a previous dry run.
  useEffect(() => {
    setDryRun((current) => (current === 'idle' ? current : 'idle'));
  }, [actions, triggerKind, effectiveCron, condition, connector]);

  const paramsInvalid = (action: FlowStep): boolean => {
    if (action.kind !== 'connectorAction') return false;
    const raw = paramsText[action.id];
    if (raw === undefined) return false;
    try {
      const parsed: unknown = JSON.parse(raw);
      return !(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed));
    } catch {
      return true;
    }
  };
  const actionProblems = actions.filter((action) => actionProblem(action, agents));
  const actionsValid = actions.length > 0 && actions.every(actionValid) && actions.every((action) => !paramsInvalid(action));
  const dryRunProblems = actions.filter((action) => actionProblem(action, agents) || paramsInvalid(action));
  const triggerValid = triggerKind === 'schedule' ? cronValid : conditionPreview.supported;
  const canAdvance =
    step === 1
      ? name.trim().length > 0 && triggerValid
      : step === 2
        ? actionsValid && actionProblems.length === 0
        : step === 4
          ? dryRun === 'done' && dryRunProblems.length === 0
          : true;

  const updateAction = (id: string, patch: Partial<FlowStep>) => {
    setActions((current) => current.map((action) => (action.id === id ? { ...action, ...patch } : action)));
  };

  const setConnectorParams = (id: string, raw: string) => {
    setParamsText((current) => ({ ...current, [id]: raw }));
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        updateParams(id, parsed as Record<string, unknown>);
      }
    } catch {
      // Keep the last valid params on the action; paramsInvalid() blocks progression.
    }
  };

  const updateParams = (id: string, params: Record<string, unknown>) => {
    setActions((current) => current.map((action) => (action.id === id ? { ...action, params } : action)));
  };

  const runDryRun = () => {
    setDryRun('running');
    window.setTimeout(() => setDryRun('done'), 900);
  };

  const applyTemplate = (templateId: FlowTemplateId) => {
    const draft = buildFlowTemplateDraft(templateId, (key, params) => t(key, params), agents);
    if (!draft) return;
    setName(draft.name);
    setTriggerKind(draft.trigger.kind);
    if (draft.trigger.kind === 'schedule') {
      const cron = draft.trigger.cron;
      const presetMatch = presetForCron(cron);
      setPresetId(presetMatch?.id ?? CRON_PRESETS[2]?.id ?? 'weekdays9');
      setCronMode(presetMatch ? 'preset' : 'custom');
      setCustomCron(cron);
    } else {
      setCondition(draft.trigger.expression);
      setConnector(draft.trigger.connector);
      setPresetId(CRON_PRESETS[2]?.id ?? 'weekdays9');
      setCronMode('preset');
      setCustomCron('0 9 * * 1-5');
    }
    setActions(draft.actions);
    setParamsText({});
    setStep(1);
  };

  const finish = () => {
    if (actions.some(paramsInvalid) || actionProblems.length > 0) return;
    const trigger: Flow['trigger'] =
      triggerKind === 'schedule'
        ? { kind: 'schedule', cron: effectiveCron.trim() }
        : { kind: 'condition', expression: condition.trim(), connector };
    if (editing) {
      // Editing never enables: the store keeps the flow as a disabled draft so the
      // new trigger and actions can be reviewed before anything fires.
      const updated = store.updateFlow(editing.id, {
        name: name.trim(),
        trigger,
        actions,
        permissionSnapshot: snapshot,
      });
      if (!updated) {
        toast.push({ message: t('flows.updateFailed'), tone: 'danger' });
        return;
      }
      toast.push({ message: t('flows.updated'), tone: 'success' });
      onCreated(editing.id);
      onClose();
      return;
    }
    const id = store.createFlow({
      name: name.trim(),
      trigger,
      actions,
      permissionInherit: 'user',
      permissionSnapshot: snapshot,
      retryPolicy: { attempts: 2, intervalMinutes: 10 },
    });
    store.setFlowStatus(id, 'enable');
    toast.push({ message: t('flows.created', { name: name.trim() }), tone: 'success' });
    onCreated(id);
    onClose();
  };

  const stepper = (
    <ol className="flow-stepper">
      {STEP_KEYS.map((key, index) => {
        const number = index + 1;
        const state = number < step ? 'done' : number === step ? 'current' : 'todo';
        return (
          <li
            key={key}
            className={`flow-stepper__item flow-stepper__item--${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span className="flow-stepper__num" aria-hidden>
              {state === 'done' ? <Icon name="i-check" size={12} /> : number}
            </span>
            <span className="flow-stepper__label">{t(key)}</span>
          </li>
        );
      })}
    </ol>
  );

  const triggerBlock =
    triggerKind === 'schedule' ? (
      <div className="stack" style={{ gap: 'var(--sp-3)' }}>
        <Field label={t('flows.preset')} htmlFor="flow-cron-preset">
          <Select
            id="flow-cron-preset"
            value={cronMode === 'custom' ? 'custom' : presetId}
            onChange={(event) => {
              if (event.target.value === 'custom') {
                setCronMode('custom');
                return;
              }
              setCronMode('preset');
              setPresetId(event.target.value);
            }}
          >
            {CRON_PRESETS.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {t(entry.labelKey)}
              </option>
            ))}
            <option value="custom">{t('flows.custom')}</option>
          </Select>
        </Field>

        {cronMode === 'custom' ? (
          <Field
            label={t('flows.cronExpr')}
            htmlFor="flow-cron-custom"
            error={cronValid ? undefined : t('flows.cronInvalid')}
          >
            <Input
              id="flow-cron-custom"
              className="mono"
              value={customCron}
              onChange={(event) => setCustomCron(event.target.value)}
              placeholder="0 9 * * 1-5"
              aria-invalid={cronValid ? undefined : true}
            />
          </Field>
        ) : null}

        {cronValid ? (
          <div className="flow-preview">
            <div className="row row-gap-2 wrap">
              <Badge tone="success">
                <Icon name="i-check" size={11} />
                {cronSummary(effectiveCron, t)}
              </Badge>
              <span className="mono fs-xs subtle">{effectiveCron}</span>
            </div>
            <div className="fs-xs muted">{describeCron(effectiveCron)}</div>
            <div className="fs-xs subtle">{t('flows.nextRuns')}</div>
            <ul className="flow-run-preview">
              {upcomingRuns(effectiveCron, new Date()).map((date) => (
                <li key={date.getTime()} className="fs-xs">
                  {formatDate(date, { dateStyle: 'medium', timeStyle: 'short' })}
                </li>
              ))}
              {upcomingRuns(effectiveCron, new Date()).length === 0 ? (
                <li className="fs-xs muted">{t('flows.noNextRun')}</li>
              ) : null}
            </ul>
          </div>
        ) : (
          <Alert tone="warn" icon="i-alert">
            <span className="fs-sm">{t('flows.cronInvalid')}</span>
          </Alert>
        )}
      </div>
    ) : (
      <div className="stack" style={{ gap: 'var(--sp-3)' }}>
        <Field label={t('flows.conditionExpr')} htmlFor="flow-condition" hint={t('flows.conditionHelp')}>
          <Input
            id="flow-condition"
            className="mono"
            value={condition}
            onChange={(event) => setCondition(event.target.value)}
            placeholder="pending_approvals >= 1"
            aria-invalid={conditionPreview.supported ? undefined : true}
          />
        </Field>
        <Field label={t('flows.connectorLabel')} htmlFor="flow-condition-connector">
          <Select
            id="flow-condition-connector"
            value={connector}
            onChange={(event) => setConnector(event.target.value as ConnectorService)}
          >
            {CONNECTORS.map((service) => (
              <option key={service} value={service}>
                {connectorLabel(service, t)}
              </option>
            ))}
          </Select>
        </Field>

        <div className="flow-preview">
          <div className="row row-gap-2 wrap">
            {conditionPreview.supported ? (
              conditionPreview.value === undefined ? (
                <Badge tone="warn">
                  <Icon name="i-help" size={11} />
                  {t('flows.conditionMissing')}
                </Badge>
              ) : (
                <Badge tone={conditionPreview.ok ? 'success' : 'neutral'}>
                  <Icon name={conditionPreview.ok ? 'i-zap' : 'i-minus'} size={11} />
                  {conditionPreview.ok ? t('flows.conditionHolds') : t('flows.conditionNotHolds')}
                </Badge>
              )
            ) : (
              <Badge tone="danger">
                <Icon name="i-alert" size={11} />
                {t('flows.conditionUnsupported')}
              </Badge>
            )}
            {conditionPreview.value !== undefined ? (
              <span className="fs-xs mono subtle">{t('flows.conditionValue', { value: conditionPreview.value })}</span>
            ) : null}
          </div>
          <div className="fs-xs subtle">{t('flows.sampleMetrics')}</div>
          <div className="row wrap row-gap-2">
            {Object.entries(SAMPLE_METRICS).map(([metric, value]) => (
              <span key={metric} className="flow-metric mono">
                {metric} = {value}
              </span>
            ))}
          </div>
          <div className="fs-xs subtle">{t('flows.conditionSampleNote')}</div>
        </div>
      </div>
    );

  const actionsBlock = (
    <div className="stack" style={{ gap: 'var(--sp-3)' }}>
      {actions.map((action, index) => (
        <div key={action.id} className="flow-action-edit">
          <div className="flow-action-edit__head">
            <Badge tone="neutral">{actionKindLabel(action.kind, t)}</Badge>
            <span className="grow" />
            <Button
              size="sm"
              variant="danger-ghost"
              icon="i-trash"
              aria-label={t('flows.removeAction', { n: index + 1 })}
              onClick={() => setActions((current) => current.filter((entry) => entry.id !== action.id))}
            >
              {t('common.remove')}
            </Button>
          </div>

          <div className="flow-action-edit__grid">
            <Field label={t('flows.actionKind')} htmlFor={`flow-action-kind-${action.id}`}>
              <Select
                id={`flow-action-kind-${action.id}`}
                value={action.kind}
                onChange={(event) => {
                  const kind = event.target.value as FlowStep['kind'];
                  if (kind === 'dispatchAgent') {
                    setParamsText((current) => {
                      const { [action.id]: _removed, ...rest } = current;
                      return rest;
                    });
                    updateAction(action.id, {
                      kind,
                      agentId: action.agentId ?? agents[0]?.id,
                      intentId: action.intentId ?? 'triageInbox',
                      params: {},
                    });
                  } else if (kind === 'connectorAction') {
                    setParamsText((current) => {
                      const { [action.id]: _removed, ...rest } = current;
                      return rest;
                    });
                    updateAction(action.id, {
                      kind,
                      agentId: action.agentId ?? agents[0]?.id,
                      connector: action.connector ?? 'github',
                      action: action.action ?? '',
                      params: {},
                    });
                  } else {
                    setParamsText((current) => {
                      const { [action.id]: _removed, ...rest } = current;
                      return rest;
                    });
                    updateAction(action.id, { kind, params: {} });
                  }
                }}
              >
                <option value="dispatchAgent">{t('flows.actionDispatch')}</option>
                <option value="notify">{t('flows.actionNotify')}</option>
                <option value="connectorAction">{t('flows.actionConnector')}</option>
              </Select>
            </Field>

            {action.kind === 'dispatchAgent' ? (
              <>
                <Field label={t('flows.agentLabel')} htmlFor={`flow-action-agent-${action.id}`}>
                  <Select
                    id={`flow-action-agent-${action.id}`}
                    value={action.agentId ?? ''}
                    onChange={(event) => updateAction(action.id, { agentId: event.target.value || undefined })}
                  >
                    <option value="">—</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t('flows.intentLabel')} htmlFor={`flow-action-intent-${action.id}`}>
                  <Select
                    id={`flow-action-intent-${action.id}`}
                    value={action.intentId ?? 'generic'}
                    onChange={(event) => updateAction(action.id, { intentId: event.target.value })}
                  >
                    {FLOW_INTENTS.map((intentId) => (
                      <option key={intentId} value={intentId}>
                        {intentLabel(intentId, t)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </>
            ) : action.kind === 'notify' ? (
              <Field label={t('flows.notifyTitleLabel')} htmlFor={`flow-action-notify-${action.id}`}>
                <Input
                  id={`flow-action-notify-${action.id}`}
                  value={typeof action.params.title === 'string' ? action.params.title : ''}
                  onChange={(event) => updateParams(action.id, { ...action.params, title: event.target.value })}
                  placeholder={t('flows.notifyTitlePlaceholder')}
                />
              </Field>
            ) : (
              <>
                <Field label={t('flows.agentLabel')} htmlFor={`flow-action-agent-${action.id}`}>
                  <Select
                    id={`flow-action-agent-${action.id}`}
                    value={action.agentId ?? ''}
                    onChange={(event) => updateAction(action.id, { agentId: event.target.value || undefined })}
                  >
                    <option value="">—</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t('flows.connectorLabel')} htmlFor={`flow-action-connector-${action.id}`}>
                  <Select
                    id={`flow-action-connector-${action.id}`}
                    value={action.connector ?? 'github'}
                    onChange={(event) => updateAction(action.id, { connector: event.target.value as ConnectorService })}
                  >
                    {CONNECTORS.map((service) => (
                      <option key={service} value={service}>
                        {connectorLabel(service, t)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t('flows.connectorActionLabel')} htmlFor={`flow-action-op-${action.id}`}>
                  <Input
                    id={`flow-action-op-${action.id}`}
                    className="mono"
                    value={action.action ?? ''}
                    onChange={(event) => updateAction(action.id, { action: event.target.value })}
                    placeholder={t('flows.connectorActionPlaceholder')}
                  />
                </Field>
                <Field
                  label={t('flows.connectorParamsLabel')}
                  htmlFor={`flow-action-params-${action.id}`}
                  error={paramsInvalid(action) ? t('flows.connectorParamsInvalid') : undefined}
                >
                  <Input
                    id={`flow-action-params-${action.id}`}
                    className="mono"
                    value={paramsText[action.id] ?? JSON.stringify(action.params ?? {})}
                    onChange={(event) => setConnectorParams(action.id, event.target.value)}
                    placeholder={t('flows.connectorParamsPlaceholder')}
                    aria-invalid={paramsInvalid(action) ? true : undefined}
                  />
                </Field>
              </>
            )}
          </div>

          {!actionValid(action) ? (
            <div className="fs-xs warn-text row row-gap-1">
              <Icon name="i-alert" size={12} />
              {t('flows.actionsInvalid')}
            </div>
          ) : null}
        </div>
      ))}

      {actions.length === 0 ? <p className="fs-sm muted">{t('flows.actionsRequired')}</p> : null}

      <div>
        <Button
          size="sm"
          variant="secondary"
          icon="i-plus"
          onClick={() => setActions((current) => [...current, newFlowStep(current.length, agents[0]?.id)])}
        >
          {t('flows.addAction')}
        </Button>
      </div>
    </div>
  );

  const permissionsBlock = (
    <div className="stack" style={{ gap: 'var(--sp-3)' }}>
      <Alert tone="info" icon="i-lock" title={t('flows.permissionsInherited')}>
        <span className="fs-sm">{t('flows.permissionsExplain')}</span>
      </Alert>
      <div className="row row-gap-2">
        <Badge tone="neutral">
          <Icon name="i-lock" size={11} />
          {t('flows.readOnly')}
        </Badge>
        <span className="fs-xs subtle">
          {t('flows.permissionsCreator')}: {t('common.you')}
        </span>
      </div>
      {snapshot.length === 0 ? (
        <p className="fs-sm muted">{t('flows.permissionsEmpty')}</p>
      ) : (
        <ul className="flow-perm-chips">
          {snapshot.map((permission) => (
            <li key={permission} className="flow-perm-chip">
              <Icon name="i-key" size={12} />
              <span className="mono">{permission}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const dryRunBlock = (
    <div className="stack" style={{ gap: 'var(--sp-3)' }}>
      <Alert tone="info" icon="i-eye" title={t('flows.dryRunTitle')}>
        <span className="fs-sm">{t('flows.dryRunNoSideEffects')}</span>
      </Alert>

      <div className="flow-dryrun__trigger">
        <span className="fs-xs subtle">{t('flows.dryRunTrigger')}</span>
        <div className="row row-gap-2 wrap">
          <Badge tone="neutral">{triggerKind === 'schedule' ? t('flows.triggerSchedule') : t('flows.triggerCondition')}</Badge>
          <span className="mono fs-xs">
            {triggerKind === 'schedule' ? effectiveCron : condition}
          </span>
        </div>
      </div>

      <div>
        <div className="fs-xs subtle mb-1">{t('flows.dryRunWouldFire')}</div>
        <ul className="flow-action-list">
          {actions.map((action) => {
            const problem = actionProblem(action, agents);
            return (
              <li key={action.id} className={`flow-action${problem ? ' flow-action--problem' : ''}`}>
                <span className="flow-action__icon" aria-hidden>
                  <Icon name={problem ? 'i-alert' : 'i-check'} size={15} />
                </span>
                <div className="grow">
                  <div className="fw-500 fs-sm">{actionKindLabel(action.kind, t)}</div>
                  <div className="fs-sm muted">{actionSummary(action, agents, t)}</div>
                  {problem ? <div className="fs-xs warn-text">{t('flows.dryRunProblem')}</div> : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="row row-gap-2 wrap">
        <Button
          variant="secondary"
          icon="i-eye"
          loading={dryRun === 'running'}
          disabled={dryRun === 'running'}
          onClick={runDryRun}
        >
          {dryRun === 'running' ? t('flows.dryRunRunning') : t('flows.dryRunRun')}
        </Button>
        {dryRun === 'running' ? <Spinner size={14} /> : null}
        {dryRun === 'done' ? (
          <Badge tone={dryRunProblems.length === 0 ? 'success' : 'danger'}>
            <Icon name={dryRunProblems.length === 0 ? 'i-check' : 'i-alert'} size={11} />
            {t('flows.dryRunDone')}
          </Badge>
        ) : (
          <span className="fs-xs subtle">{t('flows.dryRunRequired')}</span>
        )}
      </div>

      {dryRun === 'done' && dryRunProblems.length > 0 ? (
        <Alert tone="danger" icon="i-alert" title={t('flows.dryRunProblem')}>
          <span className="fs-sm">{t('flows.actionsInvalid')}</span>
        </Alert>
      ) : null}
    </div>
  );

  const reviewBlock = (
    <div className="stack" style={{ gap: 'var(--sp-4)' }}>
      <Field label={t('flows.name')} htmlFor="flow-review-name" error={name.trim() ? undefined : t('flows.nameRequired')} required>
        <Input
          id="flow-review-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('flows.namePlaceholder')}
          aria-invalid={name.trim() ? undefined : true}
        />
      </Field>

      <div className="flow-review">
        <div className="flow-review__label">{t('flows.reviewTrigger')}</div>
        <div className="row row-gap-2 wrap">
          <Badge tone="neutral">{triggerKind === 'schedule' ? t('flows.triggerSchedule') : t('flows.triggerCondition')}</Badge>
          <span className="mono fs-xs">{triggerKind === 'schedule' ? effectiveCron : condition}</span>
          {triggerKind === 'schedule' ? <span className="fs-xs muted">{cronSummary(effectiveCron, t)}</span> : null}
        </div>
      </div>

      <div className="flow-review">
        <div className="flow-review__label">{t('flows.reviewActions')}</div>
        <ul className="flow-action-list">
          {actions.map((action) => (
            <li key={action.id} className="flow-action">
              <span className="flow-action__icon" aria-hidden>
                <Icon name="i-zap" size={15} />
              </span>
              <div className="grow">
                <div className="fw-500 fs-sm">{actionKindLabel(action.kind, t)}</div>
                <div className="fs-sm muted">{actionSummary(action, agents, t)}</div>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="flow-review">
        <div className="flow-review__label">{t('flows.reviewPermissions')}</div>
        <ul className="flow-perm-chips">
          {snapshot.map((permission) => (
            <li key={permission} className="flow-perm-chip">
              <Icon name="i-key" size={12} />
              <span className="mono">{permission}</span>
            </li>
          ))}
        </ul>
      </div>

      <Alert tone="info" title={editing ? t('flows.editReviewNote') : t('flows.reviewEnableNote')} />
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? t('flows.editTitle') : t('flows.wizardTitle')}
      description={t('flows.wizardStep', { n: step, total: TOTAL_STEPS })}
      size="lg"
      footer={
        <>
          {step > 1 ? (
            <Button variant="ghost" onClick={() => setStep((current) => Math.max(1, current - 1))}>
              {t('common.back')}
            </Button>
          ) : (
            <Button variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
          )}
          <span className="grow" />
          {step < TOTAL_STEPS ? (
            <Button variant="primary" disabled={!canAdvance} onClick={() => setStep((current) => Math.min(TOTAL_STEPS, current + 1))}>
              {t('common.next')}
            </Button>
          ) : (
            <Button
              variant="primary"
              icon="i-check"
              disabled={!name.trim() || !actionsValid || dryRun !== 'done' || dryRunProblems.length > 0}
              onClick={finish}
            >
              {editing ? t('flows.saveChanges') : t('flows.createEnable')}
            </Button>
          )}
        </>
      }
    >
      <div className="stack" style={{ gap: 'var(--sp-4)' }}>
        {stepper}

        {step === 1 ? (
          <div className="stack" style={{ gap: 'var(--sp-4)' }}>
            <Field label={t('flows.name')} htmlFor="flow-name">
              <Input
                id="flow-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t('flows.namePlaceholder')}
              />
            </Field>
            {!editing ? (
              <div className="stack" style={{ gap: 'var(--sp-2)' }}>
                <span className="field__label">{t('flows.templates')}</span>
                <div className="row row-gap-2 wrap">
                  {FLOW_TEMPLATE_IDS.map((templateId) => (
                    <Button
                      key={templateId}
                      size="sm"
                      variant="ghost"
                      icon="i-sparkle"
                      onClick={() => applyTemplate(templateId)}
                    >
                      {t(`flows.template.${templateId}`)}
                    </Button>
                  ))}
                </div>
                <span className="fs-xs subtle">{t('flows.templatesHint')}</span>
              </div>
            ) : null}
            <div className="stack" style={{ gap: 'var(--sp-2)' }}>
              <span className="field__label">{t('flows.triggerType')}</span>
              <Segmented
                ariaLabel={t('flows.triggerType')}
                value={triggerKind}
                onChange={setTriggerKind}
                options={[
                  { value: 'schedule', label: t('flows.triggerSchedule'), icon: 'i-calendar' },
                  { value: 'condition', label: t('flows.triggerCondition'), icon: 'i-filter' },
                ]}
              />
            </div>
            {triggerBlock}
          </div>
        ) : null}

        {step === 2 ? actionsBlock : null}
        {step === 3 ? permissionsBlock : null}
        {step === 4 ? dryRunBlock : null}
        {step === 5 ? reviewBlock : null}
      </div>
    </Modal>
  );
}
