import type { StoreInfo } from '@abos/contracts';

type Branch = StoreInfo['branches'][number];

/**
 * What a branch really offers, read from its settings and zones. The storefront's promises
 * (top bar, service strip, item page) are built from this only, never from copy that could be untrue.
 */
export interface BranchFacts {
  pickup: boolean;
  /** The shop's own delivery to nearby areas. */
  delivery: boolean;
  /** Courier shipping (supplies only: live animals never go by courier). */
  courier: boolean;
  /** Some delivery zone takes live animals. */
  livestockDelivery: boolean;
  /** The lowest order total that makes some delivery or courier zone free (0: a zone is always free). */
  freeShippingFrom: number | null;
}

export function branchFacts(branch: Branch | undefined | null): BranchFacts {
  if (!branch)
    return { pickup: false, delivery: false, courier: false, livestockDelivery: false, freeShippingFrom: null };
  const zones = branch.delivery ? branch.zones : [];
  const thresholds = zones
    .map((z) => (z.fee === 0 ? 0 : z.freeOver))
    .filter((v): v is number => v !== null);
  return {
    pickup: branch.pickup,
    delivery: zones.some((z) => z.method === 'delivery'),
    courier: zones.some((z) => z.method === 'courier'),
    livestockDelivery: zones.some((z) => z.method === 'delivery' && z.livestockAllowed),
    freeShippingFrom: thresholds.length > 0 ? Math.min(...thresholds) : null,
  };
}

/** Catalog filters as they appear in the store's URL (`/{slug}?kind=…&category=…&q=…`). */
export interface CatalogFilters {
  kind: '' | 'product' | 'livestock';
  categoryId: string;
  q: string;
}

export function readFilters(params: { get(name: string): string | null }): CatalogFilters {
  const kind = params.get('kind');
  return {
    kind: kind === 'product' || kind === 'livestock' ? kind : '',
    categoryId: params.get('category') ?? '',
    q: (params.get('q') ?? '').trim().slice(0, 100),
  };
}

/** The store URL for a set of filters; `all` opens the full catalog with no filter. */
export function catalogHref(slug: string, f: Partial<CatalogFilters> & { all?: boolean }): string {
  const p = new URLSearchParams();
  if (f.kind) p.set('kind', f.kind);
  if (f.categoryId) p.set('category', f.categoryId);
  if (f.q) p.set('q', f.q);
  if (f.all && p.size === 0) p.set('view', 'all');
  const qs = p.toString();
  return qs ? `/${slug}?${qs}` : `/${slug}`;
}

export const KIND_LABELS = {
  livestock: 'Live fish and plants',
  product: 'Supplies and equipment',
} as const;
