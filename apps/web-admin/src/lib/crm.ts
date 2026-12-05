'use client';

import type {
  ACCOUNT_ENTRY_KINDS,
  AGING_BUCKETS,
  COLLECTION_METHODS,
  LOYALTY_KINDS,
  LoyaltySettings,
  PriceList,
} from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';

export type Classification = 'retail' | 'wholesale' | 'vip' | 'breeder' | 'reseller' | 'other';
export type Channel = 'none' | 'email' | 'sms' | 'phone' | 'messenger';
export type CollectionMethod = (typeof COLLECTION_METHODS)[number];

export const CLASSIFICATION_LABELS: Record<Classification, string> = {
  retail: 'Retail',
  wholesale: 'Wholesale',
  vip: 'VIP',
  breeder: 'Breeder',
  reseller: 'Reseller',
  other: 'Other',
};

export const CHANNEL_LABELS: Record<Channel, string> = {
  none: 'No preference',
  email: 'Email',
  sms: 'SMS',
  phone: 'Phone call',
  messenger: 'Messenger',
};

export const COLLECTION_LABELS: Record<CollectionMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  gcash: 'GCash',
  maya: 'Maya',
  qrph: 'QR Ph',
  bank_transfer: 'Bank transfer',
  check: 'Check',
  other: 'Other',
};

export const LOYALTY_KIND_LABELS: Record<(typeof LOYALTY_KINDS)[number], string> = {
  earn: 'Earned',
  redeem: 'Redeemed',
  earn_reversal: 'Earned points taken back (return)',
  redeem_refund: 'Redeemed points returned (refund)',
  adjustment: 'Adjustment',
  opening: 'Opening balance',
  expiry: 'Expired',
};

export const ENTRY_KIND_LABELS: Record<(typeof ACCOUNT_ENTRY_KINDS)[number], string> = {
  charge: 'Charge',
  void: 'Sale voided',
  return_credit: 'Return credit',
  payment: 'Payment',
  payment_void: 'Payment voided',
  adjustment: 'Adjustment',
  opening: 'Opening balance',
};

export const AGING_LABELS: Record<(typeof AGING_BUCKETS)[number], string> = {
  current: 'Current',
  d1_30: '1–30 days',
  d31_60: '31–60 days',
  d61_90: '61–90 days',
  over_90: 'Over 90 days',
};

/** What the member may do in the customers module, with the plan features it needs. */
export function useCrmAccess() {
  const auth = useAuth();
  const crm = auth.has('crm');
  const wholesale = crm && auth.has('wholesale');
  return {
    crm,
    wholesale,
    read: crm && auth.can('customers.read'),
    manage: crm && auth.can('customers.manage'),
    credit: wholesale && auth.can('customers.credit'),
    collect: wholesale && auth.can('customers.collect'),
    loyalty: crm && auth.can('loyalty.manage'),
    priceLists: wholesale && auth.can('price_lists.manage'),
    sales: auth.has('pos') && auth.can('pos.read'),
  };
}

export function useLoyaltySettings(enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['loyalty-settings', tenantId],
    queryFn: () => api<LoyaltySettings>('/loyalty/settings'),
    enabled,
  });
}

/** Price lists, for pickers and the price lists page. Wholesale feature only. */
export function usePriceLists(status: 'active' | 'archived' | '' = 'active', enabled = true) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  return useQuery({
    queryKey: ['price-lists', tenantId, status],
    queryFn: () => api<{ items: PriceList[] }>('/price-lists', { query: { status: status || undefined } }),
    enabled: enabled && auth.has('wholesale'),
  });
}

/** "30" → 30; blank → fallback; otherwise an Error naming the field. */
export function wholeNumber(text: string, label: string, min: number, max: number): number {
  const n = Number(text.trim());
  if (text.trim() === '' || !Number.isInteger(n) || n < min || n > max)
    throw new Error(`${label}: enter a whole number from ${min} to ${max}.`);
  return n;
}

/** "1,250" → 1250 points (whole numbers, optionally signed). Null when invalid. */
export function parsePoints(text: string, signed = false): number | null {
  const clean = text.replace(/[,\s]/g, '');
  const re = signed ? /^[+-]?\d+$/ : /^\d+$/;
  if (!re.test(clean)) return null;
  return Number(clean);
}

export function formatPoints(n: number): string {
  return new Intl.NumberFormat('en-PH').format(n);
}
