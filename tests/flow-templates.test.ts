import { describe, expect, it } from 'vitest';
import { translate } from '../src/core/i18n';
import type { Agent } from '../src/core/types';
import { FLOW_TEMPLATE_IDS, buildFlowTemplateDraft } from '../src/features/flows/templates';
import { actionValid, actionProblem } from '../src/features/flows/flow-utils';
import { parseCron } from '../src/core/engine/cron';
import { evaluateCondition } from '../src/core/engine/flows';
import '../src/core/i18n/base';
import '../src/features/flows/messages';

const agents = [
  { id: 'agent-ada', name: 'Ada', role: 'Research analyst', skills: [], permissions: [], status: 'online' },
] as unknown as Agent[];
const t = (locale: 'en' | 'zh') => (key: string, params?: Record<string, string | number>) => translate(locale, key, params);

describe('flow templates', () => {
  it('builds a valid, locale-aware draft for every template', () => {
    for (const id of FLOW_TEMPLATE_IDS) {
      for (const locale of ['en', 'zh'] as const) {
        const draft = buildFlowTemplateDraft(id, t(locale), agents);
        expect(draft).toBeTruthy();
        expect(draft?.name).toBeTruthy();
        if (locale === 'zh') expect(draft?.name).toMatch(/[\u4e00-\u9fff]/);
        expect(draft?.actions.length).toBeGreaterThan(0);
        for (const action of draft?.actions ?? []) {
          expect(actionValid(action)).toBe(true);
          expect(actionProblem(action, agents)).toBe(false);
        }
        if (draft?.trigger.kind === 'schedule') expect(parseCron(draft.trigger.cron)).not.toBeNull();
        if (draft?.trigger.kind === 'condition') {
          expect(draft.trigger.expression).toBe('pending_approvals >= 1');
          expect(evaluateCondition(draft.trigger.expression, { pending_approvals: 1, active_tasks: 0, queued_tasks: 0, failed_tasks: 0, unread_notifications: 0, enabled_flows: 1 }).supported).toBe(true);
        }
      }
    }
  });

  it('maps each template to its intended trigger, action and name', () => {
    const en = t('en');
    const morning = buildFlowTemplateDraft('morningBrief', en, agents);
    expect(morning).toMatchObject({ name: 'Morning inbox brief', trigger: { kind: 'schedule', cron: '0 9 * * 1-5' } });
    expect(morning?.actions[0]).toMatchObject({ kind: 'dispatchAgent', agentId: 'agent-ada', intentId: 'triageInbox' });

    const weekly = buildFlowTemplateDraft('weeklyReport', en, agents);
    expect(weekly).toMatchObject({ name: 'Weekly report', trigger: { kind: 'schedule', cron: '0 18 * * 5' } });
    expect(weekly?.actions[0]).toMatchObject({ kind: 'dispatchAgent', agentId: 'agent-ada', intentId: 'weeklyReport' });

    const reminder = buildFlowTemplateDraft('approvalReminder', en, agents);
    expect(reminder).toMatchObject({ name: 'Approval reminder', trigger: { kind: 'condition', expression: 'pending_approvals >= 1', connector: 'local' } });
    expect(reminder?.actions[0]).toMatchObject({ kind: 'notify', params: { title: 'Review pending approvals' } });

    const backup = buildFlowTemplateDraft('backupWorkspace', en, agents);
    expect(backup).toMatchObject({ name: 'Workspace backup', trigger: { kind: 'schedule', cron: '0 2 * * *' } });
    expect(backup?.actions[0]).toMatchObject({ kind: 'dispatchAgent', intentId: 'backupWorkspace' });

    // Without an employee, agent-based templates produce no invalid step; the reminder
    // (a notification) still works.
    expect(buildFlowTemplateDraft('morningBrief', en, [])?.actions).toEqual([]);
    expect(buildFlowTemplateDraft('approvalReminder', en, [])?.actions).toHaveLength(1);
    expect(buildFlowTemplateDraft('nope' as never, en, agents)).toBeNull();
  });
});
