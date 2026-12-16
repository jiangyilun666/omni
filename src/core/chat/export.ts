/**
 * Session export: turns one conversation (messages + its tasks/approvals) into a
 * Markdown document. Pure projection over real state so it can be unit-tested; the
 * actual saving is done by the desktop bridge (save dialog) or a browser download.
 *
 * Batch export reuses the per-session Markdown builder and adds a structured JSON
 * bundle. Neither path reads store internals: only the supplied sessions, messages,
 * and (for Markdown) their tasks/approvals. Attachment contents are never exported.
 */
import type { Approval, Message, Session, Task } from '../types';
import { seedLabel } from '../i18n/seed';
import { translate } from '../i18n';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export interface SessionExport {
  fileName: string;
  content: string;
}

export const EXPORT_MESSAGE_LIMIT = 8000;
export const EXPORT_TOTAL_LIMIT = 500_000;

export type BatchExportFormat = 'markdown' | 'json';

/**
 * Minimal slice of workspace state the exporter reads. `AppState` satisfies it, and the
 * batch builder can supply only sessions/messages (no tasks or approvals) without
 * fabricating the rest of the store.
 */
export interface SessionExportSource {
  sessions: readonly Session[];
  messages: readonly Message[];
  tasks?: readonly Task[];
  approvals?: readonly Approval[];
  settings?: { locale: string };
}

export interface BatchExportInput {
  sessions: readonly Session[];
  messages: readonly Message[];
  format: BatchExportFormat;
  /** Document locale; defaults to 'en'. Drives headings, date format and the JSON title. */
  locale?: 'en' | 'zh';
  now?: number;
  /** Translator; defaults to the registered i18n tables for `locale`. */
  t?: Translate;
  /** Optional task/approval rows so per-session Markdown keeps its existing sections. */
  tasks?: readonly Task[];
  approvals?: readonly Approval[];
}

export interface BatchExportResult extends SessionExport {
  format: BatchExportFormat;
  sessionCount: number;
  messageCount: number;
}

function dateStamp(now: number): string {
  const date = new Date(now);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function dayStamp(now: number): string {
  const date = new Date(now);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

function stepStateKey(status: string): string | null {
  return ['done', 'pending', 'running', 'failed', 'awaitingApproval', 'skipped', 'rolledBack'].includes(status)
    ? `chat.export.stepState.${status}`
    : null;
}

export function buildSessionExport(state: SessionExportSource, sessionId: string, t: Translate, now = Date.now()): SessionExport | null {
  const session = state.sessions.find((entry) => entry.id === sessionId);
  if (!session) return null;
  const locale = state.settings?.locale === 'zh' ? 'zh-CN' : 'en-US';
  const timeOf = (ts: number) =>
    new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));

  const sessionTitle = seedLabel(session.title, t);
  const messages = state.messages
    .filter((message) => message.sessionId === sessionId)
    .sort((left, right) => left.createdAt - right.createdAt);
  const tasks = (state.tasks ?? []).filter((task) => task.sessionId === sessionId);
  const taskIds = new Set(tasks.map((task) => task.id));
  const approvals = (state.approvals ?? []).filter((approval) => taskIds.has(approval.taskId));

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

function compareSessions(left: Session, right: Session): number {
  return right.updatedAt - left.updatedAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function compareMessages(left: Message, right: Message): number {
  return left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

/**
 * Build one export for several sessions.
 *
 * - Ordering is deterministic: sessions by `updatedAt` descending (id ascending as the
 *   tie-breaker); messages inside each session by `createdAt` ascending. Messages that
 *   belong to a session not in the input are ignored.
 * - Markdown: a localized document heading/summary, then each session's existing
 *   Markdown export separated by a horizontal rule. An empty session list still yields
 *   a valid header-only document.
 * - JSON: `{ version: 1, exportedAt, sessions: [...] }` with the fields listed below.
 *   Attachments are reduced to `{ name, mime, size }` — previews, text and base64 never
 *   appear. `exportedAt` is an ISO string; session/message timestamps stay epoch ms.
 */
export function buildBatchExport(input: BatchExportInput): BatchExportResult {
  const now = input.now ?? Date.now();
  const locale = input.locale ?? 'en';
  const t: Translate = input.t ?? ((key, params) => translate(locale, key, params));
  const sessions = [...input.sessions].sort(compareSessions);
  const messages = input.messages;
  const sessionIds = new Set(sessions.map((session) => session.id));
  const messageCount = messages.filter((message) => sessionIds.has(message.sessionId)).length;
  const fileBase = `omni-sessions-${dayStamp(now)}`;
  const localeTag = locale === 'zh' ? 'zh-CN' : 'en-US';
  const timeOf = (ts: number) =>
    new Intl.DateTimeFormat(localeTag, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));

  if (input.format === 'json') {
    const bundle = {
      version: 1,
      exportedAt: new Date(now).toISOString(),
      sessions: sessions.map((session) => ({
        id: session.id,
        title: seedLabel(session.title, t),
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        archived: session.archived,
        messages: messages
          .filter((message) => message.sessionId === session.id)
          .sort(compareMessages)
          .map((message) => ({
            id: message.id,
            role: message.role,
            content: message.content,
            createdAt: message.createdAt,
            // Metadata only: attachment previews/text/base64 never leave the store.
            attachments: message.attachments.map((attachment) => ({
              name: attachment.name,
              mime: attachment.mime,
              size: attachment.size,
            })),
          })),
      })),
    };
    return {
      fileName: `${fileBase}.json`,
      content: JSON.stringify(bundle, null, 2),
      format: 'json',
      sessionCount: sessions.length,
      messageCount,
    };
  }

  const source: SessionExportSource = {
    sessions,
    messages,
    tasks: input.tasks ?? [],
    approvals: input.approvals ?? [],
    settings: { locale },
  };
  const lines: string[] = [];
  lines.push(t('history.export.docHeading'));
  lines.push('');
  lines.push(t('history.export.docMeta', { time: timeOf(now), sessions: sessions.length, messages: messageCount }));
  let emitted = 0;
  for (const session of sessions) {
    const section = buildSessionExport(source, session.id, t, now);
    if (!section) continue;
    if (emitted > 0) {
      lines.push('');
      lines.push('---');
    }
    lines.push('');
    lines.push(section.content);
    emitted += 1;
  }
  lines.push('');
  return {
    fileName: `${fileBase}.md`,
    content: lines.join('\n'),
    format: 'markdown',
    sessionCount: sessions.length,
    messageCount,
  };
}
