/**
 * Minimal five-field cron — enough for the §6.17 trigger presets, with a real
 * matcher so "next run" is computed rather than faked in the UI.
 *
 * Supported per field: `*`, `n`, `a-b`, `a-b/n`, `*\/n`, comma lists.
 */

export interface CronFields {
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
}

const LIMITS: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 6],
];

function parseField(raw: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const [rangePart, stepPart] = trimmed.split('/');
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) return null;
    let start = min;
    let end = max;
    const range = rangePart ?? '*';
    if (range !== '*') {
      const bounds = range.split('-');
      const first = Number(bounds[0]);
      if (!Number.isInteger(first)) return null;
      start = first;
      end = bounds.length > 1 ? Number(bounds[1]) : first;
      if (!Number.isInteger(end)) return null;
    }
    if (start < min || end > max || start > end) return null;
    for (let value = start; value <= end; value += step) out.add(value);
  }
  return out.size > 0 ? out : null;
}

export function parseCron(expression: string): CronFields | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets: Set<number>[] = [];
  for (let i = 0; i < 5; i += 1) {
    const limit = LIMITS[i];
    if (!limit) return null;
    const parsed = parseField(parts[i] as string, limit[0], limit[1]);
    if (!parsed) return null;
    sets.push(parsed);
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = sets as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  // Normalise 7 (Sunday) onto 0.
  if (dayOfWeek.has(7)) {
    dayOfWeek.delete(7);
    dayOfWeek.add(0);
  }
  return { minute, hour, dayOfMonth, month, dayOfWeek };
}

export function cronMatches(expression: string, date: Date): boolean {
  const fields = parseCron(expression);
  if (!fields) return false;
  return (
    fields.minute.has(date.getMinutes()) &&
    fields.hour.has(date.getHours()) &&
    fields.dayOfMonth.has(date.getDate()) &&
    fields.month.has(date.getMonth() + 1) &&
    fields.dayOfWeek.has(date.getDay())
  );
}

/** Next matching minute strictly after `from`, or null within the horizon. */
export function nextCronRun(expression: string, from: Date, horizonDays = 366): Date | null {
  const fields = parseCron(expression);
  if (!fields) return null;
  const candidate = new Date(from.getTime());
  candidate.setSeconds(0, 0);
  candidate.setMinutes(candidate.getMinutes() + 1);
  const limit = from.getTime() + horizonDays * 24 * 60 * 60 * 1000;
  while (candidate.getTime() <= limit) {
    if (
      fields.minute.has(candidate.getMinutes()) &&
      fields.hour.has(candidate.getHours()) &&
      fields.dayOfMonth.has(candidate.getDate()) &&
      fields.month.has(candidate.getMonth() + 1) &&
      fields.dayOfWeek.has(candidate.getDay())
    ) {
      return candidate;
    }
    candidate.setMinutes(candidate.getMinutes() + 1);
  }
  return null;
}

export const CRON_PRESETS = [
  { id: 'every15m', expression: '*/15 * * * *', labelKey: 'cron.every15m' },
  { id: 'hourly', expression: '0 * * * *', labelKey: 'cron.hourly' },
  { id: 'weekdays9', expression: '0 9 * * 1-5', labelKey: 'cron.weekdays9' },
  { id: 'daily18', expression: '0 18 * * *', labelKey: 'cron.daily18' },
  { id: 'monday9', expression: '0 9 * * 1', labelKey: 'cron.monday9' },
  { id: 'monthly', expression: '0 8 1 * *', labelKey: 'cron.monthly' },
] as const;

export function describeCron(expression: string): string {
  const fields = parseCron(expression);
  if (!fields) return 'invalid';
  const pad = (n: number) => String(n).padStart(2, '0');
  const minutes = [...fields.minute].sort((a, b) => a - b);
  const hours = [...fields.hour].sort((a, b) => a - b);
  if (fields.hour.size === 24) {
    if (fields.minute.size === 60) return 'every minute';
    return `every hour at :${minutes.map(pad).join(', :')}`;
  }
  return `at ${hours.map(pad).join(', ')}:${minutes.map(pad).join(', ')}`;
}
