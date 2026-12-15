/**
 * Encrypted workspace backups: passphrase-sealed snapshots (AES-256-GCM / PBKDF2 via
 * WebCrypto), real restore that replaces the workspace, audit-chain checks and honest
 * failure modes (wrong passphrase, tampered blob, invalid snapshot, broken audit chain,
 * legacy entries without data).
 */
import { describe, expect, it } from 'vitest';
import { OmniStore } from '../src/core/store/store';
import { buildBackupSnapshot, openBackup, sealBackup } from '../src/core/store/backup';
import { sealSecret } from '../src/core/security/vault';
import type { Backup } from '../src/core/types';
import '../src/core/i18n/base';
import '../src/app/shell-strings';
import '../src/features/chat/strings';

const PASS = 'correct-horse-battery';
const makeStore = () => new OmniStore({ persist: false, now: Date.now() });

async function waitForBackup(store: OmniStore, passphrase = PASS) {
  const result = await store.createBackup(passphrase);
  if (!result.ok) throw new Error(`createBackup failed: ${result.error}`);
  return result.backup;
}

describe('encrypted backups', () => {
  it('creates a real sealed backup: no plaintext snapshot, correct size, audit entry', async () => {
    const store = makeStore();
    const before = store.state.sessions.length;
    const backup = await waitForBackup(store);
    expect(backup.encrypted).toBe(true);
    expect(typeof backup.blob).toBe('string');
    expect(backup.sizeBytes).toBeGreaterThan(100);
    expect(store.state.backups[0]?.id).toBe(backup.id);
    // The blob is ciphertext: no demo/task text and no credential vault references leak.
    expect(backup.blob).not.toContain('Triage the inbox');
    expect(backup.blob).not.toContain('vault:');
    const audit = store.state.audit.find((event) => event.action === 'backup.create');
    expect(audit).toMatchObject({ resource: backup.id, result: 'success' });
    const snapshot = await openBackup(backup.blob!, PASS, 3);
    expect(snapshot.sessions.length).toBe(before);
    expect(snapshot.tasks.length).toBe(store.state.tasks.length);
    expect(snapshot.audit.length).toBeGreaterThan(0);
    // Credential records may only carry vault references, never a token value.
    expect(JSON.stringify(snapshot.credentials)).not.toMatch(/ghp_|secret_|token_/);
  });

  it('restores the workspace from a backup after local changes', async () => {
    const store = makeStore();
    const sessionsBefore = store.state.sessions.length;
    const tasksBefore = store.state.tasks.length;
    const backup = await waitForBackup(store);
    store.newSession();
    store.setLocale('zh');
    expect(store.state.sessions.length).toBe(sessionsBefore + 1);
    store.sendPrompt('给张三发微信消息：今晚聚餐', 'agent-ada');
    store.tick(Date.now() + 1000);
    const result = await store.restoreBackup(backup.id, PASS);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.restored.sessions).toBe(sessionsBefore);
      expect(result.restored.tasks).toBe(tasksBefore);
    }
    expect(store.state.sessions.length).toBe(sessionsBefore);
    expect(store.state.tasks.length).toBe(tasksBefore);
    expect(store.state.settings.locale).toBe('en');
    expect(store.state.runtime.jobs).toEqual([]);
    expect(store.state.runtime.pending ?? []).toEqual([]);
    expect(store.state.ui.route).toBe('chat');
    // The backup list (including the backup just restored) is preserved.
    expect(store.state.backups.some((entry) => entry.id === backup.id)).toBe(true);
    const restoreEvent = store.state.audit.find((event) => event.action === 'backup.restore');
    expect(restoreEvent).toMatchObject({ resource: backup.id, result: 'success' });
    expect(store.state.auditVerdict.ok).toBe(true);
  });

  it('refuses a wrong passphrase and a tampered blob without touching the workspace', async () => {
    const store = makeStore();
    const backup = await waitForBackup(store);
    store.newSession();
    const sessions = store.state.sessions.length;
    const wrong = await store.restoreBackup(backup.id, 'definitely-wrong-passphrase');
    expect(wrong).toMatchObject({ ok: false, error: 'BACKUP_BAD_PASSPHRASE' });
    expect(store.state.sessions.length).toBe(sessions);
    const tampered: Backup = { ...backup, blob: backup.blob!.replace(/"ciphertext":"(.)/, (_, ch) => `"ciphertext":"${ch === 'A' ? 'B' : 'A'}`) };
    store.state.backups = [tampered, ...store.state.backups];
    const tamperedResult = await store.restoreBackup(tampered.id, PASS);
    expect(tamperedResult.ok).toBe(false);
    expect(store.state.sessions.length).toBe(sessions);
  });

  it('rejects short passphrases and legacy entries without snapshot data', async () => {
    const store = makeStore();
    const short = await store.createBackup('short');
    expect(short).toMatchObject({ ok: false, error: 'BACKUP_PASSPHRASE_TOO_SHORT' });
    expect(store.state.backups.length).toBe(0);
    const demo: Backup = {
      id: 'backup-demo',
      createdAt: Date.now(),
      encrypted: true,
      scope: 'workspace + settings + memory',
      location: '~/Omni/backups/demo.omni',
      restoreKeyRef: 'key-demo',
      sizeBytes: 1234,
    };
    store.state.backups = [demo];
    expect(await store.restoreBackup('backup-demo', PASS)).toMatchObject({ ok: false, error: 'BACKUP_NOT_RESTORABLE' });
    expect(await store.restoreBackup('missing', PASS)).toMatchObject({ ok: false, error: 'BACKUP_NOT_FOUND' });
  });

  it('rejects a validly encrypted snapshot with a broken shape or broken audit chain', async () => {
    const store = makeStore();
    const snapshot = buildBackupSnapshot(store.state);
    const sealedBadShape = await sealSecret(JSON.stringify({ schemaVersion: 3, sessions: 'nope' }), { passphrase: PASS });
    const tamperedAudit = JSON.parse(JSON.stringify(snapshot)) as typeof snapshot;
    const target = tamperedAudit.audit[0];
    if (target) target.resource = `${target.resource}-edited`;
    const sealedBadAudit = await sealSecret(JSON.stringify(tamperedAudit), { passphrase: PASS });
    const makeBackup = (id: string, blob: string): Backup => ({
      id,
      createdAt: Date.now(),
      encrypted: true,
      scope: 'workspace + settings + memory',
      location: `~/Omni/backups/${id}.omni`,
      restoreKeyRef: `key-${id}`,
      sizeBytes: blob.length,
      blob,
    });
    store.state.backups = [makeBackup('bad-shape', JSON.stringify(sealedBadShape)), makeBackup('bad-audit', JSON.stringify(sealedBadAudit))];
    expect(await store.restoreBackup('bad-shape', PASS)).toMatchObject({ ok: false, error: 'BACKUP_SNAPSHOT_INVALID' });
    expect(await store.restoreBackup('bad-audit', PASS)).toMatchObject({ ok: false, error: 'BACKUP_AUDIT_INVALID' });
    expect(store.state.audit.some((event) => event.action === 'backup.restore')).toBe(false);
  });

  it('sealBackup/openBackup round-trip and blob validation', async () => {
    const store = makeStore();
    const snapshot = buildBackupSnapshot(store.state);
    const { blob } = await sealBackup(snapshot, PASS);
    await expect(sealBackup(snapshot, 'short')).rejects.toMatchObject({ code: 'BACKUP_PASSPHRASE_TOO_SHORT' });
    const opened = await openBackup(blob, PASS, 3);
    expect(opened.schemaVersion).toBe(3);
    expect(opened.settings.locale).toBe('en');
    await expect(openBackup('not-json', PASS, 3)).rejects.toMatchObject({ code: 'BACKUP_BLOB_INVALID' });
  });
});
