import type { PurchaseSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Badge, Button, Card, Empty, Loading, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { errorText } from '../../../src/lib/client';
import { formatDateTime } from '../../../src/lib/forms';
import { keys } from '../../../src/lib/hooks';
import { formatMoney, purchaseLine } from '../../../src/lib/shop';

type Page = { items: PurchaseSummary[]; nextCursor: string | null };

/** Every sale on the linked customer record at this shop, newest first. */
export default function Purchases() {
  const { linkId } = useLocalSearchParams<{ linkId: string }>();
  const router = useRouter();
  const q = useInfiniteQuery({
    queryKey: keys.purchases(linkId),
    queryFn: ({ pageParam }) =>
      api<Page>(`/me/shops/${linkId}/purchases`, { query: { cursor: pageParam, limit: 30 } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isPending ? <Loading /> : null}
      {q.error ? <Notice text={errorText(q.error)} /> : null}
      {q.data && items.length === 0 ? (
        <Empty title="No purchases yet">Sales on your customer record at this shop appear here.</Empty>
      ) : null}
      {items.length > 0 ? (
        <Card>
          {items.map((p) => (
            <Row
              key={p.id}
              title={`${formatMoney(p.total, p.currency)} · ${p.invoiceNumber}`}
              subtitle={`${formatDateTime(p.soldAt)}\n${purchaseLine(p)}`}
              onPress={() => router.push(`/shops/${linkId}/purchase/${p.id}`)}
              right={
                p.status === 'voided' ? (
                  <Badge tone="danger" text="Voided" />
                ) : p.refunded > 0 ? (
                  <Badge tone="warn" text="Returned" />
                ) : undefined
              }
            />
          ))}
        </Card>
      ) : null}
      {q.hasNextPage ? (
        <Button
          title="Show more"
          variant="secondary"
          busy={q.isFetchingNextPage}
          onPress={() => void q.fetchNextPage()}
        />
      ) : null}
    </Screen>
  );
}
