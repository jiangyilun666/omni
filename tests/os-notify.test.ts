/**
 * OS notification shaping: localized + bounded text for the native banner, and the
 * enabled / DND / quiet-hours rules that decide whether a banner is shown at all.
 */
import { describe, expect, it } from 'vitest';
import { buildOsNotification, shouldSendOsNotification } from '../src/core/notify/os';
import type { Notification } from '../src/core/types';

const base: Notification = {
  id: 'n1',
  type: 'approval',
  titleKey: 'notif.approval',
  params: { agent: 'Ada', action: '合并 PR' },
  read: false,
  createdAt: 1,
};

const t = (key: string, params?: Record<string, string | number>) => {
  const map: Record<string, string> = {
    'notif.approval': '需要你审批',
    'notif.approvalBody': '{agent} 想执行“{action}”',
  };
  const raw = map[key] ?? key;
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`));
};

describe('buildOsNotification', () => {
  it('localizes the title, appends params like the panel, and resolves the body', () => {
    const built = buildOsNotification({ ...base, bodyKey: 'notif.approvalBody', sourceRef: { kind: 'task', id: 'task-1' } }, t);
    expect(built).toEqual({
      title: '需要你审批 · Ada · 合并 PR',
      body: 'Ada 想执行“合并 PR”',
      tag: 'task:task-1',
    });
  });

  it('falls back to the key when copy is missing, and omits empty bodies/tags', () => {
    const built = buildOsNotification({ ...base, titleKey: 'notif.unknown' }, t);
    expect(built).toEqual({ title: 'notif.unknown · Ada · 合并 PR' });
    expect(buildOsNotification({ ...base, titleKey: '' }, t)).toBeNull();
  });

  it('bounds title and body for the OS banner', () => {
    const long = buildOsNotification(
      { ...base, titleKey: 'T'.repeat(200), params: { a: 'p'.repeat(200) }, bodyKey: 'notif.approvalBody', sourceRef: { kind: 'none', id: 'x' } },
      t,
    );
    expect(long?.title.length).toBeLessThanOrEqual(120);
    expect(long?.body?.length).toBeLessThanOrEqual(300);
    expect(long?.tag).toBe('none:x');
  });
});

describe('shouldSendOsNotification', () => {
  const prefs = { enabled: true, dnd: false, quietFrom: '22:00', quietTo: '08:00' };
  const at = (hours: number, mins: number) => new Date(2026, 11, 15, hours, mins);

  it('honours the switch and DND', () => {
    expect(shouldSendOsNotification({ ...prefs, enabled: false }, at(12, 0))).toBe(false);
    expect(shouldSendOsNotification({ ...prefs, dnd: true }, at(12, 0))).toBe(false);
    expect(shouldSendOsNotification(undefined, at(12, 0))).toBe(false);
    expect(shouldSendOsNotification(prefs, at(12, 0))).toBe(true);
  });

  it('handles quiet hours that cross midnight and invalid/equal ranges', () => {
    expect(shouldSendOsNotification(prefs, at(23, 30))).toBe(false);
    expect(shouldSendOsNotification(prefs, at(7, 59))).toBe(false);
    expect(shouldSendOsNotification(prefs, at(8, 0))).toBe(true);
    expect(shouldSendOsNotification(prefs, at(21, 59))).toBe(true);
    expect(shouldSendOsNotification({ enabled: true, dnd: false, quietFrom: '09:00', quietTo: '17:00' }, at(12, 0))).toBe(false);
    expect(shouldSendOsNotification({ enabled: true, dnd: false, quietFrom: '09:00', quietTo: '17:00' }, at(17, 0))).toBe(true);
    expect(shouldSendOsNotification({ enabled: true, dnd: false, quietFrom: '08:00', quietTo: '08:00' }, at(8, 0))).toBe(true);
    expect(shouldSendOsNotification({ enabled: true, dnd: false, quietFrom: 'bad', quietTo: '08:00' }, at(23, 0))).toBe(true);
  });
});
