/**
 * One-click starting points for the "New flow" wizard.
 *
 * Each template fills only the editable draft (name, trigger, actions) — the wizard
 * still runs the user through permissions, dry-run and review, and nothing is saved
 * until the final step. Actions use the first available employee for agent steps.
 */
import type { Agent, ConnectorService, FlowStep } from '../../core/types';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export type FlowTemplateId = 'morningBrief' | 'weeklyReport' | 'approvalReminder' | 'backupWorkspace';

export const FLOW_TEMPLATE_IDS: readonly FlowTemplateId[] = [
  'morningBrief',
  'weeklyReport',
  'approvalReminder',
  'backupWorkspace',
];

export interface FlowTemplateDraft {
  name: string;
  trigger:
    | { kind: 'schedule'; cron: string }
    | { kind: 'condition'; expression: string; connector: ConnectorService };
  actions: FlowStep[];
}

export function buildFlowTemplateDraft(id: FlowTemplateId, t: Translate, agents: readonly Agent[]): FlowTemplateDraft | null {
  const agentId = agents[0]?.id;
  const agentStep = (intentId: string): FlowStep[] =>
    agentId
      ? [{ id: `tpl-${id}-0`, kind: 'dispatchAgent', agentId, intentId, params: {} }]
      : [];
  switch (id) {
    case 'morningBrief':
      return {
        name: t('flows.template.morningBrief'),
        trigger: { kind: 'schedule', cron: '0 9 * * 1-5' },
        actions: agentStep('triageInbox'),
      };
    case 'weeklyReport':
      return {
        name: t('flows.template.weeklyReport'),
        trigger: { kind: 'schedule', cron: '0 18 * * 5' },
        actions: agentStep('weeklyReport'),
      };
    case 'approvalReminder':
      return {
        name: t('flows.template.approvalReminder'),
        trigger: { kind: 'condition', expression: 'pending_approvals >= 1', connector: 'local' },
        actions: [
          {
            id: `tpl-${id}-0`,
            kind: 'notify',
            params: { title: t('flows.template.approvalReminderNotify') },
          },
        ],
      };
    case 'backupWorkspace':
      return {
        name: t('flows.template.backupWorkspace'),
        trigger: { kind: 'schedule', cron: '0 2 * * *' },
        actions: agentStep('backupWorkspace'),
      };
    default:
      return null;
  }
}
