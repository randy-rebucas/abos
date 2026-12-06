'use client';

import type { StoreCatalogEntry } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api } from './api';
import { useStore } from './store';
import type { CatalogFilters } from './store-facts';

type Page = { items: StoreCatalogEntry[]; nextCursor: string | null };

/** The public catalog at the chosen branch (trade prices for a wholesale buyer), paged. */
export function useCatalog(
  filters: Partial<CatalogFilters> & { featured?: boolean },
  { limit = 24, enabled = true }: { limit?: number; enabled?: boolean } = {},
) {
  const { slug, branchId, trade } = useStore();
  const { kind = '', categoryId = '', q = '', featured = false } = filters;
  const query = useInfiniteQuery({
    queryKey: ['catalog', slug, branchId, kind, categoryId, q, featured, trade, limit],
    queryFn: ({ pageParam }) =>
      api<Page>(`/store/${slug}/catalog`, {
        query: {
          branchId,
          kind,
          categoryId,
          q,
          featured: featured ? 'true' : undefined,
          cursor: pageParam,
          limit,
          wholesale: trade ? 'true' : undefined,
        },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: enabled && !!branchId,
  });
  return { ...query, items: query.data?.pages.flatMap((p) => p.items) ?? [] };
}
