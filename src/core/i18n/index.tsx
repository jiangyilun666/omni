/**
 * i18n runtime.
 *
 * Design goals that matter for a global product:
 *  - English is the default; `zh` is a complete second locale, not a partial one
 *    (a parity test fails the build when a key exists in one dictionary only),
 *  - features register their own tables next to their code, so parallel teams
 *    never edit one shared dictionary,
 *  - ICU-lite plurals + `Intl` number/date formatting, no hand-rolled "s" suffixes,
 *  - `t()` never throws: a missing key degrades to English, then to the key.
 */
import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { en, zh, type MessageKey } from './base';

export type Locale = 'en' | 'zh';
export const LOCALES: Locale[] = ['en', 'zh'];

export const LOCALE_LABEL: Record<Locale, string> = {
  en: 'English',
  zh: '简体中文',
};

type Dict = Record<string, string>;
type Tables = { en: Dict; zh: Dict };

const tables: Record<Locale, Dict> = { en: { ...en }, zh: { ...zh } };

/** Feature-scoped string tables; called at module import time. */
export function registerMessages(table: Tables): void {
  Object.assign(tables.en, table.en);
  Object.assign(tables.zh, table.zh);
}

const warnings = new Set<string>();

const PLURAL = /\{(\w+),\s*plural,\s*((?:[^{}]|\{[^{}]*\})*)\}/g;
const ALTERNATIVE = /(\w+)\s*\{([^{}]*)\}/g;

function applyPlurals(template: string, params: Record<string, string | number>, locale: Locale): string {
  if (!template.includes(', plural,')) return template;
  return template.replace(PLURAL, (whole, name: string, body: string) => {
    const value = Number(params[name]);
    if (!Number.isFinite(value)) return whole;
    const rules = new Intl.PluralRules(locale);
    const category = rules.select(value);
    const alternatives: Record<string, string> = {};
    for (const match of body.matchAll(ALTERNATIVE)) {
      const [, key, text] = match;
      if (key && text !== undefined) alternatives[key] = text;
    }
    const chosen = alternatives[category] ?? alternatives.other ?? alternatives.one ?? whole;
    return chosen.replace(/#/g, new Intl.NumberFormat(locale).format(value));
  });
}

function interpolate(template: string, params?: Record<string, string | number>, locale: Locale = 'en'): string {
  if (!params) return template;
  const withPlurals = applyPlurals(template, params, locale);
  return withPlurals.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
}

export function translate(
  locale: Locale,
  key: string,
  params?: Record<string, string | number>,
): string {
  const template = tables[locale][key] ?? tables.en[key];
  if (template === undefined) {
    if (import.meta.env?.DEV && !warnings.has(key)) {
      warnings.add(key);
      console.warn(`[i18n] missing key: ${key}`);
    }
    return key;
  }
  return interpolate(template, params, locale);
}

export function hasKey(locale: Locale, key: string): boolean {
  return tables[locale][key] !== undefined;
}

export function allKeys(): string[] {
  return Object.keys(tables.en);
}

export function dictionaryFor(locale: Locale): Dict {
  return tables[locale];
}

/* ------------------------------------------------------------------ React */

export interface I18nValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  formatNumber: (value: number) => string;
  formatDate: (value: number | Date, options?: Intl.DateTimeFormatOptions) => string;
  formatRelative: (value: number) => string;
}

export const I18nContext = createContext<I18nValue | null>(null);

export function createI18nValue(locale: Locale, setLocale: (locale: Locale) => void): I18nValue {
  const t = (key: string, params?: Record<string, string | number>) => translate(locale, key, params);
  const formatNumber = (value: number) => new Intl.NumberFormat(locale).format(value);
  const formatDate = (value: number | Date, options?: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', options ?? { dateStyle: 'medium' }).format(value);
  const formatRelative = (value: number) => {
    const diff = Date.now() - value;
    const minutes = Math.round(diff / 60000);
    if (minutes < 1) return t('common.justNow');
    if (minutes < 60) return t('common.minutesAgo', { n: minutes });
    const hours = Math.round(minutes / 60);
    if (hours < 24) return t('common.hoursAgo', { n: hours });
    const days = Math.round(hours / 24);
    if (days < 30) return t('common.daysAgo', { n: days });
    return formatDate(value);
  };
  return { locale, setLocale, t, formatNumber, formatDate, formatRelative };
}

export function I18nProvider({
  locale,
  setLocale,
  children,
}: {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  children: ReactNode;
}) {
  const value = useMemo(() => createI18nValue(locale, setLocale), [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside <I18nProvider>');
  return ctx;
}

export function useT(): I18nValue['t'] {
  return useI18n().t;
}

/** Helper for components that only need a stable translator. */
export function useTranslate(): (key: string, params?: Record<string, string | number>) => string {
  const { t } = useI18n();
  return useCallback((key, params) => t(key, params), [t]);
}

export type { MessageKey };
