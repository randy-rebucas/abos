'use client';

import type { StoreCatalogEntry } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Fish, Package } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Field, formatMoney, Input, Loading, Select } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useStore } from '@/lib/store';

type Page = { items: StoreCatalogEntry[]; nextCursor: string | null };

export default function StorePage() {
  const { slug, info, branchId, setBranchId, trade } = useStore();
  const [kind, setKind] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const branch = info.branches.find((b) => b.id === branchId);
  const catalog = useInfiniteQuery({
    queryKey: ['catalog', slug, branchId, kind, categoryId, q, trade],
    queryFn: ({ pageParam }) =>
      api<Page>(`/store/${slug}/catalog`, {
        query: {
          branchId,
          kind,
          categoryId,
          q,
          cursor: pageParam,
          limit: 24,
          wholesale: trade ? 'true' : undefined,
        },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!branchId,
  });
  const items = catalog.data?.pages.flatMap((p) => p.items) ?? [];

  if (info.branches.length === 0)
    return <Alert kind="info">This store is not taking orders right now.</Alert>;
  return (
    <div className="space-y-6">
      {info.about && <p className="max-w-3xl text-ink-muted">{info.about}</p>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Shop at">
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {info.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Show">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Everything</option>
            <option value="product">Supplies and equipment</option>
            <option value="livestock">Live fish and plants</option>
          </Select>
        </Field>
        {info.categories.length > 0 && (
          <Field label="Category">
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">All categories</option>
              {info.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Search">
          <Input
            type="search"
            placeholder="What are you looking for?"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      </div>
      {branch && (
        <p className="text-sm text-ink-muted">
          {[
            branch.pickup ? 'Pickup at the shop' : null,
            branch.delivery && branch.zones.some((z) => z.method === 'delivery') ? 'delivery nearby' : null,
            branch.delivery && branch.zones.some((z) => z.method === 'courier')
              ? 'courier shipping for supplies'
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          {branch.address && ` · ${branch.address}`}
        </p>
      )}
      {catalog.isError ? (
        <Alert>{errorMessage(catalog.error)}</Alert>
      ) : catalog.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <p className="py-16 text-center text-ink-muted">Nothing here yet.</p>
      ) : (
        <>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {items.map((i) => (
              <li key={`${i.kind}:${i.id}`}>
                <Link
                  href={`/${slug}/items/${i.kind}/${i.id}`}
                  className="block h-full rounded-lg border border-line bg-surface hover:border-brand-200"
                >
                  <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-t-lg bg-canvas">
                    {i.imageUrl ? (
                      // Signed object-storage URLs: plain <img>, no image optimiser in between.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={i.imageUrl} alt="" className="size-full object-cover" />
                    ) : i.kind === 'livestock' ? (
                      <Fish className="size-10 text-ink-faint" aria-hidden />
                    ) : (
                      <Package className="size-10 text-ink-faint" aria-hidden />
                    )}
                  </div>
                  <div className="space-y-1 p-3">
                    <p className="font-medium">{i.name}</p>
                    <p className="text-sm tabular-nums">
                      {trade && i.wholesaleFrom !== null && i.wholesaleFrom < i.priceFrom ? (
                        <>
                          <span className="font-medium text-brand-700">
                            Trade from {formatMoney(i.wholesaleFrom, info.currency)}
                          </span>{' '}
                          <span className="text-xs text-ink-muted line-through">
                            {formatMoney(i.priceFrom, info.currency)}
                          </span>
                        </>
                      ) : (
                        formatMoney(i.priceFrom, info.currency)
                      )}
                      {i.kind === 'livestock' && <span className="text-ink-muted"> each</span>}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {i.featured && <Badge tone="brand">Featured</Badge>}
                      {!i.available && <Badge tone="warn">Out of stock</Badge>}
                    </div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          {catalog.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="secondary"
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
  );
}
