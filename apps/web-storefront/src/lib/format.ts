/** Integer minor units as money ("₱1,250.00"). */
export function formatMoney(minor: number, currency = 'PHP'): string {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency }).format(minor / 100);
}

/** Whole amounts without centavos ("₱1,500"), for headlines such as free-delivery thresholds. */
export function formatMoneyShort(minor: number, currency = 'PHP'): string {
  const whole = minor % 100 === 0;
  return new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(minor / 100);
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });
}

/** The first sentence or so of a longer text, cut at a word boundary. */
export function excerpt(text: string, max = 180): string {
  const t = text.trim().replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = cut.lastIndexOf(' ');
  return `${(end > max * 0.6 ? cut.slice(0, end) : cut).replace(/[,;:.\s]+$/, '')}…`;
}
