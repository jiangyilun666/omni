/**
 * Approvals centre — shared, framework-free helpers.
 *
 * Everything that needs a unit test (counting, sorting, countdown arithmetic,
 * kernel-error mapping) lives here as a pure function so it can be tested
 * without a DOM, which is what `docs/CONTRACTS.md` §1 asks for.
 */
import { useEffect, useState } from 'react';
import type { Approval, ApprovalStatus, ConnectorService, RiskLevel } from '../../core/types';
import type { BadgeTone } from '../../design/ui';
import { actionDef } from '../../core/policy/risk';
import { ruleForbiddenReason } from '../../core/policy/kernel';
import './strings';

/* ------------------------------------------------------------------ clock */

/** A 1 s ticker owned by this feature: deadlines must move without a store write. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const handle = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(handle);
  }, [intervalMs]);
  return now;
}

/**
 * The four required UI states include a loading skeleton, but the store hands
 * its state over synchronously. One short, honest mount frame keeps the
 * skeleton real (it is what a restored/imported workspace looks like while the
 * projection is built) instead of dead code.
 */
export function useSimulatedLoad(delayMs = 260): boolean {
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const handle = window.setTimeout(() => setLoading(false), delayMs);
    return () => window.clearTimeout(handle);
  }, [delayMs]);
  return loading;
}

export interface CountdownSpec {
  key: string;
  params: Record<string, string | number>;
}

/** Remaining time as a translation key + params, coarsening as it shrinks. */
export function countdownFor(now: number, deadlineAt: number): CountdownSpec {
  const remaining = deadlineAt - now;
  if (remaining <= 0) return { key: 'appr.countdown.overdue', params: {} };
  const totalSeconds = Math.floor(remaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return { key: 'appr.countdown.days', params: { d: days, h: hours } };
  if (hours > 0) return { key: 'appr.countdown.hours', params: { h: hours, m: minutes } };
  return { key: 'appr.countdown.minutes', params: { m: minutes, s: String(seconds).padStart(2, '0') } };
}

/** Under an hour left: worth the danger colour, paired with text (never colour alone). */
export function isUrgent(now: number, deadlineAt: number): boolean {
  const remaining = deadlineAt - now;
  return remaining > 0 && remaining < 60 * 60 * 1000;
}

/* ---------------------------------------------------------- inbox shaping */

/**
 * What the inbox means: everything that still needs a human. `redline` and
 * `frozen` are pinned to the top because they are the states where a wrong
 * click is most expensive.
 */
export const INBOX_STATUSES: readonly ApprovalStatus[] = ['pending', 'reviewing', 'frozen', 'redline'];

export const isPinnedApproval = (approval: Approval): boolean =>
  approval.status === 'frozen' || approval.status === 'redline';

export const isActionable = (approval: Approval): boolean =>
  approval.status === 'pending' || approval.status === 'reviewing';

/** True when a batch approve would be refused by the store (§6.4). */
export const blocksBatchApprove = (approval: Approval): boolean =>
  approval.riskLevel === 'high' || approval.reversibility === 'irreversible';

const RISK_RANK: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2 };

/** Pinned first, then highest risk, then the nearest deadline. */
export function sortApprovals(a: Approval, b: Approval): number {
  const pinned = Number(isPinnedApproval(b)) - Number(isPinnedApproval(a));
  if (pinned !== 0) return pinned;
  const risk = RISK_RANK[b.riskLevel] - RISK_RANK[a.riskLevel];
  if (risk !== 0) return risk;
  return a.deadlineAt - b.deadlineAt;
}

export function approvalTone(status: ApprovalStatus): BadgeTone {
  switch (status) {
    case 'approved':
      return 'success';
    case 'rejected':
    case 'timedOut':
    case 'redline':
      return 'danger';
    case 'frozen':
      return 'warn';
    case 'reviewing':
      return 'accent';
    case 'pending':
    default:
      return 'neutral';
  }
}

export const approvalStatusKey = (status: ApprovalStatus): string => `approvalStatus.${status}`;

/* --------------------------------------------------------------- services */

export const SERVICES: readonly ConnectorService[] = [
  'github',
  'gitea',
  'gmail',
  'notion',
  'qq',
  'filesystem',
  'local',
];

export const serviceKey = (service: ConnectorService): string => `svc.${service}`;
export const serviceLabel = (service: ConnectorService, t: (key: string) => string): string =>
  t(serviceKey(service));

/* ---------------------------------------------------------- dry-run params */

/**
 * Known dry-run parameter names reuse the shared `dryrun.*` labels. Unknown
 * names are data from the snapshot and are shown verbatim — inventing a
 * translation for an unknown key would be worse than showing it.
 */
const PARAM_LABEL_KEYS: Record<string, string> = {
  service: 'dryrun.service',
  action: 'dryrun.method',
  method: 'dryrun.method',
  resource: 'dryrun.resource',
  target: 'dryrun.resource',
  count: 'dryrun.affected',
  affected: 'dryrun.affected',
  labels: 'dryrun.labels',
  command: 'dryrun.command',
  message: 'dryrun.message',
  region: 'dryrun.region',
  archive: 'common.archive',
  recipients: 'dryrun.recipients',
  dryRun: 'dryrun.dryRun',
  files: 'dryrun.files',
  lines: 'dryrun.lines',
  query: 'dryrun.query',
  page: 'dryrun.page',
  database: 'dryrun.database',
  blocks: 'dryrun.blocks',
  verdict: 'dryrun.verdict',
  style: 'dryrun.style',
  window: 'dryrun.window',
  attendees: 'dryrun.attendees',
  path: 'dryrun.path',
  entries: 'dryrun.entries',
  sections: 'dryrun.sections',
  findings: 'dryrun.findings',
  template: 'dryrun.template',
  limit: 'dryrun.limit',
  state: 'dryrun.state',
};

/**
 * Unknown snapshot keys are still rendered as data, but as *type*, not as source
 * code: camelCase and snake_case become "Dry run" / "Older than days". The raw key
 * stays available in the title attribute.
 */
export function humaniseParamKey(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/^./, (character) => character.toUpperCase());
}

export const paramLabelKey = (key: string): string | null => PARAM_LABEL_KEYS[key] ?? null;

/** Renders a snapshot value for display; booleans use the locale's yes/no. */
export function formatParamValue(value: unknown, yes: string, no: string): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? yes : no;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((item) => formatParamValue(item, yes, no)).join(', ');
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** The configured approval window, in hours, for the "timeout policy" row. */
export function windowHours(ms: number): string {
  const hours = ms / 3_600_000;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
}

/* ------------------------------------------------------------ store errors */

export interface ErrorText {
  title: string;
  body?: string;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Maps the store action result codes onto translated copy. */
export function describeStoreError(code: string | undefined, t: Translate): ErrorText {
  switch (code) {
    case 'APPR_SNAPSHOT_EXPIRED':
      return { title: t('error.APPR_SNAPSHOT_EXPIRED'), body: t('appr.snapshot.body') };
    case 'APPR_FROZEN':
      return { title: t('error.APPR_FROZEN') };
    case 'terminal':
      return { title: t('appr.error.terminal') };
    case 'missing':
      return { title: t('appr.error.missing') };
    case 'ESTOP_ACTIVE':
      return { title: t('error.ESTOP_ACTIVE') };
    default:
      return { title: t('appr.error.generic', { code: code ?? 'unknown' }) };
  }
}

/* ----------------------------------------------------------- rule contract */

interface RuleErrorText {
  key: string;
  params?: Record<string, string | number>;
}

/**
 * `validateApprovalRule` returns machine-checkable codes, some with a detail
 * suffix (`rule.badParamKey:repo`). The UI turns them into sentences.
 */
export function ruleErrorTexts(errors: readonly string[]): RuleErrorText[] {
  return errors.map((code) => {
    const separator = code.indexOf(':');
    if (separator === -1) return { key: code };
    const base = code.slice(0, separator);
    const detail = code.slice(separator + 1);
    return { key: base, params: { key: detail } };
  });
}

/** Kernel-side reason a rule may not cover this action, or null. */
export function ruleBlockedReason(agentId: string, service: ConnectorService, action: string): string | null {
  return ruleForbiddenReason({ agentId, service, action, resource: '', params: {} });
}

export const actionLabel = (action: string, t: Translate): string => t(actionDef(action).labelKey);
