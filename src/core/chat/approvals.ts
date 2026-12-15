/**
 * How an approval may be decided from a chat card.
 *
 * The chat is allowed to decide *routine* approvals (low/medium risk, reversible) inline,
 * with the risk and reversibility shown on the card. High-risk, irreversible,
 * compensable or red-line decisions stay in the main window's approval centre, and the
 * mini window never approves anything inline. This function is the single rule; the card
 * component only renders its verdict.
 */
export type ApprovalCardMode = 'decided' | 'inline' | 'review-only' | 'red-line';

export interface ApprovalLike {
  status: string;
  riskLevel: string;
  reversibility: string;
  lastErrorCode?: string;
}

export function approvalCardMode(approval: ApprovalLike, variant: 'main' | 'mini'): ApprovalCardMode {
  if (approval.status !== 'pending' && approval.status !== 'reviewing') return 'decided';
  if (approval.lastErrorCode === 'SEC_REDLINE_BLOCKED') return 'red-line';
  const routine = approval.riskLevel !== 'high' && approval.reversibility === 'reversible';
  if (!routine) return 'review-only';
  return variant === 'mini' ? 'review-only' : 'inline';
}
