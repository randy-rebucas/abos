import { IDENTIFICATION_STATUSES, type IdentificationStatus } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Badge, Button, Card, Empty, Loading, Notice, Row, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { errorText } from '../../src/lib/client';
import { formatDateTime } from '../../src/lib/forms';
import { keys } from '../../src/lib/hooks';

type Summary = {
  id: string;
  status: IdentificationStatus;
  topScientificName: string | null;
  topCommonName: string | null;
  topConfidence: number | null;
  photos: number;
  createdAt: string;
};
type Page = { items: Summary[]; nextCursor: string | null };

const TONE = { likely: 'success', uncertain: 'warn', not_identified: 'neutral' } as const;

/** The person's earlier identifications, newest first. */
export default function Identifications() {
  const router = useRouter();
  const q = useInfiniteQuery({
    queryKey: keys.identifications,
    queryFn: ({ pageParam }) => api<Page>('/me/identifications', { query: { cursor: pageParam, limit: 30 } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isPending ? <Loading /> : null}
      {q.error ? <Notice text={errorText(q.error)} /> : null}
      {q.data && items.length === 0 ? (
        <Empty title="No identifications yet">Identifications you ask for appear here.</Empty>
      ) : null}
      {items.length > 0 ? (
        <Card>
          {items.map((i) => (
            <Row
              key={i.id}
              title={i.topCommonName ?? i.topScientificName ?? IDENTIFICATION_STATUSES[i.status]}
              subtitle={[
                i.topCommonName && i.topScientificName ? i.topScientificName : null,
                i.topConfidence !== null ? `${Math.round(i.topConfidence * 100)}%` : null,
                `${i.photos} ${i.photos === 1 ? 'photo' : 'photos'}`,
                formatDateTime(i.createdAt),
              ]
                .filter(Boolean)
                .join(' · ')}
              onPress={() => router.push(`/ai/identification/${i.id}`)}
              right={<Badge tone={TONE[i.status]} text={IDENTIFICATION_STATUSES[i.status]} />}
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
