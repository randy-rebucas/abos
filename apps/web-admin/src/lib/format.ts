/** Money is integer minor units (ADR-007); these convert for display and input only. */
export function formatMoney(minor: number | null | undefined, currency = 'PHP'): string {
  if (minor === null || minor === undefined) return '—';
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency }).format(minor / 100);
}

/** "185", "185.5" or "1,185.50" → 118550. Null when it is not a valid amount. */
export function parseMoney(text: string): number | null {
  const clean = text.replace(/[,\s₱]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, frac = ''] = clean.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/** 18550 → "185.50", for an input's starting value. */
export function moneyInput(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return '';
  return (minor / 100).toFixed(2);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium' }).format(new Date(iso));
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/** Whole days from now until a date, never negative. */
export function daysUntil(iso: string): number {
  return Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));
}

/** 12 → "12", 1.5 → "1.5", 1234.125 → "1,234.125"; with a unit, "12 piece". */
export function formatQty(n: number | null | undefined, unit?: string): string {
  if (n === null || n === undefined) return '—';
  const text = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 3 }).format(n);
  return unit ? `${text} ${unit}` : text;
}

/** "12", "1.5" or "1,234.125" → a number (at most 3 decimal places, zero or more). Null when invalid. */
export function parseQty(text: string): number | null {
  const clean = text.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{1,3})?$/.test(clean)) return null;
  return Number(clean);
}

/** A number for a quantity input's starting value. */
export function qtyInput(n: number | null | undefined): string {
  if (n === null || n === undefined) return '';
  return String(Math.round(n * 1000) / 1000);
}

/** 0.9512 → "95.1%". */
export function formatPercent(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return '—';
  return `${(rate * 100).toFixed(1)}%`;
}

/** Today's date in the browser's time zone, as YYYY-MM-DD. */
export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "partially_received" → "partially received". */
export function humanize(value: string): string {
  return value.replace(/_/g, ' ');
}
