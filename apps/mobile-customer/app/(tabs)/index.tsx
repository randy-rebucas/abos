import type { AquariumSummary } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Badge, Button, Card, Empty, Loading, Muted, Notice, Row, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { errorText } from '../../src/lib/client';
import { formatDateTime } from '../../src/lib/forms';
import { keys } from '../../src/lib/hooks';

function counts(a: AquariumSummary): string {
  const parts = [
    a.counts.fish && `${a.counts.fish} fish`,
    a.counts.invertebrate && `${a.counts.invertebrate} invertebrates`,
    a.counts.coral && `${a.counts.coral} corals`,
    a.counts.plant && `${a.counts.plant} plants`,
  ].filter(Boolean);
  const tested = a.lastTestAt ? `tested ${formatDateTime(a.lastTestAt)}` : 'no water test yet';
  return [parts.join(', ') || 'Empty', tested].join(' · ');
}

export default function Aquariums() {
  const router = useRouter();
  const q = useQuery({
    queryKey: keys.aquariums,
    queryFn: () => api<{ items: AquariumSummary[] }>('/me/aquariums'),
  });

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isPending ? <Loading /> : null}
      {q.error ? <Notice text={errorText(q.error)} /> : null}
      {q.data && q.data.items.length === 0 ? (
        <Empty title="No aquariums yet">
          Add your aquarium to keep its water tests, livestock and maintenance in one place.
        </Empty>
      ) : null}
      {q.data && q.data.items.length > 0 ? (
        <Card>
          {q.data.items.map((a) => (
            <Row
              key={a.id}
              title={a.name}
              subtitle={counts(a)}
              onPress={() => router.push(`/aquarium/${a.id}`)}
              right={
                a.outOfRange > 0 ? (
                  <Badge tone="warn" text={`${a.outOfRange} out of range`} />
                ) : a.sharedWith > 0 ? (
                  <Badge tone="brand" text="Shared" />
                ) : undefined
              }
            />
          ))}
        </Card>
      ) : null}
      <Button title="Add an aquarium" onPress={() => router.push('/aquarium/new')} />
      <Button
        title="Identify a fish or ask about care"
        variant="secondary"
        onPress={() => router.push('/ai')}
      />
      <Muted>Your aquariums are private. A shop sees one only if you share it.</Muted>
    </Screen>
  );
}
