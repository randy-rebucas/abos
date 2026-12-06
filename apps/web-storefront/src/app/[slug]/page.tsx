'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { StoreBrowse } from '@/components/store/browse';
import { StoreHome } from '@/components/store/home';
import { Loading } from '@/components/ui';
import { readFilters } from '@/lib/store-facts';

/** The store's front page, or the catalog when the URL carries a filter (`?kind`, `?category`, `?q`, `?view=all`). */
export default function StorePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Storefront />
    </Suspense>
  );
}

function Storefront() {
  const params = useSearchParams();
  const filters = readFilters(params);
  const browsing = params.get('view') === 'all' || !!filters.kind || !!filters.categoryId || !!filters.q;
  return browsing ? <StoreBrowse filters={filters} /> : <StoreHome />;
}
