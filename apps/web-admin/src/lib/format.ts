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
