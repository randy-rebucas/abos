'use client';

import { SearchX, X } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Alert, Breadcrumbs, Button, ButtonLink, CardSkeletons, cx } from '@/components/ui';
import { useCatalog } from '@/lib/catalog';
import { useStore } from '@/lib/store';
import { type CatalogFilters, catalogHref, KIND_LABELS } from '@/lib/store-facts';
import { ProductGrid } from './product-card';

/** The catalog with filters: a type, a category and the search text, all kept in the URL. */
export function StoreBrowse({ filters }: { filters: CatalogFilters }) {
  const { slug, info } = useStore();
  const catalog = useCatalog(filters);
  const category = info.categories.find((c) => c.id === filters.categoryId);
  const title = filters.q
    ? `Results for “${filters.q}”`
    : (category?.name ?? (filters.kind ? KIND_LABELS[filters.kind] : 'All products'));
  const href = (patch: Partial<CatalogFilters>) => catalogHref(slug, { ...filters, ...patch, all: true });
  const kinds: { value: CatalogFilters['kind']; label: string }[] = [
    { value: '', label: 'Everything' },
    { value: 'livestock', label: KIND_LABELS.livestock },
    { value: 'product', label: KIND_LABELS.product },
  ];
  const active = [
    filters.kind && { label: KIND_LABELS[filters.kind], href: href({ kind: '' }) },
    category && { label: category.name, href: href({ categoryId: '' }) },
    filters.q && { label: `“${filters.q}”`, href: href({ q: '' }) },
  ].filter((a): a is { label: string; href: string } => !!a);

  return (
    <div className="mx-auto max-w-7xl px-4 pb-24 pt-8 sm:px-6">
      <Breadcrumbs items={[{ label: 'Home', href: `/${slug}` }, { label: title }]} />
      <div className="mt-4 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <h1 className="font-display text-3xl font-medium sm:text-4xl">{title}</h1>
        {!catalog.isLoading && !catalog.isError && (
          <p className="text-sm text-ink-muted tabular-nums">
            {catalog.items.length}
            {catalog.hasNextPage ? '+' : ''} {catalog.items.length === 1 ? 'item' : 'items'}
          </p>
        )}
      </div>

      <div className="mt-8 grid gap-10 lg:grid-cols-[220px_1fr]">
        <aside aria-label="Filters" className="space-y-8">
          <FilterGroup title="Type">
            {kinds.map((k) => (
              <FilterLink key={k.value || 'all'} href={href({ kind: k.value })} active={filters.kind === k.value}>
                {k.label}
              </FilterLink>
            ))}
          </FilterGroup>
          {info.categories.length > 0 && (
            <FilterGroup title="Category">
              <FilterLink href={href({ categoryId: '' })} active={!filters.categoryId}>
                All categories
              </FilterLink>
              {info.categories.map((c) => (
                <FilterLink key={c.id} href={href({ categoryId: c.id })} active={filters.categoryId === c.id}>
                  {c.name}
                </FilterLink>
              ))}
            </FilterGroup>
          )}
        </aside>

        <div className="min-w-0">
          {active.length > 0 && (
            <ul className="mb-6 flex flex-wrap items-center gap-2" aria-label="Active filters">
              {active.map((a) => (
                <li key={a.label}>
                  <Link
                    href={a.href}
                    className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface py-1.5 pl-3.5 pr-2.5 text-sm hover:border-ink/30"
                    aria-label={`Remove filter ${a.label}`}
                  >
                    {a.label} <X className="size-3.5 text-ink-muted" aria-hidden />
                  </Link>
                </li>
              ))}
              {active.length > 1 && (
                <li>
                  <Link href={catalogHref(slug, { all: true })} className="px-2 text-sm text-brand-700 hover:underline">
                    Clear all
                  </Link>
                </li>
              )}
            </ul>
          )}
          {catalog.isError ? (
            <Alert>Could not load the catalog. Try again in a moment.</Alert>
          ) : catalog.isLoading ? (
            <CardSkeletons count={8} />
          ) : catalog.items.length === 0 ? (
            <div className="flex flex-col items-center rounded-2xl border border-dashed border-line px-6 py-20 text-center">
              <SearchX className="size-8 text-ink-faint" strokeWidth={1.5} aria-hidden />
              <p className="mt-4 font-medium">Nothing matches here yet</p>
              <p className="mt-1 text-sm text-ink-muted">Try another word or category, or browse everything.</p>
              <ButtonLink href={catalogHref(slug, { all: true })} variant="secondary" className="mt-6">
                Browse everything
              </ButtonLink>
            </div>
          ) : (
            <>
              <ProductGrid items={catalog.items} />
              {catalog.hasNextPage && (
                <div className="mt-12 flex justify-center">
                  <Button
                    variant="secondary"
                    size="lg"
                    busy={catalog.isFetchingNextPage}
                    onClick={() => void catalog.fetchNextPage()}
                  >
                    Show more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function FilterGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-ink-faint">{title}</h2>
      {/* A scrolling row of chips on small screens, a list beside the grid on large ones. */}
      <ul className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 lg:mx-0 lg:flex-col lg:gap-0.5 lg:px-0">
        {children}
      </ul>
    </div>
  );
}

function FilterLink({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <li className="shrink-0">
      <Link
        href={href}
        aria-current={active ? 'true' : undefined}
        className={cx(
          'block rounded-full border px-3.5 py-2 text-sm transition-colors lg:rounded-lg lg:border-0 lg:px-3',
          active
            ? 'border-abyss bg-abyss font-medium text-white lg:bg-brand-50 lg:text-brand-900'
            : 'border-line bg-surface text-ink-muted hover:text-ink lg:bg-transparent lg:hover:bg-sand',
        )}
      >
        {children}
      </Link>
    </li>
  );
}
