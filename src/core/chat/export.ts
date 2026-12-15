/**
 * Session export: turns one conversation (messages + its tasks/approvals) into a
 * Markdown document. Pure projection over real state so it can be unit-tested; the
 * actual saving is done by the desktop bridge (save dialog) or a browser download.
 */
import type { AppState } from '../store/store';
import { seedLabel } from '../i18n/seed';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export interface SessionExport {
  fileName: string;
  content: string;
}

export const EXPORT_MESSAGE_LIMIT = 8000;
export const EXPORT_TOTAL_LIMIT = 500_000;

function dateStamp(now: number): string {
  const date = new Date(now);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function stepStateKey(status: string): string | null {
  return ['done', 'pending', 'running', 'failed', 'awaitingApproval', 'skipped', 'rolledBack'].includes(status)
    ? `chat.export.stepState.${status}`
    : null;
}

export function buildSessionExport(state: AppState, sessionId: string, t: Translate, now = Date.now()): SessionExport | null {
  const session = state.sessions.find((entry) => entry.id === sessionId);
  if (!session) return null;
  const locale = state.settings.locale === 'zh' ? 'zh-CN' : 'en-US';
  const timeOf = (ts: number) =>
    new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));

  const sessionTitle = seedLabel(session.title, t);
  const messages = state.messages
    .filter((message) => message.sessionId === sessionId)
    .sort((left, right) => left.createdAt - right.createdAt);
  const tasks = state.tasks.filter((task) => task.sessionId === sessionId);
  const taskIds = new Set(tasks.map((task) => task.id));
  const approvals = state.approvals.filter((approval) => taskIds.has(approval.taskId));

  const lines: string[] = [];
  lines.push(t('chat.export.heading', { title: sessionTitle }));
  lines.push('');
  lines.push(
    t('chat.export.meta', {
      time: timeOf(now),
      messages: messages.length,
      tasks: tasks.length,
      approvals: approvals.length,
    }),
  );
  lines.push('');

  lines.push(t('chat.export.conversation'));
  lines.push('');
  if (messages.length === 0) {
    lines.push(t('chat.export.noMessages'));
    lines.push('');
  }
  for (const message of messages) {
    const role =
      message.role === 'user'
        ? t('chat.export.roleUser')
        : message.role === 'system'
          ? t('chat.export.roleSystem')
          : t('chat.export.roleAssistant');
    lines.push(`### ${role} · ${timeOf(message.createdAt)}`);
    lines.push('');
    const body = message.content.length > EXPORT_MESSAGE_LIMIT ? `${message.content.slice(0, EXPORT_MESSAGE_LIMIT)}…` : message.content;
    lines.push(body);
    lines.push('');
  }

  if (tasks.length > 0) {
    lines.push(t('chat.export.tasks'));
    lines.push('');
    for (const task of tasks) {
      const done = task.steps.filter((step) => step.status === 'done').length;
      lines.push(
        t('chat.export.taskLine', {
          title: seedLabel(task.title, t),
          status: t(`status.${task.status}`),
          risk: t(`risk.${task.riskLevel}`),
          done,
          total: task.steps.length,
        }),
      );
      for (const step of task.steps) {
        const key = stepStateKey(step.status);
        const statusLabel = key ? t(key) : step.status;
        lines.push(t('chat.export.stepLine', { index: step.index + 1, title: t(step.titleKey), status: statusLabel }));
      }
      lines.push('');
    }
  }

  if (approvals.length > 0) {
    lines.push(t('chat.export.approvals'));
    lines.push('');
    for (const approval of approvals) {
      const task = tasks.find((entry) => entry.id === approval.taskId);
      const step = task?.steps.find((entry) => entry.id === approval.stepId);
      lines.push(
        t('chat.export.approvalLine', {
          action: step ? t(step.titleKey) : approval.stepId,
          risk: t(`risk.${approval.riskLevel}`),
          status: t(`approvalStatus.${approval.status}`),
        }),
      );
    }
    lines.push('');
  }

  let content = lines.join('\n');
  if (content.length > EXPORT_TOTAL_LIMIT) content = `${content.slice(0, EXPORT_TOTAL_LIMIT)}\n…`;
  return { fileName: `omni-chat-${dateStamp(now)}.md`, content };
}
