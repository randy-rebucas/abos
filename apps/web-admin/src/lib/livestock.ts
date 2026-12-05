'use client';

import type { BatchStatus, SpeciesListing, Tank } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';

/** What the member may do in the livestock, tank and species screens (the API checks the same). */
export function useLivestockAccess() {
  const auth = useAuth();
  const tanksInPlan = auth.has('tanks');
  return {
    read: auth.can('livestock.read') || auth.can('livestock.manage'),
    manage: auth.can('livestock.manage'),
    adjust: auth.can('livestock.adjust'),
    status: auth.can('livestock.status'),
    releaseEarly: auth.can('livestock.quarantine.release_early'),
    mortality: auth.can('livestock.mortality.record'),
    transfer: auth.can('livestock.transfer'),
    accounts: auth.can('accounts.manage'),
    tanksInPlan,
    tanks: tanksInPlan && (auth.can('tanks.read') || auth.can('tanks.manage')),
    manageTanks: tanksInPlan && auth.can('tanks.manage'),
  };
}

export const BATCH_TONES: Record<BatchStatus, 'neutral' | 'brand' | 'warn' | 'success' | 'danger'> = {
  quarantine: 'warn',
  saleable: 'success',
  on_hold: 'brand',
  sick: 'danger',
  broodstock: 'brand',
  depleted: 'neutral',
};

/** Species listings for pickers (the first 100 that match). */
export function useListings(q = '', status: 'active' | 'archived' | '' = 'active', enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['livestock-listings', tenantId, q, status, 'picker'],
    queryFn: () =>
      api<{ items: SpeciesListing[]; nextCursor: string | null }>('/livestock/listings', {
        query: { q: q || undefined, status: status || undefined, limit: 100 },
      }),
    enabled,
  });
}

/** Active tanks, optionally of one warehouse. Only requested when the plan and role allow tanks. */
export function useTanks(warehouseId?: string, enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useLivestockAccess();
  return useQuery({
    queryKey: ['tanks', tenantId, warehouseId ?? '', 'active', ''],
    queryFn: () =>
      api<{ items: Tank[] }>('/tanks', {
        query: { warehouseId: warehouseId || undefined, status: 'active' },
      }),
    enabled: enabled && access.tanks,
  });
}

/** "12" → 12 whole heads; null when it is not a whole number above zero. */
export function parseHeads(text: string): number | null {
  const clean = text.replace(/[,\s]/g, '');
  if (!/^\d+$/.test(clean)) return null;
  const n = Number(clean);
  return n >= 1 ? n : null;
}

/** A decimal input ("12.5") → number, or null when empty; throws a readable message when invalid. */
export function parseDecimal(text: string, label: string): number | null {
  const clean = text.replace(/[,\s]/g, '');
  if (clean === '') return null;
  if (!/^\d+(\.\d+)?$/.test(clean)) throw new Error(`${label}: enter a number such as 12.5.`);
  return Number(clean);
}

/** A whole-number input → number, or null when empty; throws when invalid. */
export function parseWhole(text: string, label: string): number | null {
  const clean = text.replace(/[,\s]/g, '');
  if (clean === '') return null;
  if (!/^\d+$/.test(clean)) throw new Error(`${label}: enter a whole number.`);
  return Number(clean);
}

/** Labels for the livestock ledger's movement types. */
export const LIVESTOCK_MOVEMENT_LABELS: Record<string, string> = {
  opening: 'Opening stock',
  mortality: 'Mortality',
  mortality_void: 'Mortality voided',
  receipt: 'Goods receipt',
  sale: 'Sale',
  sale_void: 'Sale voided',
  transfer_out: 'Moved out of tank',
  transfer_in: 'Moved into tank',
  write_down: 'Write-down',
  return_in: 'Customer return',
  treatment_cost: 'Treatment cost',
  broodstock_out: 'Set aside as broodstock',
  broodstock_in: 'Broodstock from another batch',
  bred_in: 'Released from a fry batch',
};

/** The page of the document behind a livestock movement; null when there is none. */
export function livestockSourceHref(type: string, id: string): string | null {
  switch (type) {
    case 'livestock_mortality':
      return `/livestock/mortality/${id}`;
    case 'goods_receipt':
      return `/procurement/receipts/${id}`;
    case 'sale':
      return `/pos/sales/${id}`;
    case 'sale_return':
      return `/pos/returns/${id}`;
    case 'livestock_transfer':
      return `/livestock/transfers/${id}`;
    case 'livestock_write_down':
      return `/livestock/write-downs/${id}`;
    case 'pos_exception':
      return '/pos/exceptions';
    case 'livestock_treatment':
      return `/care/treatments/${id}`;
    default:
      return null;
  }
}

export const SEX_LABELS = { unknown: 'Unknown', male: 'Male', female: 'Female' } as const;

export const WATER_TYPES = { freshwater: 'Freshwater', brackish: 'Brackish', marine: 'Marine' } as const;

export const TAX_CLASSES = { vat: 'VAT', vat_exempt: 'VAT exempt', zero_rated: 'Zero rated' } as const;
