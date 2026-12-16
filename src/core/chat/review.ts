/**
 * "Work review / 工作复盘" — a grounded, local answer over the last 7 days of real
 * workspace state: completed/failed/open tasks, employee output, approvals decided,
 * automation runs (and auto-paused flows), repeat-work suggestions and a next step.
 *
 * Pure projection (no mutation, no model required); the same facts feed the plain
 * text answer and its action chips.
 */
import type { AppState } from '../store/store';
import { seedLabel } from '../i18n/seed';
import { suggestAutomations } from '../engine/flow-suggestions';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export interface ReviewAction {
  id: string;
  kind: 'panel' | 'route';
  labelKey: string;
}

export interface ReviewStats {
  windowDays: number;
  done: number;
  failed: number;
  cancelled: number;
  active: number;
  awaitingInput: number;
  approvalApproved: number;
  approvalRejected: number;
  approvalPending: number;
  flowRuns: number;
  flowOk: number;
  flowFailed: number;
  enabledFlows: number;
  autoPausedFlows: number;
  suggestions: number;
}

export interface ReviewData {
  title: string;
  plain: string;
  actions: ReviewAction[];
  approvalIds: string[];
  taskIds: string[];
  stats: ReviewStats;
}

const DAY = 86_400_000;
const OPEN_STATUSES = new Set(['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing', 'paused']);
const RISK_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

export function buildWeeklyReview(state: AppState, t: Translate, now: number = Date.now()): ReviewData {
  const windowDays = 7;
  const start = now - windowDays * DAY;
  const inWindow = (ts: number | undefined): boolean => typeof ts === 'number' && ts >= start && ts <= now;
  const locale = state.settings.locale === 'zh' ? 'zh-CN' : 'en-US';
  const day = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const range = `${day.format(new Date(start))} – ${day.format(new Date(now))}`;

  const agentName = (id: string): string => {
    const agent = state.agents.find((entry) => entry.id === id);
    return agent ? seedLabel(agent.name, t) : id;
  };
  const intentLabel = (intentId: string): string => {
    const key = `intent.${intentId}.title`;
    const label = t(key);
    return label === key ? intentId : label;
  };

  const dated = state.tasks.filter((task) => inWindow(task.updatedAt) || inWindow(task.createdAt));
  const done = dated.filter((task) => task.status === 'succeeded');
  const failed = dated.filter((task) => task.status === 'failed');
  const cancelled = dated.filter((task) => task.status === 'cancelled');
  const active = state.tasks.filter((task) => OPEN_STATUSES.has(task.status));
  const awaitingInput = state.tasks.filter((task) => task.status === 'awaitingInput');

  const pending = state.approvals.filter((approval) => approval.status === 'pending' || approval.status === 'reviewing');
  const decided = state.approvals.filter((approval) =>
    inWindow(approval.decidedAt ?? (approval.status === 'approved' || approval.status === 'rejected' ? approval.createdAt : undefined)),
  );
  const approved = decided.filter((approval) => approval.status === 'approved');
  const rejected = decided.filter((approval) => approval.status === 'rejected');

  const runs = state.flows.flatMap((flow) => flow.runs.filter((run) => inWindow(run.at)));
  const flowOk = runs.filter((run) => run.result === 'success').length;
  const flowFailed = runs.filter((run) => run.result === 'failed').length;
  const autoPaused = state.flows.filter((flow) => flow.status === 'autoPaused');
  const enabledFlows = state.flows.filter((flow) => flow.status === 'enabled');

  const suggestions = suggestAutomations({
    tasks: state.tasks,
    flows: state.flows,
    now,
    threshold: 3,
    windowDays,
  });
  const topSuggestion = suggestions[0];

  const perAgent = new Map<string, { done: number; failed: number }>();
  for (const task of dated) {
    if (task.status !== 'succeeded' && task.status !== 'failed') continue;
    const entry = perAgent.get(task.agentId) ?? { done: 0, failed: 0 };
    if (task.status === 'succeeded') entry.done += 1;
    else entry.failed += 1;
    perAgent.set(task.agentId, entry);
  }
  const agentsText = [...perAgent.entries()]
    .sort((left, right) => right[1].done + right[1].failed - (left[1].done + left[1].failed) || right[1].done - left[1].done)
    .slice(0, 3)
    .map(([id, counts]) => t('chat.review.agentItem', { name: agentName(id), done: counts.done, failed: counts.failed }))
    .join('; ');

  const sortedPending = [...pending].sort(
    (left, right) => (RISK_RANK[left.riskLevel] ?? 3) - (RISK_RANK[right.riskLevel] ?? 3) || left.createdAt - right.createdAt,
  );
  const suggestionLine = topSuggestion
    ? t('chat.review.suggestion', {
        intent: intentLabel(topSuggestion.intentId),
        count: topSuggestion.count,
        agent: agentName(topSuggestion.agentId),
      })
    : t('chat.review.suggestionNone');

  let next: string;
  if (sortedPending.length > 0) {
    const top = sortedPending[0]!;
    const task = state.tasks.find((entry) => entry.id === top.taskId);
    next = t('chat.next.approvals', {
      n: sortedPending.length,
      risk: t(`risk.${top.riskLevel}`),
      title: task ? seedLabel(task.title, t) : top.taskId,
    });
  } else if (failed.length > 0) {
    next = t('chat.next.failed', { n: failed.length });
  } else if (autoPaused.length > 0) {
    next = t('chat.review.nextAutoPaused', { n: autoPaused.length });
  } else if (awaitingInput.length > 0) {
    next = t('chat.next.inputs', { n: awaitingInput.length });
  } else if (state.backups.length === 0) {
    next = t('chat.next.backup');
  } else {
    next = t('chat.review.clear');
  }

  const tasksLine =
    dated.length === 0 && active.length === 0 && awaitingInput.length === 0
      ? t('chat.review.tasksNone')
      : t('chat.review.tasks', {
          done: done.length,
          failed: failed.length,
          cancelled: cancelled.length,
          active: active.length,
          inputs: awaitingInput.length,
          days: windowDays,
        });
  const lines = [
    t('chat.review.title', { range }),
    tasksLine,
    ...(agentsText ? [t('chat.review.agents', { list: agentsText })] : []),
    t('chat.review.approvals', { approved: approved.length, rejected: rejected.length, pending: pending.length }),
    t('chat.review.flows', {
      runs: runs.length,
      ok: flowOk,
      failed: flowFailed,
      enabled: enabledFlows.length,
      paused: autoPaused.length,
    }),
    suggestionLine,
    t('chat.review.next', { text: next }),
  ];

  const actions: ReviewAction[] = [];
  const add = (action: ReviewAction) => {
    if (!actions.some((entry) => entry.kind === action.kind && entry.id === action.id)) actions.push(action);
  };
  if (pending.length > 0) add({ id: 'approvals', kind: 'panel', labelKey: 'chat.action.openApprovals' });
  if (failed.length > 0 || active.length > 0 || awaitingInput.length > 0) {
    add({ id: 'tasks', kind: 'panel', labelKey: 'chat.action.openTasks' });
  }
  if (enabledFlows.length > 0 || autoPaused.length > 0 || suggestions.length > 0) {
    add({ id: 'flows', kind: 'route', labelKey: 'chat.action.openFlows' });
  }
  if (state.backups.length === 0) add({ id: 'settings:backup', kind: 'panel', labelKey: 'chat.action.openBackupSettings' });

  const openTasks = [...failed, ...active, ...awaitingInput].slice(0, 2);
  return {
    title: t('chat.review.title', { range }),
    plain: lines.join('\n'),
    actions,
    approvalIds: sortedPending.slice(0, 2).map((approval) => approval.id),
    taskIds: openTasks.map((task) => task.id),
    stats: {
      windowDays,
      done: done.length,
      failed: failed.length,
      cancelled: cancelled.length,
      active: active.length,
      awaitingInput: awaitingInput.length,
      approvalApproved: approved.length,
      approvalRejected: rejected.length,
      approvalPending: pending.length,
      flowRuns: runs.length,
      flowOk,
      flowFailed,
      enabledFlows: enabledFlows.length,
      autoPausedFlows: autoPaused.length,
      suggestions: suggestions.length,
    },
  };
}
