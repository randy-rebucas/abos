'use client';

import type { MyOrderSummary } from '@abos/contracts';
import { FULFILMENTS, ORDER_STATUSES } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Alert, Badge, Button, formatDateTime, formatMoney, Loading } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useStore } from '@/lib/store';

type Page = { items: MyOrderSummary[]; nextCursor: string | null };

export default function MyOrdersPage() {
  const { slug } = useStore();
  const s = useSession();
  const orders = useInfiniteQuery({
    queryKey: ['my-orders', slug],
    queryFn: ({ pageParam }) => api<Page>('/me/orders', { query: { shop: slug, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!s.buyer,
  });
  if (s.buyer === undefined) return <Loading />;
  if (s.buyer === null)
    return (
      <p className="py-16 text-center">
        <Link
          href={`/sign-in?next=${encodeURIComponent(`/${slug}/orders`)}`}
          className="text-brand-700 hover:underline"
        >
          Sign in
        </Link>{' '}
        to see your orders.
      </p>
    );
  const items = orders.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">My orders</h1>
        <Button variant="ghost" onClick={() => void s.signOut()}>
          Sign out
        </Button>
      </div>
      {orders.isError ? (
        <Alert>{errorMessage(orders.error)}</Alert>
      ) : orders.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <p className="py-10 text-ink-muted">No orders at this store yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {items.map((o) => (
            <li key={o.id}>
              <Link
                href={`/${slug}/orders/${o.id}`}
                className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-canvas"
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-sm font-medium">{o.number}</span>
                  <span className="text-xs text-ink-muted">
                    {formatDateTime(o.createdAt)} · {FULFILMENTS[o.fulfilment]}
                  </span>
                </span>
                <Badge>{ORDER_STATUSES[o.status]}</Badge>
                {o.wholesale && <Badge tone="brand">Wholesale</Badge>}
                <span className="w-28 text-right tabular-nums">{formatMoney(o.total, o.currency)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {orders.hasNextPage && (
        <Button
          variant="secondary"
          busy={orders.isFetchingNextPage}
          onClick={() => void orders.fetchNextPage()}
        >
          Show more
        </Button>
      )}
    </div>
  );
}
