/** Local helpers for the flows surface (§6.17). No event-trigger vocabulary. */
import type { Agent, ConnectorService, Credential, Flow, FlowStep } from '../../core/types';
import type { BadgeTone } from '../../design/ui';
import { CRON_PRESETS, describeCron, nextCronRun } from '../../core/engine/cron';

export const CONNECTORS: ConnectorService[] = ['github', 'gitea', 'gmail', 'notion', 'qq', 'filesystem', 'local'];

export const FLOW_INTENTS = [
  'triageInbox',
  'reviewPr',
  'triageIssues',
  'weeklyReport',
  'syncNotion',
  'backupWorkspace',
  'cleanupFiles',
  'deploy',
  'scheduleMeeting',
  'research',
  'screenHelp',
  'generic',
] as const;

export type FlowIntentId = (typeof FLOW_INTENTS)[number];

export function statusTone(status: Flow['status']): BadgeTone {
  switch (status) {
    case 'enabled':
      return 'success';
    case 'paused':
      return 'warn';
    case 'autoPaused':
      return 'danger';
    default:
      return 'neutral';
  }
}

/**
 * Mirrors the store's internal `availablePermissions`: permissions the agents
 * already hold on connectors with an active credential. Used for the
 * read-only snapshot and for detecting drift.
 */
export function currentPermissions(credentials: readonly Credential[], agents: readonly Agent[]): string[] {
  const services = credentials
    .filter((credential) => credential.status === 'active' || credential.status === 'expiring')
    .map((credential) => credential.service);
  const seen = new Set<string>();
  for (const agent of agents) {
    for (const permission of agent.permissions) {
      if (services.some((service) => permission.startsWith(`${service}.`))) seen.add(permission);
    }
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

export function presetForCron(expression: string): { id: string; labelKey: string; expression: string } | null {
  const trimmed = expression.trim();
  const preset = CRON_PRESETS.find((entry) => entry.expression === trimmed);
  return preset ? { id: preset.id, labelKey: preset.labelKey, expression: preset.expression } : null;
}

export function cronSummary(expression: string, t: (key: string, params?: Record<string, string | number>) => string): string {
  const preset = presetForCron(expression);
  if (preset) return t(preset.labelKey);
  const described = describeCron(expression);
  return described === 'invalid' ? t('flows.cronInvalid') : described;
}

export function triggerHeadline(
  flow: Flow,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (flow.trigger.kind === 'schedule') return cronSummary(flow.trigger.cron, t);
  return flow.trigger.expression;
}

export function triggerKindLabel(
  flow: Flow,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  return flow.trigger.kind === 'schedule' ? t('flows.triggerSchedule') : t('flows.triggerCondition');
}

export function connectorLabel(
  service: ConnectorService,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  switch (service) {
    case 'github':
      return t('flows.connectorGithub');
    case 'gitea':
      return t('flows.connectorGitea');
    case 'gmail':
      return t('flows.connectorGmail');
    case 'notion':
      return t('flows.connectorNotion');
    case 'qq':
      return 'QQ';
    case 'filesystem':
      return t('flows.connectorFilesystem');
    default:
      return t('flows.connectorLocal');
  }
}

export function intentLabel(
  intentId: string | undefined,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (!intentId) return t('intent.generic.title');
  const translated = t(`intent.${intentId}.title`);
  return translated === `intent.${intentId}.title` ? intentId : translated;
}

export function actionKindLabel(
  kind: FlowStep['kind'],
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  switch (kind) {
    case 'dispatchAgent':
      return t('flows.actionDispatch');
    case 'notify':
      return t('flows.actionNotify');
    default:
      return t('flows.actionConnector');
  }
}

export function actionSummary(
  step: FlowStep,
  agents: readonly Agent[],
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  switch (step.kind) {
    case 'dispatchAgent': {
      const agent = agents.find((entry) => entry.id === step.agentId);
      return t('flows.actionDispatchValue', {
        agent: agent?.name ?? t('common.unknown'),
        intent: intentLabel(step.intentId, t),
      });
    }
    case 'notify': {
      const title = typeof step.params.title === 'string' ? step.params.title : '';
      return t('flows.actionNotifyValue', { title: title || t('flows.actionEmptyParams') });
    }
    default:
      return t('flows.actionConnectorValue', {
        connector: connectorLabel(step.connector ?? 'local', t),
        action: step.action ?? '—',
      });
  }
}

export function actionValid(step: FlowStep): boolean {
  switch (step.kind) {
    case 'dispatchAgent':
      return Boolean(step.agentId) && Boolean(step.intentId);
    case 'notify':
      return typeof step.params.title === 'string' && step.params.title.trim().length > 0;
    default:
      return Boolean(step.connector) && Boolean(step.action && step.action.trim().length > 0);
  }
}

export function actionProblem(
  step: FlowStep,
  agents: readonly Agent[],
): boolean {
  switch (step.kind) {
    case 'dispatchAgent':
      return !step.agentId || !agents.some((agent) => agent.id === step.agentId);
    case 'notify':
      return !actionValid(step);
    default:
      return !actionValid(step) || !step.agentId || !agents.some((agent) => agent.id === step.agentId);
  }
}

/** Next three schedule matches after `from`, for the live cron preview. */
export function upcomingRuns(expression: string, from: Date, count = 3): Date[] {
  const out: Date[] = [];
  let cursor = from;
  for (let index = 0; index < count; index += 1) {
    const next = nextCronRun(expression, cursor);
    if (!next) break;
    out.push(next);
    cursor = new Date(next.getTime() + 60_000);
  }
  return out;
}

export function formatFuture(
  at: number,
  t: (key: string, params?: Record<string, string | number>) => string,
  formatDate: (value: number | Date, options?: Intl.DateTimeFormatOptions) => string,
): string {
  const diff = at - Date.now();
  if (diff <= 30_000) return t('flows.dueNow');
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return t('flows.inMinutes', { n: Math.max(1, minutes) });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t('flows.inHours', { n: hours });
  const days = Math.round(hours / 24);
  if (days < 30) return t('flows.inDays', { n: days });
  return formatDate(at, { dateStyle: 'medium' });
}

export const SAMPLE_METRICS: Record<string, number> = {
  pending_approvals: 1,
  active_tasks: 4,
  queued_tasks: 3,
  failed_tasks: 1,
  unread_notifications: 7,
  enabled_flows: 3,
};

export function newFlowStep(index: number, agentId?: string): FlowStep {
  return {
    id: `draft-action-${index}-${Math.random().toString(36).slice(2, 6)}`,
    kind: 'dispatchAgent',
    agentId,
    intentId: 'triageInbox',
    params: {},
  };
}
