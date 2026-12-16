/**
 * Planner + dry-run builder.
 *
 * Produces a plan whose every step already carries a policy verdict, so the UI
 * never decides risk on its own and the approval snapshot can be fingerprinted
 * from the same payload that will later be executed (TOCTOU, §8.3).
 */
import type { ConnectorService, LocalAttachmentMeta, Reversibility, RiskLevel } from '../types';
import { actionDef } from '../policy/risk';
import { aggregateRisk, authorize, type Decision, type PolicyContext } from '../policy/kernel';
import { INTENT_BY_ID, detectIntent, resolveStepParams, splitCompoundPrompt, type ModelProvider } from './intents';

export interface DryRunField {
  /** i18n key for the label. */
  k: string;
  v: string;
  /** Optional i18n key for a unit suffix, so the value itself stays language-free. */
  unitKey?: string;
}

export interface PlannedStep {
  id: string;
  index: number;
  intentId: string;
  titleKey: string;
  service: ConnectorService;
  action: string;
  tool: string;
  params: Record<string, unknown>;
  riskLevel: RiskLevel;
  reversibility: Reversibility;
  describe: DryRunField[];
  decision: Decision;
}

export interface Plan {
  id: string;
  intentId: string;
  titleKey: string;
  /** Human title override (compound plans compose their segment titles). */
  titleText?: string;
  prompt: string;
  steps: PlannedStep[];
  riskLevel: RiskLevel;
  reversibility: Reversibility;
  needsConfirm: boolean;
  needsApproval: boolean;
  blocked: { stepIndex: number; errorCode: string; reasonKeys: string[] } | null;
  providerId: string;
  rationale: string;
  agentId: string;
  createdAt: number;
  /** Model prose, when a real provider answered. */
  prose?: string;
  /** Which step actually chose the intent (§ honesty about intelligence). */
  chosenBy: 'model' | 'scanner';
}

export interface PlanContext {
  agentId: string;
  provider: ModelProvider;
  policy: PolicyContext;
  now: number;
  idFactory: (prefix: string) => string;
  /**
   * Intent chosen upstream (by a real model or by the deterministic scanner).
   * Only ids present in the catalogue are honoured — the model cannot invent work.
   */
  intentId?: string;
  /** Model prose for the chat answer, already length-capped. */
  prose?: string;
  /** Metadata for a composer attachment the user picked for this request (QQ local send). */
  localAttachment?: LocalAttachmentMeta;
}

export function describeStep(step: { service: ConnectorService; action: string; tool: string; params: Record<string, unknown> }, risk: RiskLevel, reversibility: Reversibility): DryRunField[] {
  const params = step.params;
  const resource =
    (params.repo as string | undefined) ??
    (params.path as string | undefined) ??
    ((params.query as string | undefined) || undefined) ??
    (params.page as string | undefined) ??
    (params.database as string | undefined) ??
    (params.target as string | undefined) ??
    step.service;

  const fields: DryRunField[] = [
    { k: 'dryrun.service', v: step.service },
    { k: 'dryrun.method', v: step.action },
    { k: 'dryrun.resource', v: String(resource) },
  ];

  const count = params.count ?? params.files ?? params.blocks ?? params.entries;
  if (count !== undefined) fields.push({ k: 'dryrun.affected', v: String(count), unitKey: 'dryrun.items' });
  if (params.command) fields.push({ k: 'dryrun.command', v: String(params.command) });
  if (params.message) fields.push({ k: 'dryrun.message', v: String(params.message) });
  if (params.imageUrl) fields.push({ k: 'dryrun.image', v: String(params.imageUrl) });
  if (params.localAttachment && typeof params.localAttachment === 'object') {
    const name = (params.localAttachment as { name?: unknown }).name;
    fields.push({ k: 'dryrun.attachment', v: typeof name === 'string' ? name : '' });
  }
  if (params.repo && (params.title || params.command || params.state)) fields.push({ k: 'dryrun.repo', v: String(params.repo) });
  if (params.title) fields.push({ k: 'dryrun.issueTitle', v: String(params.title) });
  if (params.number !== undefined) fields.push({ k: 'dryrun.number', v: String(params.number) });
  if (params.body) fields.push({ k: 'dryrun.body', v: String(params.body) });
  if (params.labels) fields.push({ k: 'dryrun.labels', v: String(params.labels) });
  if (params.merge_method) fields.push({ k: 'dryrun.mergeMethod', v: String(params.merge_method) });
  if (params.target && params.region) fields.push({ k: 'dryrun.region', v: String(params.region) });

  fields.push({ k: 'dryrun.risk', v: risk });
  fields.push({ k: 'dryrun.reversibility', v: reversibility });
  return fields;
}

export function makePlan(prompt: string, ctx: PlanContext): Plan {
  const scanned = detectIntent(prompt);
  const picked = ctx.intentId ? INTENT_BY_ID.get(ctx.intentId) : undefined;
  const compound = picked ? null : splitCompoundPrompt(prompt);
  const intentDef = picked ?? INTENT_BY_ID.get(scanned.intent.id) ?? scanned.intent;
  const rationale = compound
    ? `compound:${compound.map((segment) => segment.intentId).join('+')}`
    : picked
      ? 'model-picked'
      : scanned.score > 0
        ? `keyword-score:${scanned.score}`
        : 'fallback:generic';

  const steps: PlannedStep[] = [];
  const build = (ownerIntentId: string, text: string, template: (typeof intentDef.steps)[number]) => {
    const def = actionDef(template.action);
    // Parameters the prompt itself supplies (e.g. QQ recipient/message) are resolved
    // before the dry run and authorisation, so the approval shows exactly what will run.
    const params = resolveStepParams(ownerIntentId, text, template.params, { ...(ctx.localAttachment ? { localAttachment: ctx.localAttachment } : {}) });
    const resolvedTemplate = { ...template, params };
    const decision = authorize(
      {
        agentId: ctx.agentId,
        service: template.service,
        action: template.action,
        resource: String(
          params.repo ?? params.path ?? params.query ?? params.page ?? params.target ?? template.service,
        ),
        params,
        type: def.type,
      },
      ctx.policy,
    );
    return {
      id: ctx.idFactory('step'),
      index: steps.length,
      intentId: ownerIntentId,
      titleKey: template.titleKey,
      service: template.service,
      action: template.action,
      tool: template.tool,
      params,
      riskLevel: decision.riskLevel,
      reversibility: decision.reversibility,
      describe: describeStep(resolvedTemplate, decision.riskLevel, decision.reversibility),
      decision,
    } satisfies PlannedStep;
  };

  if (compound) {
    for (const segment of compound) {
      const def = INTENT_BY_ID.get(segment.intentId);
      if (!def) continue;
      for (const template of def.steps) steps.push(build(def.id, segment.text, template));
    }
  } else {
    for (const template of intentDef.steps) steps.push(build(intentDef.id, prompt, template));
  }

  const { riskLevel, reversibility } = aggregateRisk(steps.map((step) => step.decision));
  const blockedStep = steps.find((step) => step.decision.verdict === 'block');

  return {
    id: ctx.idFactory('plan'),
    intentId: compound ? 'compound' : intentDef.id,
    prose: ctx.prose,
    chosenBy: picked ? 'model' : 'scanner',
    titleKey: compound ? 'intent.compound.title' : intentDef.titleKey,
    prompt,
    steps,
    riskLevel,
    reversibility,
    needsConfirm: !blockedStep && steps.some((step) => step.decision.verdict === 'confirm'),
    needsApproval: !blockedStep && steps.some((step) => step.decision.verdict === 'approve'),
    blocked: blockedStep
      ? {
          stepIndex: blockedStep.index,
          errorCode: blockedStep.decision.errorCode ?? 'SEC_REDLINE_BLOCKED',
          reasonKeys: blockedStep.decision.reasonKeys,
        }
      : null,
    providerId: ctx.provider.id,
    rationale,
    agentId: ctx.agentId,
    createdAt: ctx.now,
  };
}

/** Approve/confirm decisions are re-issued at execution time (TOCTOU). */
export function revalidateStep(step: PlannedStep, policy: PolicyContext): Decision {
  return authorize(
    {
      agentId: '',
      service: step.service,
      action: step.action,
      resource: String(step.params.repo ?? step.params.path ?? step.service),
      params: step.params,
      type: actionDef(step.action).type,
    },
    policy,
  );
}
