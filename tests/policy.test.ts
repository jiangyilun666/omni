import { describe, expect, it } from 'vitest';
import { aggregateRisk, authorize, ruleForbiddenReason, ruleMatches, validateApprovalRule, type PolicyContext } from '../src/core/policy/kernel';
import { detectRedline, redlineRules } from '../src/core/policy/redline';
import { actionDef, permissionGranted } from '../src/core/policy/risk';
import type { ApprovalRule } from '../src/core/types';

const NOW = 1_700_000_000_000;

const baseCtx = (overrides: Partial<PolicyContext> = {}): PolicyContext => ({
  eStop: false,
  agent: { id: 'agent-ada', permissions: ['github.pr.list', 'github.pr.diff', 'github.pr.review', 'github.issue.label', 'gmail.mail.send'] },
  rules: [],
  egressEnabled: { github: true, gmail: true, notion: true },
  connectedServices: ['github', 'gmail', 'notion'],
  allowedRoots: ['~/Omni/workspace'],
  now: NOW,
  ...overrides,
});

const request = (overrides: Partial<Parameters<typeof authorize>[0]> = {}) => ({
  agentId: 'agent-ada',
  service: 'github' as const,
  action: 'pr.review',
  resource: 'acme/omni-web#412',
  params: { repo: 'acme/omni-web' },
  ...overrides,
});

describe('policy kernel order (§8.2)', () => {
  it('e-stop wins over everything, including an otherwise valid action', () => {
    const decision = authorize(request(), baseCtx({ eStop: true }));
    expect(decision.verdict).toBe('block');
    expect(decision.errorCode).toBe('ESTOP_ACTIVE');
  });

  it('a red line blocks even a low-risk read that an approval rule would cover', () => {
    const decision = authorize(request({ action: 'audit.read', params: { rewrite: true } }), baseCtx());
    expect(decision.verdict).toBe('block');
    expect(decision.errorCode).toBe('SEC_REDLINE_BLOCKED');
  });

  it('an unconnected service is blocked before permissions are even considered', () => {
    const decision = authorize(request(), baseCtx({ connectedServices: [] }));
    expect(decision.errorCode).toBe('CONN_NOT_CONNECTED');
  });

  it('a disabled network exit blocks egress actions', () => {
    const decision = authorize(request(), baseCtx({ egressEnabled: { github: false } }));
    expect(decision.errorCode).toBe('NET_EGRESS_DISABLED');
  });

  it('a missing permission is denied', () => {
    const decision = authorize(request({ action: 'pr.merge' }), baseCtx());
    expect(decision.errorCode).toBe('PERM_DENIED');
    expect(permissionGranted(['github.pr.*'], 'github', 'pr.review')).toBe(true);
    expect(permissionGranted(['github.*'], 'github', 'pr.merge')).toBe(true);
    expect(permissionGranted(['*'], 'github', 'pr.merge')).toBe(false);
  });

  it('classifies risk: read=allow, write=confirm, high=approve, send=dry run + approve', () => {
    expect(authorize(request({ action: 'pr.list' }), baseCtx()).verdict).toBe('allow');
    const medium = authorize(request({ action: 'pr.review' }), baseCtx());
    expect(medium.verdict).toBe('confirm');
    expect(medium.requiresDryRun).toBe(true);
    const high = authorize(request({ action: 'pr.merge' }), { ...baseCtx(), agent: { id: 'agent-ada', permissions: ['github.*'] } });
    expect(high.verdict).toBe('approve');
    expect(high.approvalRequired).toBe(true);
    const send = authorize(request({ service: 'gmail', action: 'mail.send' }), baseCtx());
    expect(send.verdict).toBe('approve');
    expect(send.reversibility).toBe('irreversible');
    expect(send.requiresDryRun).toBe(true);
  });

  it('unknown actions never inherit trust', () => {
    const decision = authorize(request({ service: 'local', action: 'mystery.do' }), {
      ...baseCtx({ connectedServices: [...baseCtx().connectedServices, 'local'] }),
      agent: { id: 'agent-ada', permissions: ['local.mystery.do'] },
    });
    expect(decision.riskLevel).toBe('high');
    expect(decision.verdict).toBe('approve');
    expect(actionDef('mystery.do').reversibility).toBe('irreversible');
  });

  it('aggregates plan risk and reversibility upward', () => {
    const low = authorize(request({ action: 'pr.list' }), baseCtx());
    const high = authorize(request({ service: 'gmail', action: 'mail.send' }), baseCtx());
    const aggregate = aggregateRisk([low, high]);
    expect(aggregate.riskLevel).toBe('high');
    expect(aggregate.reversibility).toBe('irreversible');
  });
});

describe('auto-approval rules (§6.4)', () => {
  const rule = (overrides: Partial<ApprovalRule> = {}): ApprovalRule => ({
    id: 'rule-1',
    agentId: 'agent-ada',
    service: 'github',
    action: 'issue.label',
    paramsPattern: [{ key: 'repo', allowed: ['acme/omni-web'] }],
    expiresAt: NOW + 86_400_000,
    enabled: true,
    createdBy: 'you',
    auditRef: 'aud-1',
    createdAt: NOW - 1000,
    ...overrides,
  });

  it('matches on employee × service × action × structured params', () => {
    expect(ruleMatches(rule(), request({ action: 'issue.label' }), NOW)).toBe(true);
    expect(ruleMatches(rule(), request({ action: 'issue.label', params: { repo: 'other/repo' } }), NOW)).toBe(false);
    expect(ruleMatches(rule(), request({ action: 'issue.label', params: {} }), NOW)).toBe(false);
    expect(ruleMatches(rule({ enabled: false }), request({ action: 'issue.label' }), NOW)).toBe(false);
    expect(ruleMatches(rule({ expiresAt: NOW - 1 }), request({ action: 'issue.label' }), NOW)).toBe(false);
  });

  it('a matching rule skips the approval step entirely', () => {
    const decision = authorize(request({ action: 'issue.label' }), baseCtx({ rules: [rule()] }));
    expect(decision.verdict).toBe('allow');
    expect(decision.autoApprovedBy).toBe('rule-1');
  });

  it('a rule can never auto-approve high risk, irreversible, egress or red-line actions', () => {
    expect(ruleForbiddenReason({ agentId: 'a', service: 'github', action: 'pr.merge', resource: 'x', params: {} })).toBe('rule.forbiddenHighRisk');
    expect(ruleForbiddenReason({ agentId: 'a', service: 'gmail', action: 'mail.send', resource: 'x', params: {} })).toBe('rule.forbiddenHighRisk');
    expect(ruleForbiddenReason({ agentId: 'a', service: 'github', action: 'pr.review', resource: 'x', params: {} })).toBe('rule.forbiddenEgress');
    expect(ruleForbiddenReason({ agentId: 'a', service: 'filesystem', action: 'file.read', resource: 'x', params: {} })).toBeNull();

    // Even with a hand-crafted rule for a high-risk action, the kernel refuses.
    const forbiddenRule = rule({ action: 'pr.merge', paramsPattern: [] });
    const decision = authorize(request({ action: 'pr.merge' }), {
      ...baseCtx({ rules: [forbiddenRule] }),
      agent: { id: 'agent-ada', permissions: ['github.*'] },
    });
    expect(decision.verdict).toBe('approve');
    expect(decision.autoApprovedBy).toBeUndefined();
  });

  it('validates rule shape: no regex-like values, sane expiry, allowed action', () => {
    expect(validateApprovalRule({ service: 'github', action: 'issue.label', paramsPattern: [{ key: 'repo', allowed: ['acme/omni-web'] }], expiresAt: NOW + 86_400_000 }, NOW).ok).toBe(true);
    expect(validateApprovalRule({ service: 'github', action: 'pr.merge', paramsPattern: [], expiresAt: NOW + 86_400_000 }, NOW).errors).toContain('rule.forbiddenHighRisk');
    expect(validateApprovalRule({ service: 'github', action: 'issue.label', paramsPattern: [{ key: 'repo', allowed: ['.*'] }], expiresAt: NOW + 86_400_000 }, NOW).errors.some((error) => error.startsWith('rule.regexLikeValue'))).toBe(true);
    expect(validateApprovalRule({ service: 'github', action: 'issue.label', paramsPattern: [], expiresAt: NOW - 1 }, NOW).errors).toContain('rule.expiryInPast');
    expect(validateApprovalRule({ service: 'github', action: 'issue.label', paramsPattern: [], expiresAt: NOW + 90 * 86_400_000 }, NOW).errors).toContain('rule.expiryTooLong');
  });
});

describe('red lines (§7.3)', () => {
  const ctx = { allowedRoots: ['~/Omni/workspace'] };

  it('blocks credential material leaving the machine', () => {
    const hit = detectRedline(
      { agentId: 'a', service: 'gmail', action: 'mail.send', resource: 'x', params: { body: 'here is the token ghp_abcdefghijklmnopqrstuvwx' } },
      ctx,
    );
    expect(hit?.id).toBe('redline.credential-egress');
  });

  it('blocks audit tampering, permission escalation and e-stop bypass', () => {
    expect(detectRedline({ agentId: 'a', service: 'local', action: 'audit.rewrite', resource: 'x', params: {} }, ctx)?.id).toBe('redline.audit-tamper');
    expect(detectRedline({ agentId: 'a', service: 'local', action: 'permission.grant', resource: 'x', params: {} }, ctx)?.id).toBe('redline.permission-escalation');
    expect(detectRedline({ agentId: 'a', service: 'local', action: 'estop.bypass', resource: 'x', params: {} }, ctx)?.id).toBe('redline.estop-bypass');
  });

  it('blocks escaping the sandbox and bulk deletion', () => {
    expect(
      detectRedline({ agentId: 'a', service: 'filesystem', action: 'file.read', resource: 'x', params: { path: '/etc/passwd' } }, ctx)?.id,
    ).toBe('redline.outside-sandbox');
    expect(
      detectRedline({ agentId: 'a', service: 'filesystem', action: 'file.delete', resource: 'x', params: { path: '~/Omni/workspace/tmp', count: 900 } }, ctx)?.id,
    ).toBe('redline.mass-destruction');
  });

  it('blocks a dangerous shell command but allows a normal one', () => {
    expect(
      detectRedline({ agentId: 'a', service: 'local', action: 'shell.exec', resource: 'x', params: { command: 'rm -rf / --no-preserve-root' } }, ctx)?.id,
    ).toBe('redline.dangerous-shell');
    expect(
      detectRedline({ agentId: 'a', service: 'local', action: 'shell.exec', resource: 'x', params: { command: 'pnpm build' } }, ctx),
    ).toBeNull();
  });

  it('publishes its rule list for the settings surface', () => {
    expect(redlineRules.length).toBeGreaterThanOrEqual(8);
    expect(redlineRules.every((rule) => rule.labelKey.startsWith('redline.'))).toBe(true);
  });
});
