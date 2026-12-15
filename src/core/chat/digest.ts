/**
 * Workspace digest for the conversational assistant's "今日简报 / work briefing".
 *
 * A pure projection over the real store state so both the chat transcript (the card)
 * and the plain-text answer are computed from one source. Nothing here mutates state.
 */
import type { AppState } from '../store/store';
import { seedLabel } from '../i18n/seed';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export interface DigestAction {
  kind: 'approvals' | 'tasks' | 'task' | 'credentials' | 'backup';
  labelKey: string;
  /** Approval id, task id or service depending on the kind. */
  ref?: string;
}

export interface DigestRow {
  id: 'running' | 'waiting' | 'failed' | 'connections' | 'backup';
  labelKey: string;
  value: string;
  tone: 'ok' | 'warn' | 'danger';
  /** One-tap next step for this row (opens the real panel/task, never acts on its own). */
  action?: DigestAction;
}

export interface DigestData {
  title: string;
  /** Full plain text (also what Copy stores); the card shows the same facts visually. */
  plain: string;
  rows: DigestRow[];
  next: string | null;
  approvalIds: string[];
  taskIds: string[];
  flags: {
    pendingApprovals: number;
    missingConnections: boolean;
    noBackup: boolean;
    hasActiveOrWaiting: boolean;
  };
}

const SERVICE_ORDER = ['github', 'qq', 'notion', 'gmail', 'gitea'];

export function buildDigest(state: AppState, t: Translate): DigestData {
  const locale = state.settings.locale === 'zh' ? 'zh-CN' : 'en-US';
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', weekday: 'short' }).format(new Date());
  const serviceName = (service: string): string => {
    const key = `service.${service}`;
    const label = t(key);
    return label === key ? service : label;
  };
  const active = state.credentials.filter((credential) => credential.status === 'active' || credential.status === 'expiring');
  const unique = (values: string[]) => SERVICE_ORDER.filter((service) => values.includes(service));
  const real = unique(active.filter((credential) => !credential.demo).map((credential) => credential.service));
  const demo = unique(active.filter((credential) => credential.demo).map((credential) => credential.service));
  const missingCore = ['github', 'qq', 'notion'].filter((service) => !real.includes(service));

  const running = state.tasks.filter((task) =>
    ['queued', 'planning', 'awaitingConfirm', 'awaitingApproval', 'inApproval', 'executing', 'paused'].includes(task.status),
  );
  const awaitingInput = state.tasks.filter((task) => task.status === 'awaitingInput');
  const awaitingConfirm = state.tasks.filter((task) => task.status === 'awaitingConfirm');
  const failed = state.tasks.filter((task) => task.status === 'failed').slice(-3);
  const pendingApprovals = state.approvals.filter((approval) => approval.status === 'pending' || approval.status === 'reviewing');
  const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const sortedPending = [...pendingApprovals].sort(
    (left, right) => (rank[left.riskLevel] ?? 3) - (rank[right.riskLevel] ?? 3) || left.createdAt - right.createdAt,
  );

  const next: string | null = (() => {
    if (pendingApprovals.length > 0) {
      const top = sortedPending[0]!;
      const task = state.tasks.find((entry) => entry.id === top.taskId);
      return t('chat.next.approvals', {
        n: pendingApprovals.length,
        risk: t(`risk.${top.riskLevel}`),
        title: task ? seedLabel(task.title, t) : top.taskId,
      });
    }
    if (awaitingInput.length > 0) return t('chat.next.inputs', { n: awaitingInput.length });
    if (awaitingConfirm.length > 0) return t('chat.next.confirms', { n: awaitingConfirm.length });
    if (failed.length > 0) return t('chat.next.failed', { n: failed.length });
    if (missingCore.length > 0) return t('chat.next.connections', { services: missingCore.map(serviceName).join(', ') });
    if (state.backups.length === 0) return t('chat.next.backup');
    return null;
  })();

  const titles = (tasks: typeof running) => tasks.slice(0, 2).map((task) => seedLabel(task.title, t)).join(' / ');
  const none = t('chat.local.none');
  const runningLine = running.length > 0 ? t('chat.brief.running', { n: running.length, titles: titles(running) }) : t('chat.brief.runningNone');
  const waitingCount = pendingApprovals.length + awaitingInput.length + awaitingConfirm.length;
  const waitingLine =
    waitingCount > 0
      ? t('chat.brief.waiting', { approvals: pendingApprovals.length, inputs: awaitingInput.length, confirms: awaitingConfirm.length })
      : t('chat.brief.waitingNone');
  const failedLine = failed.length > 0 ? t('chat.brief.failed', { n: failed.length, titles: failed.map((task) => seedLabel(task.title, t)).join(' / ') }) : t('chat.brief.failedNone');
  const realNames = real.length > 0 ? real.map(serviceName).join(', ') : none;
  const demoNames = demo.length > 0 ? demo.map(serviceName).join(', ') : none;
  const connectionsLine = t('chat.brief.connections', { real: realNames, demo: demoNames });
  const backupLine = state.backups[0]
    ? t('chat.brief.backup', {
        when: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(
          new Date(state.backups[0].createdAt),
        ),
      })
    : t('chat.brief.backupNone');
  const nextLine = next ? t('chat.brief.next', { text: next }) : t('chat.brief.clear');

  const title = t('chat.brief.title', { date });
  const plain = [title, runningLine, waitingLine, failedLine, connectionsLine, backupLine, nextLine].join('\n');

  const countItems = (n: number, items: string[]) => (n > 0 ? t('chat.digest.countItems', { n, items: items.join(' / ') }) : none);
  const topApprovalId = sortedPending[0]?.id;
  const rows: DigestRow[] = [
    {
      id: 'running',
      labelKey: 'chat.digest.label.running',
      value: countItems(running.length, running.slice(0, 2).map((task) => seedLabel(task.title, t))),
      tone: running.length > 0 ? 'ok' : 'ok',
      ...(running[0] ? { action: { kind: 'task' as const, labelKey: 'chat.digest.openTask', ref: running[0].id } } : {}),
    },
    {
      id: 'waiting',
      labelKey: 'chat.digest.label.waiting',
      value: t('chat.digest.waitingValue', { approvals: pendingApprovals.length, inputs: awaitingInput.length, confirms: awaitingConfirm.length }),
      tone: waitingCount > 0 ? 'warn' : 'ok',
      ...(pendingApprovals.length > 0
        ? {
            action: {
              kind: 'approvals' as const,
              labelKey: 'chat.digest.reviewApprovals',
              ...(topApprovalId ? { ref: topApprovalId } : {}),
            },
          }
        : awaitingInput.length + awaitingConfirm.length > 0
          ? { action: { kind: 'tasks' as const, labelKey: 'chat.digest.openTasks' } }
          : {}),
    },
    {
      id: 'failed',
      labelKey: 'chat.digest.label.failed',
      value: countItems(failed.length, failed.map((task) => seedLabel(task.title, t))),
      tone: failed.length > 0 ? 'danger' : 'ok',
      ...(failed.length > 0
        ? { action: { kind: 'task' as const, labelKey: 'chat.digest.openTask', ref: failed[failed.length - 1]!.id } }
        : {}),
    },
    {
      id: 'connections',
      labelKey: 'chat.digest.label.connections',
      value: t('chat.digest.connectionsValue', { real: realNames, demo: demoNames }),
      tone: missingCore.length > 0 ? 'warn' : 'ok',
      ...(missingCore.length > 0
        ? { action: { kind: 'credentials' as const, labelKey: 'chat.digest.connect', ref: missingCore[0] } }
        : {}),
    },
    {
      id: 'backup',
      labelKey: 'chat.digest.label.backup',
      value: state.backups[0]
        ? new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(state.backups[0].createdAt))
        : t('chat.brief.backupNone'),
      tone: state.backups.length === 0 ? 'warn' : 'ok',
      ...(state.backups.length === 0 ? { action: { kind: 'backup' as const, labelKey: 'chat.digest.makeBackup' } } : {}),
    },
  ];

  const approvalIds = sortedPending.slice(0, 2).map((approval) => approval.id);
  const taskIds = [...awaitingInput, ...failed, ...running, ...awaitingConfirm].slice(0, 2).map((task) => task.id);

  return {
    title,
    plain,
    rows,
    next,
    approvalIds,
    taskIds,
    flags: {
      pendingApprovals: pendingApprovals.length,
      missingConnections: missingCore.length > 0,
      noBackup: state.backups.length === 0,
      hasActiveOrWaiting: running.length + awaitingInput.length + awaitingConfirm.length + failed.length > 0,
    },
  };
}
