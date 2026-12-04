'use client';

import type { Category, ProductSummary } from '@abos/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ImageOff, Plus, ScanBarcode } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/format';

function priceRange(p: ProductSummary) {
  if (p.priceMin === null) return '—';
  if (p.priceMin === p.priceMax) return formatMoney(p.priceMin, p.currency);
  return `${formatMoney(p.priceMin, p.currency)} – ${formatMoney(p.priceMax, p.currency)}`;
}

export default function ProductsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [code, setCode] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [status, setStatus] = useState<'active' | 'archived' | ''>('active');

  const categories = useQuery({
    queryKey: ['categories', tenantId],
    queryFn: () => api<{ items: Category[] }>('/product-categories'),
  });
  const products = useInfiniteQuery({
    queryKey: ['products', tenantId, search, code, categoryId, status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: ProductSummary[]; nextCursor: string | null }>('/products', {
        query: {
          q: search || undefined,
          code: code || undefined,
          categoryId: categoryId || undefined,
          status: status || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = products.data?.pages.flatMap((p) => p.items) ?? [];
  const categoryName = new Map(categories.data?.items.map((c) => [c.id, c.name]));

  return (
    <>
      <PageHeader
        title="Products"
        description="Everything you sell that is not livestock: food, equipment, plants in pots, medications and services."
        actions={
          <div className="flex gap-2">
            <Link href="/products/categories">
              <Button variant="secondary">Categories</Button>
            </Link>
            {auth.can('catalog.manage') && (
              <Link href="/products/new">
                <Button>
                  <Plus className="size-4" aria-hidden /> New product
                </Button>
              </Link>
            )}
          </div>
        }
      />
      <Card>
        <form
          className="mb-4 grid gap-3 md:grid-cols-[1fr_200px_200px_140px_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
        >
          <Input
            type="search"
            placeholder="Name, brand or SKU"
            aria-label="Search products"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="relative">
            <ScanBarcode
              className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-ink-faint"
              aria-hidden
            />
            <Input
              className="pl-8"
              placeholder="Scan a barcode"
              aria-label="Barcode or exact SKU"
              value={code}
              onChange={(e) => setCode(e.target.value.trim())}
            />
          </div>
          <Select aria-label="Category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">All categories</option>
            {categories.data?.items
              .filter((c) => c.status === 'active')
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </Select>
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
          >
            <option value="active">Active</option>
            <option value="archived">Archived</option>
            <option value="">All</option>
          </Select>
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>

        {products.isError ? (
          <Alert>{errorMessage(products.error)}</Alert>
        ) : products.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title={search || code || categoryId ? 'No products match' : 'No products yet'}>
            {auth.can('catalog.manage') && !search && !code && 'Add your first product to start selling it.'}
          </EmptyState>
        ) : (
          <>
            <Table head={['', 'Product', 'Category', 'SKUs', 'Price', 'Status']}>
              {items.map((p) => (
                <tr key={p.id} className="hover:bg-canvas">
                  <Td className="w-14">
                    {p.thumbnailUrl ? (
                      // Signed, short-lived links to private object storage.
                      <img
                        src={p.thumbnailUrl}
                        alt=""
                        className="size-10 rounded border border-line object-cover"
                      />
                    ) : (
                      <div className="flex size-10 items-center justify-center rounded border border-dashed border-line text-ink-faint">
                        <ImageOff className="size-4" aria-hidden />
                      </div>
                    )}
                  </Td>
                  <Td>
                    <Link href={`/products/${p.id}`} className="font-medium text-brand-700 hover:underline">
                      {p.name}
                    </Link>
                    {p.brand && <div className="text-xs text-ink-muted">{p.brand}</div>}
                    {p.kind === 'service' && <Badge>service</Badge>}
                  </Td>
                  <Td>
                    {p.categoryId ? (
                      categoryName.get(p.categoryId)
                    ) : (
                      <span className="text-ink-faint">None</span>
                    )}
                  </Td>
                  <Td className="font-mono text-xs">
                    {p.skus.slice(0, 3).join(', ')}
                    {p.skus.length > 3 && ` +${p.skus.length - 3}`}
                  </Td>
                  <Td className="whitespace-nowrap">{priceRange(p)}</Td>
                  <Td>
                    <Badge tone={p.status === 'active' ? 'success' : 'neutral'}>{p.status}</Badge>
                  </Td>
                </tr>
              ))}
            </Table>
            {products.hasNextPage && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  onClick={() => products.fetchNextPage()}
                  busy={products.isFetchingNextPage}
                >
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
