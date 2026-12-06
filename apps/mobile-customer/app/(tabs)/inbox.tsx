import { NOTIFICATION_KINDS, type NotificationView } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Badge, Button, Card, Empty, Loading, Notice, Row, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { errorText } from '../../src/lib/client';
import { formatDateTime } from '../../src/lib/forms';
import { keys, useAction } from '../../src/lib/hooks';
import { serviceRoute } from '../../src/lib/services';
import { orderRoute } from '../../src/lib/store';

type Page = { items: NotificationView[]; unread: number; nextCursor: string | null };

/** Reminders and shop notices; they arrive here whether or not push is on. */
export default function Inbox() {
  const router = useRouter();
  const q = useInfiniteQuery({
    queryKey: [...keys.notifications, 'list'],
    queryFn: ({ pageParam }) => api<Page>('/me/notifications', { query: { cursor: pageParam, limit: 30 } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const mark = useAction(
    (body: { ids: string[] } | { all: true }) => api('/me/notifications/read', { method: 'POST', body }),
    [keys.notifications],
  );
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = q.data?.pages[0]?.unread ?? 0;

  function open(n: NotificationView) {
    if (!n.readAt) void mark.run({ ids: [n.id] });
    const service = serviceRoute(n.kind, n.data) ?? orderRoute(n.kind, n.data);
    if (service) router.push(service);
    else if (n.kind === 'crm_link' && n.data.linkId) router.push(`/shops/${n.data.linkId}`);
    else if (n.data.aquariumId) router.push(`/aquarium/${n.data.aquariumId}`);
    else if (n.kind === 'shop_link') router.push('/shops');
    else if (n.data.reminderId) router.push('/reminders');
  }

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isPending ? <Loading /> : null}
      {q.error ? <Notice text={errorText(q.error)} /> : null}
      {mark.error ? <Notice text={mark.error} /> : null}
      {unread > 0 ? (
        <Button
          title="Mark all read"
          variant="secondary"
          busy={mark.busy}
          onPress={() => void mark.run({ all: true })}
        />
      ) : null}
      {q.data && items.length === 0 ? (
        <Empty title="Nothing here yet">Your reminders and shop notices appear here.</Empty>
      ) : null}
      {items.length > 0 ? (
        <Card>
          {items.map((n) => (
            <Row
              key={n.id}
              title={n.title}
              subtitle={`${n.body}\n${NOTIFICATION_KINDS[n.kind]} · ${formatDateTime(n.createdAt)}`}
              onPress={() => open(n)}
              right={n.readAt ? undefined : <Badge tone="brand" text="New" />}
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
