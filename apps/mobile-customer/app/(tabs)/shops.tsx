import type { ShopLink } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Alert } from 'react-native';
import { Badge, Button, Card, Empty, Loading, Muted, Notice, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { errorText } from '../../src/lib/client';
import { formatDate } from '../../src/lib/forms';
import { keys, useAction } from '../../src/lib/hooks';

export default function Shops() {
  const router = useRouter();
  const q = useQuery({ queryKey: keys.shops, queryFn: () => api<{ items: ShopLink[] }>('/me/shops') });
  const unlink = useAction(
    (id: string) => api(`/me/shops/${id}`, { method: 'DELETE' }),
    [keys.shops, keys.aquariums],
  );
  const active = q.data?.items.filter((l) => l.status === 'active') ?? [];
  const ended = q.data?.items.filter((l) => l.status === 'ended') ?? [];

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isPending ? <Loading /> : null}
      {q.error ? <Notice text={errorText(q.error)} /> : null}
      {unlink.error ? <Notice text={unlink.error} /> : null}
      {q.data && active.length === 0 ? (
        <Empty title="No linked shops">
          Link the shop you buy from to share an aquarium with it, so it can help you with your water and
          livestock.
        </Empty>
      ) : null}
      {active.map((l) => (
        <Card key={l.id} title={l.shop.name} right={<Badge tone="brand" text="Linked" />}>
          <Muted>Linked {formatDate(l.linkedAt)}</Muted>
          <Muted>
            {l.sharedAquariums.length > 0
              ? `Can read: ${l.sharedAquariums.map((a) => a.name).join(', ')}`
              : 'No aquariums shared. Open an aquarium to share it.'}
          </Muted>
          <Button
            title="Unlink"
            variant="danger"
            onPress={() =>
              Alert.alert(
                `Unlink ${l.shop.name}?`,
                'The shop loses access to every aquarium you shared with it. You can link again later with its code.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Unlink', style: 'destructive', onPress: () => void unlink.run(l.id) },
                ],
              )
            }
          />
        </Card>
      ))}
      <Button title="Link a shop" onPress={() => router.push('/shops/link')} />
      <Button title="Access log" variant="secondary" onPress={() => router.push('/shops/access')} />
      {ended.length > 0 ? (
        <Card title="Earlier links">
          {ended.map((l) => (
            <Muted key={l.id}>
              {l.shop.name}: ended {l.endedAt ? formatDate(l.endedAt) : ''}
              {l.endedBy === 'shop' ? ' by the shop' : ''}
            </Muted>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
