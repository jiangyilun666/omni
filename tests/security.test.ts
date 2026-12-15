import { describe, expect, it } from 'vitest';
import { canonicalJson, fingerprint, sha256Hex, toHex, utf8Bytes } from '../src/core/lib/hash';
import { appendAuditEvent, computeAnchor, maskParams, verifyAuditChain } from '../src/core/security/audit';
import { guardPath, isInside, normalizePath } from '../src/core/policy/paths';
import {
  configuredBaseHosts,
  isPrivateHost,
  validateConfiguredBase,
  validateDynamicUrl,
} from '../src/core/policy/ssrf';
import { checkCompressionRatio, validateAttachments } from '../src/core/policy/attachments';
import { maskToken, openSecret, rotateSecret, sealSecret } from '../src/core/security/vault';
import type { AuditEvent } from '../src/core/types';

describe('hashing (§7.7 / §8.3)', () => {
  it('matches the published SHA-256 vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('The quick brown fox jumps over the lazy dog')).toBe(
      'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592',
    );
    expect(toHex(utf8Bytes('abc'))).toBe('616263');
  });

  it('canonical JSON ignores key order so a TOCTOU check does not false-positive', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(fingerprint({ a: 1, b: 2 })).toBe(fingerprint({ b: 2, a: 1 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });
});

describe('audit chain (§7.7)', () => {
  const build = (): AuditEvent[] => {
    let chain: AuditEvent[] = [];
    const push = (input: Parameters<typeof appendAuditEvent>[1]) => {
      const event = appendAuditEvent(chain, input);
      chain = [...chain, event];
    };
    push({ actor: 'you', agent: 'agent-ada', action: 'pr.review', resource: '#412', params: { token: 'ghp_secret_should_never_persist' }, result: 'success', ts: 1 });
    push({ actor: 'you', agent: 'agent-maya', action: 'mail.archive', resource: 'inbox', params: { count: 31 }, result: 'success', ts: 2 });
    push({ actor: 'system', agent: 'agent-nova', action: 'estop.engage', resource: 'workspace', params: {}, result: 'success', ts: 3 });
    return chain;
  };

  it('verifies an untouched chain', () => {
    expect(verifyAuditChain(build())).toEqual({ ok: true, checked: 3 });
  });

  it('redacts secrets before they are written, not just in the UI', () => {
    const chain = build();
    const first = chain[0] as AuditEvent;
    expect(JSON.stringify(first)).not.toContain('ghp_secret_should_never_persist');
    expect(String(first.paramsMasked.token)).toMatch(/^redacted:[0-9a-f]{8}$/);
  });

  it('detects an edited record and reports where the chain broke', () => {
    const chain = build();
    const tampered = chain.map((event) => (event.seq === 2 ? { ...event, resource: 'somewhere-else' } : event));
    const verdict = verifyAuditChain(tampered);
    expect(verdict.ok).toBe(false);
    expect(verdict.brokenAtSeq).toBe(2);
    expect(verdict.reason).toBe('hash-mismatch');
  });

  it('detects a deleted record through the sequence and prev-hash link', () => {
    const chain = build();
    const deleted = chain.filter((event) => event.seq !== 2);
    const verdict = verifyAuditChain(deleted);
    expect(verdict.ok).toBe(false);
    expect(verdict.brokenAtSeq).toBe(3);
  });

  it('exposes an anchor root but does not pretend it is externally anchored', () => {
    const anchor = computeAnchor(build());
    expect(anchor.count).toBe(3);
    expect(anchor.root).toHaveLength(64);
    expect(anchor.anchoredExternally).toBe(false);
  });

  it('masks nested secret-looking keys', () => {
    const masked = maskParams({ headers: { authorization: 'Bearer xyz', accept: 'json' }, refreshToken: 'abc', count: 2 });
    expect(String((masked.headers as Record<string, unknown>).authorization)).toMatch(/^redacted:/);
    expect((masked.headers as Record<string, unknown>).accept).toBe('json');
    expect(String(masked.refreshToken)).toMatch(/^redacted:/);
    expect(masked.count).toBe(2);
  });
});

describe('SSRF — two URL classes (§7.11 / §13.0)', () => {
  it('allows an intranet base URL the user configured themselves', () => {
    expect(validateConfiguredBase('http://10.0.0.4:3000/gitea').ok).toBe(true);
    expect(validateConfiguredBase('https://gitea.acme.internal').ok).toBe(true);
  });

  it('still refuses dangerous shapes for a configured base', () => {
    expect(validateConfiguredBase('file:///etc/passwd').code).toBe('SSRF_PROTOCOL');
    expect(validateConfiguredBase('https://user:pass@host/x').code).toBe('SSRF_CREDENTIALS_IN_URL');
    expect(validateConfiguredBase('http://169.254.169.254/latest/meta-data').code).toBe('SSRF_METADATA_ENDPOINT');
  });

  it('blocks dynamically constructed private URLs', () => {
    for (const url of [
      'http://localhost:8080/admin',
      'http://127.0.0.1/',
      'http://10.1.2.3/',
      'http://192.168.1.1/',
      'http://172.20.0.1/',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/',
      'http://[fd00::1]/',
    ]) {
      const verdict = validateDynamicUrl(url);
      expect(verdict.ok, url).toBe(false);
    }
  });

  it('lets a dynamic URL reach the configured self-hosted base only', () => {
    const bases = configuredBaseHosts(['http://10.0.0.4:3000']);
    const allowed = validateDynamicUrl('http://10.0.0.4:3000/api/v1/repos', { configuredBaseHosts: bases });
    expect(allowed.ok).toBe(true);
    expect(allowed.viaConfiguredBase).toBe('10.0.0.4');
    const other = validateDynamicUrl('http://10.0.0.5:3000/api/v1/repos', { configuredBaseHosts: bases });
    expect(other.ok).toBe(false);
  });

  it('blocks DNS rebinding: a public name resolving to a private address', () => {
    const verdict = validateDynamicUrl('https://looks-public.example.com/hook', {
      resolve: () => ['127.0.0.1'],
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe('SSRF_PRIVATE_ADDRESS');
  });

  it('allows an ordinary public https URL', () => {
    expect(validateDynamicUrl('https://api.github.com/repos/acme/web', { resolve: () => ['140.82.121.6'] }).ok).toBe(true);
  });

  it('classifies hosts', () => {
    expect(isPrivateHost('localhost')).toBe(true);
    expect(isPrivateHost('foo.internal')).toBe(true);
    expect(isPrivateHost('192.168.0.1')).toBe(true);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('example.com')).toBe(false);
  });
});

describe('path safety (§7.11)', () => {
  it('normalises traversal attempts instead of clamping them', () => {
    expect(normalizePath('/root/workspace/../../etc/passwd')).toBe('/etc/passwd');
    expect(normalizePath('C:\\Users\\x\\..\\..\\windows')).toBe('C:/windows');
    expect(normalizePath('../../etc')).toBe('../../etc');
  });

  it('keeps inside checks lexical and case-insensitive on Windows', () => {
    expect(isInside('/root/workspace/a.txt', '/root/workspace')).toBe(true);
    expect(isInside('/root/workspacex/a.txt', '/root/workspace')).toBe(false);
    expect(isInside('C:\\Omni\\workspace\\a.txt', 'c:/omni/workspace')).toBe(true);
  });

  it('rejects escapes, null bytes and missing roots', () => {
    expect(guardPath('~/Omni/workspace/notes.md', ['~/Omni/workspace'])).toEqual({
      ok: true,
      resolved: '~/Omni/workspace/notes.md',
    });
    expect(guardPath('~/Omni/workspace/../../etc/passwd', ['~/Omni/workspace']).code).toBe('PATH_OUTSIDE_ROOTS');
    expect(guardPath('../../etc/passwd', ['~/Omni/workspace']).code).toBe('PATH_TRAVERSAL');
    expect(guardPath('/etc/passwd', ['~/Omni/workspace']).code).toBe('PATH_OUTSIDE_ROOTS');
    expect(guardPath('bad\0path', ['~/Omni/workspace']).code).toBe('PATH_INVALID');
    expect(guardPath('/tmp/x', []).code).toBe('PATH_OUTSIDE_ROOTS');
  });
});

describe('attachments (§7.10)', () => {
  it('accepts a normal file', () => {
    expect(validateAttachments([{ name: 'notes.md', mime: 'text/markdown', size: 2048 }])).toEqual([]);
  });

  it('rejects oversize, wrong type, too many and bad names', () => {
    const issues = validateAttachments([
      { name: 'huge.zip', mime: 'application/zip', size: 40 * 1024 * 1024 },
      { name: '../../etc/passwd', mime: 'text/plain', size: 10 },
      { name: 'weird.exe', mime: 'application/x-msdownload', size: 10 },
    ]);
    const codes = issues.map((issue) => issue.code);
    expect(codes).toContain('ATT_TOO_LARGE');
    expect(codes).toContain('ATT_TYPE_BLOCKED');
    expect(codes).toContain('ATT_NAME_INVALID');
  });

  it('detects a decompression bomb by ratio', () => {
    expect(checkCompressionRatio(1024, 1024 * 200)?.code).toBe('ATT_ZIP_BOMB');
    expect(checkCompressionRatio(1024, 1024 * 3)).toBeNull();
  });
});

describe('vault (§6.10 / §7.13)', () => {
  it('seals and opens with a passphrase-derived key', async () => {
    const sealed = await sealSecret('ghp_realtoken_value', { passphrase: 'correct horse battery staple' });
    expect(sealed.kdf).toBe('PBKDF2-SHA256');
    expect(sealed.ciphertext).not.toContain('ghp_realtoken_value');
    const opened = await openSecret(sealed, { passphrase: 'correct horse battery staple' });
    expect(opened).toBe('ghp_realtoken_value');
  });

  it('fails closed with the wrong passphrase', async () => {
    const sealed = await sealSecret('secret', { passphrase: 'right' });
    await expect(openSecret(sealed, { passphrase: 'wrong' })).rejects.toBeDefined();
  });

  it('rotates with a fresh IV', async () => {
    const passphrase = 'rotate-me';
    const first = await sealSecret('token', { passphrase });
    const second = await rotateSecret(first, { passphrase });
    expect(second.iv).not.toBe(first.iv);
    expect(await openSecret(second, { passphrase })).toBe('token');
  });

  it('never renders a full token', () => {
    expect(maskToken('ghp_abcdefghijklmnop')).not.toContain('ghp_abcdefghijklmnop');
    expect(maskToken('ghp_abcdefghijklmnop').startsWith('ghp_')).toBe(true);
    expect(maskToken('')).toBe('—');
  });
});
