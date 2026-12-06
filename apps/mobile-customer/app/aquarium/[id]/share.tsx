import type { AquariumDetail, ShopLink } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Button, Card, Empty, Loading, Muted, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { errorText } from '../../../src/lib/client';
import { keys, useAction } from '../../../src/lib/hooks';

export default function ShareAquarium() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const aquarium = useQuery({
    queryKey: keys.aquarium(id),
    queryFn: () => api<AquariumDetail>(`/me/aquariums/${id}`),
  });
  const shops = useQuery({ queryKey: keys.shops, queryFn: () => api<{ items: ShopLink[] }>('/me/shops') });
  const share = useAction(
    (linkId: string) => api(`/me/aquariums/${id}/shares`, { method: 'POST', body: { linkId } }),
    [keys.aquariums, keys.shops],
  );

  const err = aquarium.error ?? shops.error;
  if (err) return <Notice text={errorText(err)} />;
  if (!aquarium.data || !shops.data) return <Loading />;
  const shared = new Set(aquarium.data.shares.map((s) => s.linkId));
  const active = shops.data.items.filter((l) => l.status === 'active');

  return (
    <Screen>
      <Muted>
        A shop you share with can read this aquarium: its water tests, livestock, equipment and maintenance.
        It cannot change anything. Every time the shop opens it is listed in Shops → Access log. You can stop
        sharing at any time.
      </Muted>
      {share.error ? <Notice text={share.error} /> : null}
      {active.length === 0 ? (
        <Empty title="No linked shops">Link a shop first with the code or QR code it gives you.</Empty>
      ) : (
        <Card>
          {active.map((l) => (
            <Row
              key={l.id}
              title={l.shop.name}
              right={
                shared.has(l.id) ? (
                  <Muted>Shared</Muted>
                ) : (
                  <Button
                    title="Share"
                    busy={share.busy}
                    onPress={async () => {
                      if (await share.run(l.id)) router.back();
                    }}
                  />
                )
              }
            />
          ))}
        </Card>
      )}
      <Button title="Link a shop" variant="secondary" onPress={() => router.push('/shops/link')} />
    </Screen>
  );
}
