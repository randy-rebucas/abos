import type { MyLoyalty } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  Badge,
  Button,
  Card,
  Empty,
  Heading,
  Loading,
  Muted,
  Notice,
  Row,
  Screen,
} from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { errorText } from '../../../src/lib/client';
import { formatDate, formatDateTime } from '../../../src/lib/forms';
import { keys } from '../../../src/lib/hooks';
import { formatMoney, formatPoints, LOYALTY_KIND_LABELS } from '../../../src/lib/shop';

/** The points balance on the linked record, what it is worth, what expires soon, and its history. */
export default function Points() {
  const { linkId } = useLocalSearchParams<{ linkId: string }>();
  const router = useRouter();
  const q = useInfiniteQuery({
    queryKey: keys.loyalty(linkId),
    queryFn: ({ pageParam }) =>
      api<MyLoyalty>(`/me/shops/${linkId}/loyalty`, { query: { cursor: pageParam, limit: 30 } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  if (q.isPending) return <Loading />;
  if (q.error) return <Notice text={errorText(q.error)} />;
  const first = q.data.pages[0]!;
  const items = q.data.pages.flatMap((p) => p.items);
  const m = (minor: number) => formatMoney(minor, first.currency);

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Card title="Balance">
        <Heading>{formatPoints(first.points)}</Heading>
        <Muted>Worth {m(first.value)} at the till</Muted>
        {first.expiringSoon > 0 ? (
          <Badge tone="warn" text={`${formatPoints(first.expiringSoon)} expire within 30 days`} />
        ) : null}
        {first.enabled ? (
          <Muted>
            You earn 1 point for every {m(first.earnAmount)} spent; 1 point is worth {m(first.pointValue)}.
          </Muted>
        ) : (
          <Muted>This shop does not run a points programme now. Earlier points are listed below.</Muted>
        )}
      </Card>
      {items.length === 0 ? <Empty title="No points yet">Points you earn and use appear here.</Empty> : null}
      {items.length > 0 ? (
        <Card title="History">
          {items.map((i) => (
            <Row
              key={i.id}
              title={`${i.points > 0 ? '+' : ''}${formatPoints(i.points)} · ${LOYALTY_KIND_LABELS[i.kind]}`}
              subtitle={[
                formatDateTime(i.at),
                i.invoiceNumber ? `receipt ${i.invoiceNumber}` : null,
                i.expiresAt ? `expires ${formatDate(i.expiresAt)}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              onPress={i.saleId ? () => router.push(`/shops/${linkId}/purchase/${i.saleId}`) : undefined}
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
