import { describe, expect, it } from 'vitest';
import { detectIntent, INTENTS } from '../src/core/engine/intents';
import { makePlan } from '../src/core/engine/planner';
import { CRON_PRESETS, nextCronRun, parseCron, cronMatches } from '../src/core/engine/cron';
import { planTick } from '../src/core/engine/scheduler';
import { applyRunResult, evaluateCondition, permissionSnapshotDrift, shouldFire } from '../src/core/engine/flows';
import type { PolicyContext } from '../src/core/policy/kernel';
import type { Approval, Flow, Task } from '../src/core/types';

const policy: PolicyContext = {
  eStop: false,
  agent: { id: 'agent-ada', permissions: ['github.pr.list', 'github.pr.diff', 'github.pr.review', 'github.issue.list', 'github.issue.label', 'github.issue.comment'] },
  rules: [],
  egressEnabled: { github: true, gmail: true, notion: true },
  connectedServices: ['github', 'gmail', 'notion', 'local', 'filesystem'],
  allowedRoots: ['~/Omni/workspace'],
  now: 1_700_000_000_000,
};

describe('intent detection', () => {
  it('recognises intents from English and Chinese prompts', () => {
    expect(detectIntent('review the pull requests please').intent.id).toBe('reviewPr');
    expect(detectIntent('帮我审一下代码').intent.id).toBe('reviewPr');
    expect(detectIntent('triage my inbox').intent.id).toBe('triageInbox');
    expect(detectIntent('清理收件箱').intent.id).toBe('triageInbox');
    expect(detectIntent('back up the workspace').intent.id).toBe('backupWorkspace');
    expect(detectIntent('部署到生产').intent.id).toBe('deploy');
    expect(detectIntent('写周报').intent.id).toBe('weeklyReport');
  });

  it('falls back to the generic intent for anything unknown', () => {
    expect(detectIntent('zxqv plorb').intent.id).toBe('generic');
    expect(detectIntent('').intent.id).toBe('generic');
  });

  it('every intent has steps (≥2 for workflows, 1 for direct single-action reads) and translation keys', () => {
    // Direct Notion reads are genuinely one REST call; every workflow intent still shows
    // at least two steps in its dry-run preview.
    const singleAction = new Set(['searchNotion', 'queryNotion']);
    for (const intent of INTENTS) {
      expect(intent.steps.length).toBeGreaterThanOrEqual(singleAction.has(intent.id) ? 1 : 2);
      expect(intent.titleKey).toMatch(/^intent\./);
      for (const step of intent.steps) expect(step.titleKey).toMatch(/^step\./);
    }
  });
});

describe('planner', () => {
  const plan = (prompt: string, agentId = 'agent-ada') =>
    makePlan(prompt, {
      agentId,
      provider: { id: 'test', label: 'test', local: true, plan: () => ({ intentId: 'generic', rationale: 'test' }) },
      policy,
      now: 1_700_000_000_000,
      idFactory: (prefix) => `${prefix}-1`,
    });

  it('builds a medium-risk plan that asks for confirmation, not approval', () => {
    const built = plan('Review the pull requests');
    expect(built.needsConfirm).toBe(true);
    expect(built.needsApproval).toBe(false);
    expect(built.steps.length).toBe(3);
    expect(built.riskLevel).toBe('medium');
    expect(built.reversibility).toBe('compensable');
  });

  it('carries a dry-run description and a policy decision per step', () => {
    const built = plan('Review the pull requests');
    for (const step of built.steps) {
      expect(step.describe.length).toBeGreaterThan(3);
      expect(step.describe.some((field) => field.k === 'dryrun.risk')).toBe(true);
      expect(step.decision.verdict).toBeDefined();
    }
  });

  it('a high-risk plan requires manual approval rather than running', () => {
    const risky = makePlan('Deploy to production', {
      agentId: 'agent-nova',
      provider: { id: 'test', label: 'test', local: true, plan: () => ({ intentId: 'deploy', rationale: 'test' }) },
      policy: { ...policy, agent: { id: 'agent-nova', permissions: ['local.shell.exec', 'local.deploy.run'] } },
      now: 1_700_000_000_000,
      idFactory: (prefix) => `${prefix}-1`,
    });
    expect(risky.needsApproval).toBe(true);
    expect(risky.riskLevel).toBe('high');
    expect(risky.blocked).toBeNull();
  });

  it('a step outside the sandbox blocks the entire plan up front', () => {
    const sneaky = makePlan('Clean up old files', {
      agentId: 'agent-nova',
      provider: { id: 'test', label: 'test', local: true, plan: () => ({ intentId: 'cleanupFiles', rationale: 'test' }) },
      policy: {
        ...policy,
        agent: { id: 'agent-nova', permissions: ['filesystem.*', 'local.*'] },
        allowedRoots: ['~/Omni/workspace'],
      },
      now: 1_700_000_000_000,
      idFactory: (prefix) => `${prefix}-1`,
    });
    // cleanupFiles scans ~/Downloads, which is outside the sandbox in this policy.
    expect(sneaky.blocked).not.toBeNull();
    expect(sneaky.blocked?.errorCode).toBe('SEC_REDLINE_BLOCKED');
  });

  it('marks egress steps as requiring a dry run', () => {
    const built = plan('Triage the issues');
    const comment = built.steps.find((step) => step.action === 'issue.comment');
    expect(comment?.decision.requiresDryRun).toBe(true);
  });
});

describe('cron (§6.17 schedule trigger)', () => {
  it('parses the presets', () => {
    for (const preset of CRON_PRESETS) {
      expect(parseCron(preset.expression), preset.expression).not.toBeNull();
    }
  });

  it('rejects malformed expressions', () => {
    expect(parseCron('* * *')).toBeNull();
    expect(parseCron('61 * * * *')).toBeNull();
    expect(parseCron('a b c d e')).toBeNull();
  });

  it('matches the expected minutes and computes the next run', () => {
    const nine = new Date('2026-03-02T09:00:00');
    expect(cronMatches('0 9 * * 1-5', nine)).toBe(true);
    expect(cronMatches('0 9 * * 1-5', new Date('2026-03-01T09:00:00'))).toBe(false); // Sunday
    const next = nextCronRun('0 9 * * 1-5', new Date('2026-03-02T09:30:00'));
    expect(next?.getDate()).toBe(3);
    expect(next?.getHours()).toBe(9);
  });

  it('supports steps and lists', () => {
    expect(parseCron('*/15 * * * *')?.minute.size).toBe(4);
    expect(parseCron('0 9,18 * * *')?.hour.size).toBe(2);
  });
});

describe('approval scheduler (§6.4)', () => {
  const approval = (overrides: Partial<Approval> = {}): Approval => ({
    id: 'a1',
    taskId: 't1',
    stepId: 's1',
    agentId: 'agent-ada',
    riskLevel: 'high',
    reversibility: 'irreversible',
    status: 'pending',
    deadlineAt: 10_000_000,
    snapshotId: 'snap',
    createdAt: 0,
    ...overrides,
  });

  it('reminds at min(2h, 20%) but never before 10 minutes', () => {
    const day = 24 * 60 * 60 * 1000;
    const plan = planTick({ approvals: [approval({ deadlineAt: day, createdAt: 0 })], tasks: [], now: 3 * 60 * 60 * 1000 });
    expect(plan.reminders.length).toBe(1);
    expect(plan.expiries.length).toBe(0);
  });

  it('does not remind twice', () => {
    const day = 24 * 60 * 60 * 1000;
    const plan = planTick({
      approvals: [approval({ deadlineAt: day, createdAt: 0, remindedAt: 2 * 60 * 60 * 1000 })],
      tasks: [],
      now: 5 * 60 * 60 * 1000,
    });
    expect(plan.reminders.length).toBe(0);
  });

  it('expires at the deadline, including approvals nobody opened', () => {
    const plan = planTick({ approvals: [approval({ deadlineAt: 1000 })], tasks: [], now: 2000 });
    expect(plan.expiries.length).toBe(1);
  });

  it('never expires a frozen approval (the clock pauses with the e-stop)', () => {
    const plan = planTick({ approvals: [approval({ status: 'frozen', deadlineAt: 1000 })], tasks: [], now: 5000 });
    expect(plan.expiries.length).toBe(0);
  });

  it('flags tasks past their own deadline', () => {
    const task = { status: 'executing', timeoutAt: 500 } as Task;
    expect(planTick({ approvals: [], tasks: [task], now: 1000 }).taskTimeouts.length).toBe(1);
    const paused = { status: 'paused', timeoutAt: 500 } as Task;
    expect(planTick({ approvals: [], tasks: [paused], now: 1000 }).taskTimeouts.length).toBe(0);
  });
});

describe('flow runtime', () => {
  const flow = (overrides: Partial<Flow> = {}): Flow => ({
    id: 'f1',
    name: 'Morning brief',
    trigger: { kind: 'schedule', cron: '0 9 * * 1-5' },
    actions: [],
    permissionInherit: 'user',
    permissionSnapshot: ['gmail.mail.list'],
    status: 'enabled',
    enabled: true,
    failureStreak: 0,
    retryPolicy: { attempts: 2, intervalMinutes: 10 },
    runs: [],
    ...overrides,
  });

  it('evaluates condition triggers', () => {
    expect(evaluateCondition('inbox_unread > 50', { inbox_unread: 58 }).ok).toBe(true);
    expect(evaluateCondition('inbox_unread > 50', { inbox_unread: 10 }).ok).toBe(false);
    expect(evaluateCondition('nonsense', {}).supported).toBe(false);
  });

  it('fires on a due schedule only while enabled', () => {
    expect(shouldFire(flow({ nextRun: 1000 }), 2000, {})).toBe('schedule');
    expect(shouldFire(flow({ status: 'paused', nextRun: 1000 }), 2000, {})).toBeNull();
  });

  it('auto-pauses after the third consecutive failure', () => {
    const first = applyRunResult(flow(), 'failed', false);
    expect(first.status).toBe('enabled');
    const second = applyRunResult(flow({ failureStreak: 1 }), 'failed', false);
    expect(second.status).toBe('enabled');
    const third = applyRunResult(flow({ failureStreak: 2 }), 'failed', false);
    expect(third.status).toBe('autoPaused');
    expect(third.autoPauseReason).toBe('failureStreak');
    expect(third.pausedNow).toBe(true);
  });

  it('a success resets the streak, an e-stop pauses immediately', () => {
    expect(applyRunResult(flow({ failureStreak: 2 }), 'success', false).failureStreak).toBe(0);
    expect(applyRunResult(flow(), 'success', true).status).toBe('autoPaused');
    expect(applyRunResult(flow(), 'success', true).autoPauseReason).toBe('estop');
  });

  it('detects permissions lost since the snapshot was taken', () => {
    expect(permissionSnapshotDrift(['gmail.mail.list', 'gmail.mail.label'], ['gmail.mail.list'])).toEqual(['gmail.mail.label']);
  });
});
