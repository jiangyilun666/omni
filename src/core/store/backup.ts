/**
 * Encrypted workspace backups.
 *
 * A backup is a JSON snapshot of the workspace sealed with AES-256-GCM using a key
 * derived from the user's backup passphrase (PBKDF2-SHA256, 310k iterations — the same
 * primitive as the credential vault). The sealed blob lives inside the `Backup` record
 * itself, so a backup survives a reload without any extra storage; credential tokens are
 * never part of a snapshot (only their vault references are).
 */
import { openSecret, sealSecret, type SealedSecret } from '../security/vault';
import type { AppState } from './store';

export const BACKUP_SNAPSHOT_KEYS = [
  'sessions',
  'messages',
  'plans',
  'tasks',
  'approvals',
  'snapshots',
  'approvalRules',
  'skills',
  'credentials',
  'memories',
  'audit',
  'notifications',
  'flows',
  'models',
  'networkExits',
  'shortcuts',
  'settings',
] as const;

export const MIN_BACKUP_PASSPHRASE = 8;

export type BackupSnapshot = { schemaVersion: number } & Pick<AppState, (typeof BACKUP_SNAPSHOT_KEYS)[number]>;

export type BackupErrorCode =
  | 'BACKUP_PASSPHRASE_TOO_SHORT'
  | 'BACKUP_CRYPTO_UNAVAILABLE'
  | 'BACKUP_BLOB_INVALID'
  | 'BACKUP_BAD_PASSPHRASE'
  | 'BACKUP_SNAPSHOT_INVALID';

export class BackupError extends Error {
  readonly code: BackupErrorCode;
  constructor(code: BackupErrorCode) {
    super(code);
    this.name = 'BackupError';
    this.code = code;
  }
}

const enc = new TextEncoder();

export function buildBackupSnapshot(state: AppState): BackupSnapshot {
  const snapshot = { schemaVersion: state.schemaVersion } as Record<string, unknown>;
  for (const key of BACKUP_SNAPSHOT_KEYS) {
    snapshot[key] = state[key];
  }
  return snapshot as unknown as BackupSnapshot;
}

export function validateBackupSnapshot(value: unknown, expectedSchemaVersion?: number): value is BackupSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.schemaVersion !== 'number') return false;
  if (expectedSchemaVersion !== undefined && record.schemaVersion !== expectedSchemaVersion) return false;
  const arrays = [
    'sessions', 'messages', 'tasks', 'approvals', 'snapshots', 'approvalRules', 'skills', 'credentials',
    'memories', 'audit', 'notifications', 'flows', 'models', 'networkExits',
  ];
  for (const key of arrays) {
    if (!Array.isArray(record[key])) return false;
  }
  for (const key of ['plans', 'settings']) {
    const value = record[key];
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  }
  return true;
}

export async function sealBackup(snapshot: BackupSnapshot, passphrase: string): Promise<{ blob: string; sizeBytes: number }> {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_BACKUP_PASSPHRASE) {
    throw new BackupError('BACKUP_PASSPHRASE_TOO_SHORT');
  }
  if (!globalThis.crypto?.subtle) throw new BackupError('BACKUP_CRYPTO_UNAVAILABLE');
  try {
    const sealed = await sealSecret(JSON.stringify(snapshot), { passphrase });
    const blob = JSON.stringify(sealed);
    return { blob, sizeBytes: enc.encode(blob).length };
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError('BACKUP_CRYPTO_UNAVAILABLE');
  }
}

export async function openBackup(blob: string, passphrase: string, expectedSchemaVersion?: number): Promise<BackupSnapshot> {
  let sealed: SealedSecret;
  try {
    const parsed = JSON.parse(blob) as unknown;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed as SealedSecret).alg !== 'AES-GCM' ||
      typeof (parsed as SealedSecret).ciphertext !== 'string' ||
      typeof (parsed as SealedSecret).iv !== 'string' ||
      typeof (parsed as SealedSecret).salt !== 'string'
    ) {
      throw new Error('shape');
    }
    sealed = parsed as SealedSecret;
  } catch {
    throw new BackupError('BACKUP_BLOB_INVALID');
  }
  let plaintext: string;
  try {
    plaintext = await openSecret(sealed, { passphrase });
  } catch {
    // Wrong passphrase and a tampered blob are indistinguishable under AES-GCM auth.
    throw new BackupError('BACKUP_BAD_PASSPHRASE');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new BackupError('BACKUP_SNAPSHOT_INVALID');
  }
  if (!validateBackupSnapshot(parsed, expectedSchemaVersion)) throw new BackupError('BACKUP_SNAPSHOT_INVALID');
  return parsed;
}
