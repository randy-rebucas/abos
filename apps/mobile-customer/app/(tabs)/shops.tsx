import type { MyStore } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Alert } from 'react-native';
import { useShops } from '../../src/components/ai-shop';
import { Badge, Button, Card, Empty, Loading, Muted, Notice, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { errorText } from '../../src/lib/client';
import { formatDate } from '../../src/lib/forms';
import { keys, useAction } from '../../src/lib/hooks';

export default function Shops() {
  const router = useRouter();
  const q = useShops();
  const unlink = useAction(
    (id: string) => api(`/me/shops/${id}`, { method: 'DELETE' }),
    [keys.shops, keys.aquariums],
  );
  // Linked shops with an online store (Milestone 11c).
  const stores = useQuery({
    queryKey: ['my-stores'],
    queryFn: () => api<{ items: MyStore[] }>('/me/stores'),
  });
  const storeOf = (linkId: string) => stores.data?.items.find((s) => s.linkId === linkId) ?? null;
  const active = q.data?.items.filter((l) => l.status === 'active') ?? [];
  const ended = q.data?.items.filter((l) => l.status === 'ended') ?? [];

  return (
    <Screen
      refreshing={q.isRefetching}
      onRefresh={() => {
        void q.refetch();
        void stores.refetch();
      }}
    >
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
        <Card
          key={l.id}
          title={l.shop.name}
          right={
            l.crm?.status === 'proposed' ? (
              <Badge tone="warn" text="Record request" />
            ) : (
              <Badge tone="brand" text="Linked" />
            )
          }
        >
          <Muted>Linked {formatDate(l.linkedAt)}</Muted>
          <Muted>
            {l.sharedAquariums.length > 0
              ? `Can read: ${l.sharedAquariums.map((a) => a.name).join(', ')}`
              : 'No aquariums shared. Open an aquarium to share it.'}
          </Muted>
          {l.crm?.status === 'proposed' ? (
            <Muted>The shop asks to link your customer record. Open the shop to approve or decline.</Muted>
          ) : null}
          {storeOf(l.id) ? (
            <Button
              title={
                storeOf(l.id)!.wholesale ? 'Order online (you can order for your business)' : 'Order online'
              }
              onPress={() => router.push(`/store/${storeOf(l.id)!.slug}`)}
            />
          ) : null}
          <Button
            title={l.crm?.status === 'linked' ? 'Purchases, points and member card' : 'Open'}
            variant="secondary"
            onPress={() => router.push(`/shops/${l.id}`)}
          />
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
      {stores.data && stores.data.items.length > 0 ? (
        <Button title="My online orders" variant="secondary" onPress={() => router.push('/shop-orders')} />
      ) : null}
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
