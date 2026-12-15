/**
 * OS notification shaping (desktop shell). Pure helpers so the quiet-hours / DND rules
 * and the bounded title/body text are unit-tested separately from Electron.
 */
import type { Notification } from '../types';

type Translate = (key: string, params?: Record<string, string | number>) => string;

export interface OsNotification {
  title: string;
  body?: string;
  tag?: string;
}

export interface NotifyPrefs {
  enabled: boolean;
  dnd: boolean;
  quietFrom: string;
  quietTo: string;
}

const TITLE_LIMIT = 120;
const BODY_LIMIT = 300;

/** Localize a notification like the in-app panel does, bounded for the OS banner. */
export function buildOsNotification(input: Notification, t: Translate): OsNotification | null {
  if (!input.titleKey || !input.titleKey.trim()) return null;
  const rawTitle = t(input.titleKey);
  const titleText = rawTitle && rawTitle !== input.titleKey ? rawTitle : input.titleKey;
  const paramLine = input.params ? Object.values(input.params).map(String).join(' · ') : '';
  const title = [titleText, paramLine].filter(Boolean).join(' · ').slice(0, TITLE_LIMIT).trim();
  if (!title) return null;
  const rawBody = input.bodyKey ? t(input.bodyKey, input.params) : '';
  const body = (rawBody && rawBody !== input.bodyKey ? rawBody : '').slice(0, BODY_LIMIT);
  const tag = input.sourceRef?.id ? `${input.sourceRef.kind}:${input.sourceRef.id}` : undefined;
  return { title, ...(body ? { body } : {}), ...(tag ? { tag } : {}) };
}

function minutes(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours > 23 || mins > 59) return null;
  return hours * 60 + mins;
}

/** Whether an OS banner should be shown right now (enabled + not DND + outside quiet hours). */
export function shouldSendOsNotification(prefs: NotifyPrefs | undefined, now = new Date()): boolean {
  if (!prefs || !prefs.enabled || prefs.dnd) return false;
  const from = minutes(prefs.quietFrom);
  const to = minutes(prefs.quietTo);
  if (from === null || to === null || from === to) return true;
  const current = now.getHours() * 60 + now.getMinutes();
  const quiet = from < to ? current >= from && current < to : current >= from || current < to;
  return !quiet;
}
