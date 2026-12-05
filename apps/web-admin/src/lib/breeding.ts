'use client';

import type { BreedingPair, FryBatchSummary, FryStage } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';
import { formatPercent } from './format';

/** What the member may do in the breeding screens (the API checks the same). */
export function useBreedingAccess() {
  const auth = useAuth();
  const inPlan = auth.has('breeding');
  const manage = inPlan && auth.can('breeding.manage');
  const costs = inPlan && auth.can('breeding.costs');
  const release = inPlan && auth.can('breeding.release');
  return {
    inPlan,
    read: inPlan && (auth.can('breeding.read') || manage || costs || release),
    /** Pairs, broodstock, spawns, stages, losses, moves, growth and feedings. */
    manage,
    /** Direct costs paid or allocated, and their voids. */
    costs,
    release,
    /** Feed from stock needs the inventory module. */
    stock: auth.has('inventory'),
    /** The broodstock form picks batches from livestock. */
    batches: auth.has('livestock.basic') && (auth.can('livestock.read') || auth.can('livestock.manage')),
  };
}

export const STAGE_TONES: Record<FryStage, 'neutral' | 'brand' | 'warn' | 'success'> = {
  eggs: 'warn',
  fry: 'brand',
  juvenile: 'brand',
  grow_out: 'success',
};

export const FRY_ENTRY_LABELS: Record<string, string> = {
  start: 'Spawn',
  hatch: 'Hatched',
  stage: 'Next stage',
  loss: 'Loss',
  recount: 'Recount',
  transfer: 'Moved',
  feed_cost: 'Feed from stock',
  direct_cost: 'Direct cost',
  direct_cost_void: 'Direct cost voided',
  treatment_cost: 'Treatment',
  release: 'Released to stock',
  write_off: 'Closed: written off',
};

export const rate = (r: number | null) => (r === null ? '—' : formatPercent(r));

export function pairLabel(p: Pick<BreedingPair, 'number' | 'name'>): string {
  return p.name ? `${p.number} · ${p.name}` : p.number;
}

/** The parents of a pair in one line: tagged animals by tag, batches by number and heads. */
export function parentsText(p: BreedingPair): string {
  return p.parents
    .map((x) =>
      x.itemTag
        ? `${x.role === 'sire' ? '♂' : x.role === 'dam' ? '♀' : ''} ${x.itemTag}${x.itemName ? ` (${x.itemName})` : ''}`
        : `${x.role === 'group' ? '' : x.role === 'sire' ? '♂ ' : '♀ '}${x.batchNumber} (${x.headsNow})`,
    )
    .join(', ');
}

/** Active breeding pairs, for pickers. */
export function usePairs(status: 'active' | 'retired' | '' = 'active', enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useBreedingAccess();
  return useQuery({
    queryKey: ['breeding-pairs', tenantId, status],
    queryFn: () =>
      api<{ items: BreedingPair[] }>('/breeding/pairs', { query: { status: status || undefined } }),
    enabled: enabled && access.read,
  });
}

/** Active fry batches (the first 100), for pickers such as the treatment form. */
export function useActiveFryBatches(enabled = true) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useBreedingAccess();
  return useQuery({
    queryKey: ['fry-batches', tenantId, 'active-picker'],
    queryFn: () =>
      api<{ items: FryBatchSummary[]; nextCursor: string | null }>('/breeding/batches', {
        query: { status: 'active', limit: 100 },
      }),
    enabled: enabled && access.read,
  });
}

/** Query keys a breeding change can affect. */
export const BREEDING_KEYS = [
  'breeding-pairs',
  'breeding-pair',
  'fry-batches',
  'fry-batch',
  'breeding-report',
  'livestock-batches',
  'livestock-batch',
  'tanks',
  'movements',
  'treatments',
] as const;
