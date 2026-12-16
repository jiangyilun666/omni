/**
 * Export conversations: desktop uses the native save dialog (IPC); the browser preview
 * triggers a real download via Blob. Returns a small outcome object so the caller can
 * toast honestly (saved / downloaded / canceled / failed).
 */
import type { OmniStore } from '../../core/store/store';
import { buildBatchExport, buildSessionExport, type BatchExportFormat, type SessionExport } from '../../core/chat/export';

export interface ExportOutcome {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  file?: string;
  error?: string;
}

async function saveExport(data: SessionExport, mime: string): Promise<ExportOutcome> {
  const bridge = typeof window !== 'undefined' ? window.omni?.saveTextFile : undefined;
  if (bridge) {
    try {
      const result = await bridge({ defaultName: data.fileName, content: data.content });
      if (result.ok) return { ok: true, path: result.path, file: data.fileName };
      return { ok: false, canceled: result.canceled, error: result.code };
    } catch {
      return { ok: false, error: 'EXPORT_FAILED' };
    }
  }

  // Browser preview: a real download, not a fake toast.
  try {
    const blob = new Blob([data.content], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = data.fileName;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { ok: true, file: data.fileName };
  } catch {
    return { ok: false, error: 'EXPORT_FAILED' };
  }
}

export async function exportSession(store: OmniStore, sessionId: string | null): Promise<ExportOutcome> {
  if (!sessionId) return { ok: false, error: 'NO_SESSION' };
  const data = buildSessionExport(store.state, sessionId, (key, params) => store.t(key, params));
  if (!data) return { ok: false, error: 'NO_SESSION' };
  return saveExport(data, 'text/markdown;charset=utf-8');
}

/**
 * Export several sessions as one Markdown document or JSON bundle. Empty selections and
 * selections whose ids no longer exist fail honestly instead of writing an empty file;
 * unknown ids mixed with real ones are skipped. Ordering follows the batch builder
 * (updatedAt descending), not the selection order.
 */
export async function exportSessions(
  store: OmniStore,
  sessionIds: readonly string[],
  format: BatchExportFormat,
): Promise<ExportOutcome> {
  const wanted = new Set(sessionIds);
  const sessions = store.state.sessions.filter((session) => wanted.has(session.id));
  if (sessions.length === 0) return { ok: false, error: 'NO_SESSIONS' };

  const data = buildBatchExport({
    sessions,
    messages: store.state.messages,
    tasks: store.state.tasks,
    approvals: store.state.approvals,
    format,
    locale: store.state.settings.locale,
    t: (key, params) => store.t(key, params),
  });
  const mime = format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8';
  return saveExport(data, mime);
}
