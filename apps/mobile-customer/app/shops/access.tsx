import { useInfiniteQuery } from '@tanstack/react-query';
import { Button, Card, Empty, Loading, Muted, Notice, Row, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { errorText } from '../../src/lib/client';
import { formatDateTime } from '../../src/lib/forms';
import { keys } from '../../src/lib/hooks';

type Access = { id: string; shop: { name: string }; aquariumName: string; at: string };
type Page = { items: Access[]; nextCursor: string | null };

/** Every time a shop opened one of the person's aquariums. */
export default function AccessLog() {
  const q = useInfiniteQuery({
    queryKey: keys.access,
    queryFn: ({ pageParam }) => api<Page>('/me/share-access', { query: { cursor: pageParam, limit: 50 } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Muted>Each time a shop opens an aquarium you shared, it is listed here.</Muted>
      {q.isPending ? <Loading /> : null}
      {q.error ? <Notice text={errorText(q.error)} /> : null}
      {q.data && items.length === 0 ? <Empty title="No access yet" /> : null}
      {items.length > 0 ? (
        <Card>
          {items.map((a) => (
            <Row
              key={a.id}
              title={`${a.shop.name} opened ${a.aquariumName}`}
              subtitle={formatDateTime(a.at)}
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
