/**
 * Attachment / payload DoS guard — §7.10.
 *
 * Limits are configurable but the defaults are the spec's: 20 MB per file,
 * 10 files, MIME allowlist, 10 s parse timeout, compression-ratio bomb check.
 */
import type { Attachment } from '../types';

export interface AttachmentLimits {
  maxFileBytes: number;
  maxFiles: number;
  allowedMime: readonly string[];
  maxTotalBytes: number;
  parseTimeoutMs: number;
  maxCompressionRatio: number;
  maxNameLength: number;
}

export const DEFAULT_ATTACHMENT_LIMITS: AttachmentLimits = {
  maxFileBytes: 20 * 1024 * 1024,
  maxFiles: 10,
  maxTotalBytes: 60 * 1024 * 1024,
  allowedMime: [
    'text/plain',
    'text/markdown',
    'text/csv',
    'application/json',
    'application/pdf',
    'image/png',
    'image/jpeg',
    'image/webp',
    'application/zip',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
  parseTimeoutMs: 10_000,
  maxCompressionRatio: 120,
  maxNameLength: 180,
};

export type AttachmentCode =
  | 'ATT_TOO_MANY'
  | 'ATT_TOO_LARGE'
  | 'ATT_TOTAL_TOO_LARGE'
  | 'ATT_TYPE_BLOCKED'
  | 'ATT_NAME_INVALID'
  | 'ATT_ZIP_BOMB';

export interface AttachmentIssue {
  code: AttachmentCode;
  fileName?: string;
  detail?: string;
}

export function validateAttachments(
  files: readonly Pick<Attachment, 'name' | 'mime' | 'size'>[],
  limits: AttachmentLimits = DEFAULT_ATTACHMENT_LIMITS,
): AttachmentIssue[] {
  const issues: AttachmentIssue[] = [];
  if (files.length > limits.maxFiles) issues.push({ code: 'ATT_TOO_MANY', detail: `${files.length}/${limits.maxFiles}` });

  let total = 0;
  for (const file of files) {
    total += file.size;
    if (file.size > limits.maxFileBytes) {
      issues.push({ code: 'ATT_TOO_LARGE', fileName: file.name, detail: `${Math.round(file.size / 1024 / 1024)}MB` });
    }
    if (!limits.allowedMime.includes(file.mime)) {
      issues.push({ code: 'ATT_TYPE_BLOCKED', fileName: file.name, detail: file.mime });
    }
    if (!file.name.trim() || file.name.length > limits.maxNameLength || /[\\/]/.test(file.name)) {
      issues.push({ code: 'ATT_NAME_INVALID', fileName: file.name.slice(0, 40) });
    }
  }
  if (total > limits.maxTotalBytes) issues.push({ code: 'ATT_TOTAL_TOO_LARGE', detail: `${Math.round(total / 1024 / 1024)}MB` });
  return issues;
}

/** Zip-bomb heuristic: declared uncompressed size vs bytes on disk. */
export function checkCompressionRatio(
  compressedBytes: number,
  uncompressedBytes: number,
  limits: AttachmentLimits = DEFAULT_ATTACHMENT_LIMITS,
): AttachmentIssue | null {
  if (compressedBytes <= 0) return null;
  const ratio = uncompressedBytes / compressedBytes;
  if (ratio > limits.maxCompressionRatio) {
    return { code: 'ATT_ZIP_BOMB', detail: `${ratio.toFixed(0)}:1` };
  }
  return null;
}

/** Parse budgets are enforced by racing the parser against this deadline. */
export function withParseTimeout<T>(task: Promise<T>, limits: AttachmentLimits = DEFAULT_ATTACHMENT_LIMITS): Promise<T> {
  return Promise.race([
    task,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error('ATT_PARSE_TIMEOUT')), limits.parseTimeoutMs);
    }),
  ]);
}
