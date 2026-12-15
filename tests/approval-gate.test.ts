/**
 * Risk gating for in-chat approval cards.
 *
 * The reviewer's boundary: routine approvals (low/medium, reversible) may be decided from
 * a chat card (which shows risk + reversibility + the dry-run step); high-risk,
 * irreversible or red-line decisions stay in the approval centre; the mini window never
 * approves inline.
 */
import { describe, expect, it } from 'vitest';
import { approvalCardMode } from '../src/core/chat/approvals';

const pending = (riskLevel: string, reversibility: string, lastErrorCode?: string) => ({
  status: 'pending',
  riskLevel,
  reversibility,
  ...(lastErrorCode ? { lastErrorCode } : {}),
});

describe('approvalCardMode', () => {
  it('allows low and medium reversible approvals inline only in the main window', () => {
    expect(approvalCardMode(pending('low', 'reversible'), 'main')).toBe('inline');
    expect(approvalCardMode(pending('medium', 'reversible'), 'main')).toBe('inline');
    expect(approvalCardMode(pending('low', 'reversible'), 'mini')).toBe('review-only');
    expect(approvalCardMode(pending('medium', 'reversible'), 'mini')).toBe('review-only');
  });

  it('never approves high-risk, irreversible or compensable approvals from a card', () => {
    expect(approvalCardMode(pending('high', 'reversible'), 'main')).toBe('review-only');
    expect(approvalCardMode(pending('low', 'irreversible'), 'main')).toBe('review-only');
    expect(approvalCardMode(pending('medium', 'compensable'), 'main')).toBe('review-only');
    expect(approvalCardMode(pending('high', 'irreversible'), 'mini')).toBe('review-only');
  });

  it('marks red-line actions as never approvable', () => {
    expect(approvalCardMode(pending('low', 'reversible', 'SEC_REDLINE_BLOCKED'), 'main')).toBe('red-line');
    expect(approvalCardMode(pending('low', 'reversible', 'SEC_REDLINE_BLOCKED'), 'mini')).toBe('red-line');
  });

  it('already-decided approvals are read-only everywhere', () => {
    for (const status of ['approved', 'rejected', 'timedOut', 'frozen']) {
      expect(approvalCardMode({ status, riskLevel: 'low', reversibility: 'reversible' }, 'main')).toBe('decided');
      expect(approvalCardMode({ status, riskLevel: 'low', reversibility: 'reversible' }, 'mini')).toBe('decided');
    }
  });
});
