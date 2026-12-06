import {
  type ReadingEvaluation,
  type ReminderSchedule,
  timeOfDay,
  validParameterValue,
  WATER_PARAMETERS,
  type WaterParameter,
} from '@abos/contracts';

/**
 * Pure form helpers for the customer app, shared by the screens and tested without a device.
 * Each parser returns the value or a message the person can act on.
 */

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** An optional positive number ("", "120", "1,5" → 1.5). */
export function optionalNumber(input: string, label: string, max: number): Parsed<number | null> {
  const s = input.trim().replace(',', '.');
  if (!s) return { ok: true, value: null };
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0 || n > max)
    return { ok: false, error: `${label}: enter a number above 0, at most ${max}.` };
  return { ok: true, value: n };
}

export function wholeNumber(input: string, label: string, min: number, max: number): Parsed<number> {
  const n = Number(input.trim());
  if (!Number.isInteger(n) || n < min || n > max)
    return { ok: false, error: `${label}: enter a whole number from ${min} to ${max}.` };
  return { ok: true, value: n };
}

/** "8:00, 18:30" → ["08:00", "18:30"], sorted, no repeats. */
export function parseTimes(input: string): Parsed<string[]> {
  const parts = input
    .split(/[,\s]+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (/^\d:\d\d$/.test(p) ? `0${p}` : p));
  if (parts.length === 0) return { ok: false, error: 'Add at least one time, such as 08:00.' };
  if (parts.length > 6) return { ok: false, error: 'At most six times a day.' };
  for (const p of parts)
    if (!timeOfDay.safeParse(p).success)
      return { ok: false, error: `${p} is not a time. Use 24-hour HH:MM, such as 18:30.` };
  const unique = [...new Set(parts)].sort();
  return { ok: true, value: unique };
}

/** YYYY-MM-DD, checked as a real date. */
export function parseDate(input: string, label: string): Parsed<string> {
  const s = input.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { ok: false, error: `${label}: use YYYY-MM-DD.` };
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s)
    return { ok: false, error: `${label}: not a real date.` };
  return { ok: true, value: s };
}

export function optionalDate(input: string, label: string): Parsed<string | null> {
  return input.trim() ? parseDate(input, label) : { ok: true, value: null };
}

/** The device's IANA time zone, which reminders use. */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** Today in a time zone, as YYYY-MM-DD. */
export function todayIn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function buildSchedule(
  everyDays: string,
  times: string,
  startsOn: string,
  timeZone: string,
): Parsed<ReminderSchedule> {
  const every = wholeNumber(everyDays, 'Every how many days', 1, 365);
  if (!every.ok) return every;
  const t = parseTimes(times);
  if (!t.ok) return t;
  const start = parseDate(startsOn, 'Starting on');
  if (!start.ok) return start;
  return { ok: true, value: { everyDays: every.value, times: t.value, startsOn: start.value, timeZone } };
}

/** Water test values typed by the person: blank fields are left out. */
export function parseTestValues(
  inputs: Partial<Record<WaterParameter, string>>,
): Parsed<{ parameter: WaterParameter; value: number }[]> {
  const out: { parameter: WaterParameter; value: number }[] = [];
  for (const [p, raw] of Object.entries(inputs) as [WaterParameter, string | undefined][]) {
    const s = (raw ?? '').trim().replace(',', '.');
    if (!s) continue;
    const v = Number(s);
    const err = Number.isFinite(v)
      ? validParameterValue(p, v)
      : `${WATER_PARAMETERS[p].name}: enter a number`;
    if (err) return { ok: false, error: err };
    out.push({ parameter: p, value: v });
  }
  if (out.length === 0) return { ok: false, error: 'Enter at least one value.' };
  return { ok: true, value: out };
}

export const EVALUATION_LABELS: Record<ReadingEvaluation, string> = {
  in_range: 'In range',
  low: 'Low',
  high: 'High',
  no_reference: 'No reference range',
};

/** Link codes are typed loosely; the server checks them. */
export function cleanCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .slice(0, 8);
}

/** The code from a scanned QR: the app link, or a bare code. */
export function codeFromScan(data: string): string | null {
  const m = data.match(/link-shop\?code=([0-9A-Za-z-]{8,9})/);
  const raw = m ? m[1]! : data.trim();
  if (!m && !/^[0-9A-Za-z]{4}[\s-]?[0-9A-Za-z]{4}$/.test(raw)) return null;
  const code = cleanCode(raw);
  return code.length === 8 ? code : null;
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatDate(iso: string): string {
  return new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString(undefined, {
    dateStyle: 'medium',
  });
}
