import type { MyOrderSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Badge, Button, Card, Empty, Loading, Notice, Row, Screen } from '../src/components/ui';
import { api } from '../src/lib/api';
import { errorText } from '../src/lib/client';
import { formatDate } from '../src/lib/forms';
import { formatMoney } from '../src/lib/shop';
import { orderStatusText, orderTone } from '../src/lib/store';

/** The person's online orders at every shop, newest first (Milestone 11c). */
export default function ShopOrders() {
  const router = useRouter();
  const orders = useInfiniteQuery({
    queryKey: ['my-orders'],
    queryFn: ({ pageParam }) =>
      api<{ items: MyOrderSummary[]; nextCursor: string | null }>('/me/orders', {
        query: { cursor: pageParam, limit: 20 },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = orders.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Screen refreshing={orders.isRefetching} onRefresh={() => void orders.refetch()}>
      {orders.error ? <Notice text={errorText(orders.error)} /> : null}
      {orders.isPending ? (
        <Loading />
      ) : items.length === 0 ? (
        <Empty title="No online orders yet">Order from a linked shop's online store in the Shops tab.</Empty>
      ) : (
        <Card>
          {items.map((o) => (
            <Row
              key={o.id}
              title={`${o.shop.name} · ${o.number}`}
              subtitle={[
                formatDate(o.createdAt),
                formatMoney(o.total, o.currency),
                o.wholesale ? 'wholesale' : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              right={<Badge tone={orderTone(o.status)} text={orderStatusText(o.status)} />}
              onPress={() => router.push(`/shop-order/${o.id}`)}
            />
          ))}
        </Card>
      )}
      {orders.hasNextPage ? (
        <Button
          title="Show more"
          variant="secondary"
          busy={orders.isFetchingNextPage}
          onPress={() => void orders.fetchNextPage()}
        />
      ) : null}
    </Screen>
  );
}
