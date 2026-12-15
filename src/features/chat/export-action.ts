/**
 * Export the current conversation: desktop uses the native save dialog (IPC); the
 * browser preview triggers a real download via Blob. Returns a small outcome object so
 * the caller can toast honestly (saved / downloaded / canceled / failed).
 */
import type { OmniStore } from '../../core/store/store';
import { buildSessionExport } from '../../core/chat/export';

export interface ExportOutcome {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  file?: string;
  error?: string;
}

export async function exportSession(store: OmniStore, sessionId: string | null): Promise<ExportOutcome> {
  if (!sessionId) return { ok: false, error: 'NO_SESSION' };
  const data = buildSessionExport(store.state, sessionId, (key, params) => store.t(key, params));
  if (!data) return { ok: false, error: 'NO_SESSION' };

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
    const blob = new Blob([data.content], { type: 'text/markdown;charset=utf-8' });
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
