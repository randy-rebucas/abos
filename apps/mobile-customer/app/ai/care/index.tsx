import type { CustomerThreadSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Button, Card, Empty, Loading, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { errorText } from '../../../src/lib/client';
import { formatDate, formatDateTime } from '../../../src/lib/forms';
import { keys } from '../../../src/lib/hooks';

type Page = { items: CustomerThreadSummary[]; nextCursor: string | null };

/** The person's care questions, most recent first. Only they can see them. */
export default function CareThreads() {
  const router = useRouter();
  const q = useInfiniteQuery({
    queryKey: keys.careThreads,
    queryFn: ({ pageParam }) => api<Page>('/me/care/threads', { query: { cursor: pageParam, limit: 30 } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isPending ? <Loading /> : null}
      {q.error ? <Notice text={errorText(q.error)} /> : null}
      {q.data && items.length === 0 ? (
        <Empty title="No questions yet">Ask about feeding, water or keeping a species.</Empty>
      ) : null}
      {items.length > 0 ? (
        <Card>
          {items.map((t) => (
            <Row
              key={t.id}
              title={t.title}
              subtitle={[
                t.aquarium?.name,
                t.species ? (t.species.commonName ?? t.species.scientificName) : null,
                `${t.messageCount} messages · ${formatDateTime(t.lastMessageAt)}`,
                `kept until ${formatDate(t.expiresAt)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
              onPress={() => router.push(`/ai/care/${t.id}`)}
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
      <Button title="Ask a question" onPress={() => router.push('/ai/care/new')} />
    </Screen>
  );
}
