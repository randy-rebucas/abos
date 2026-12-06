import type { MyShop, PurchaseSummary, ShopAiAccess, TenderMethod } from '@abos/contracts';

/**
 * Pure helpers for a linked shop's screens (Milestone 10b): money, purchase and points labels, and
 * whether the shop's AI is open to the person. Tested without a device.
 */

/** Decimal places of a currency (PHP 2, JPY 0, BHD 3); 2 when the runtime does not know it. */
export function currencyDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ??
      2
    );
  } catch {
    return 2;
  }
}

/**
 * Integer minor units and a currency code as text a person reads ("₱1,234.50"). The amount is
 * only divided for display; sums are done on the integers.
 */
export function formatMoney(minor: number, currency: string, locale?: string): string {
  const digits = currencyDigits(currency);
  const major = minor / 10 ** digits;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(major);
  } catch {
    return `${currency} ${major.toFixed(digits)}`;
  }
}

/** "1,250 points", "1 point", "-40 points". */
export function formatPoints(points: number): string {
  return `${points.toLocaleString('en')} ${Math.abs(points) === 1 ? 'point' : 'points'}`;
}

export const TENDER_LABELS: Record<TenderMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  gcash: 'GCash',
  maya: 'Maya',
  qrph: 'QR Ph',
  bank_transfer: 'Bank transfer',
  other: 'Other',
  points: 'Points',
  account: 'Account',
  online: 'Paid online',
};

export const LOYALTY_KIND_LABELS = {
  earn: 'Earned',
  redeem: 'Used',
  earn_reversal: 'Earned points taken back (return)',
  redeem_refund: 'Used points given back (return)',
  adjustment: 'Adjusted by the shop',
  opening: 'Opening balance',
  expiry: 'Expired',
} as const;

/** One line under a purchase in the list. */
export function purchaseLine(p: PurchaseSummary): string {
  const parts = [`${p.items} ${p.items === 1 ? 'item' : 'items'}`, p.branchName];
  if (p.status === 'voided') parts.push('voided');
  if (p.refunded > 0) parts.push(`${formatMoney(p.refunded, p.currency)} refunded`);
  if (p.pointsEarned > 0) parts.push(`+${formatPoints(p.pointsEarned)}`);
  if (p.pointsRedeemed > 0) parts.push(`${formatPoints(p.pointsRedeemed)} used`);
  return parts.join(' · ');
}

const AI_REASONS: Record<string, string> = {
  customer_ai_off: 'This shop does not offer AI in the app.',
  customer_ai_cap_reached: "You have used this month's AI allowance at this shop.",
  ai_credits_exhausted: 'This shop has used its AI credits for this month.',
  feature_not_in_plan: "This shop's plan does not include AI.",
  ai_disabled: 'AI is switched off for the moment.',
  provider_not_configured: 'AI is not set up on the server yet.',
  link_not_active: 'Your link with this shop has ended.',
};

/** Why a shop's AI is not open to the person, in plain words. */
export function aiReasonText(reason: string | null): string {
  return (reason && AI_REASONS[reason]) || 'AI is not available at this shop right now.';
}

/** What is left of the person's monthly allowance at a shop, or null when there is no cap. */
export function aiAllowanceText(ai: ShopAiAccess): string | null {
  if (ai.capCredits === null) return null;
  const left = Math.max(0, Math.floor(ai.capCredits - ai.usedCredits));
  return `${left} of ${ai.capCredits} AI credits left this month`;
}

/** Active shop links whose AI the person may use now, in list order. */
export function aiShops(shops: readonly MyShop[]): MyShop[] {
  return shops.filter((s) => s.status === 'active' && s.ai.available);
}

/** The shop to use: the chosen one if it is still open, else the only (or first) open one. */
export function pickAiShop(shops: readonly MyShop[], chosen: string | null): string | null {
  const open = aiShops(shops);
  if (chosen && open.some((s) => s.id === chosen)) return chosen;
  return open[0]?.id ?? null;
}
