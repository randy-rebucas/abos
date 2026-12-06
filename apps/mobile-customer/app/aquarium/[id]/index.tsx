import {
  type AquariumDetail,
  type CustomerMaintenance,
  type CustomerTest,
  EQUIPMENT_KINDS,
  INHABITANT_KINDS,
  MAINTENANCE_TASKS,
  TEST_METHODS,
  type TankParameterView,
  WATER_PARAMETERS,
} from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Alert, View } from 'react-native';
import { Badge, Button, Card, Loading, Muted, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { errorText } from '../../../src/lib/client';
import {
  EVALUATION_LABELS,
  formatDate,
  formatDateTime,
  todayIn,
  deviceTimeZone,
} from '../../../src/lib/forms';
import { keys, useAction } from '../../../src/lib/hooks';
import { space } from '../../../src/theme';

const TONE = { in_range: 'success', low: 'warn', high: 'warn', no_reference: 'neutral' } as const;

function waterLine(p: TankParameterView): string {
  const range = p.range ? `safe ${p.range.min}–${p.range.max} ${p.unit}` : 'no reference range';
  const latest = p.latest
    ? `${p.latest.value} ${p.unit} on ${formatDate(p.latest.measuredAt)}`
    : 'not tested';
  return `${latest} · ${range}`;
}

export default function AquariumScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const q = useQuery({
    queryKey: keys.aquarium(id),
    queryFn: () => api<AquariumDetail>(`/me/aquariums/${id}`),
  });
  const tests = useQuery({
    queryKey: keys.tests(id),
    queryFn: () => api<{ items: CustomerTest[] }>(`/me/aquariums/${id}/tests`, { query: { limit: 5 } }),
  });
  const logs = useQuery({
    queryKey: keys.maintenance(id),
    queryFn: () =>
      api<{ items: CustomerMaintenance[] }>(`/me/aquariums/${id}/maintenance`, { query: { limit: 5 } }),
  });
  const refresh = [keys.aquariums] as const;
  const removeInhabitant = useAction(
    (itemId: string) =>
      api(`/me/aquariums/${id}/inhabitants/${itemId}`, {
        method: 'PATCH',
        body: { removedOn: todayIn(deviceTimeZone()) },
      }),
    refresh,
  );
  const removeEquipment = useAction(
    (itemId: string) => api(`/me/aquariums/${id}/equipment/${itemId}`, { method: 'DELETE' }),
    refresh,
  );
  const unshare = useAction(
    (shareId: string) => api(`/me/aquariums/${id}/shares/${shareId}`, { method: 'DELETE' }),
    [keys.aquariums, keys.shops],
  );

  if (q.isPending) return <Loading />;
  if (q.error) return <Notice text={errorText(q.error)} />;
  const a = q.data;
  const living = a.inhabitants.filter((i) => !i.removedOn);
  const actionError = removeInhabitant.error ?? removeEquipment.error ?? unshare.error;
  const refreshing = q.isRefetching || tests.isRefetching || logs.isRefetching;

  return (
    <Screen
      refreshing={refreshing}
      onRefresh={() => void Promise.all([q.refetch(), tests.refetch(), logs.refetch()])}
    >
      <Stack.Screen options={{ title: a.name }} />
      {actionError ? <Notice text={actionError} /> : null}

      <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
        <Button title="Water test" onPress={() => router.push(`/aquarium/${id}/test`)} />
        <Button
          title="Log maintenance"
          variant="secondary"
          onPress={() => router.push(`/aquarium/${id}/maintenance`)}
        />
        <Button title="Edit" variant="secondary" onPress={() => router.push(`/aquarium/${id}/edit`)} />
      </View>

      <Card title="Water">
        {a.water.map((p) => (
          <Row
            key={p.parameter}
            title={WATER_PARAMETERS[p.parameter].name}
            subtitle={waterLine(p)}
            right={
              p.conflict ? (
                <Badge tone="danger" text="Ranges conflict" />
              ) : p.latest ? (
                <Badge tone={TONE[p.latest.evaluation]} text={EVALUATION_LABELS[p.latest.evaluation]} />
              ) : undefined
            }
          />
        ))}
        {a.water.length === 0 ? <Muted>Record a water test to see your values here.</Muted> : null}
        {a.water.some((p) => p.conflict) ? (
          <Notice
            kind="info"
            text="The species in this aquarium need water ranges that do not overlap, so they may not belong together. Ask your shop."
          />
        ) : null}
        {a.withoutKnowledge.length > 0 ? (
          <Muted>
            No published care facts for {a.withoutKnowledge.map((w) => w.name).join(', ')}, so they add no
            ranges. Ranges come only from published species knowledge, never guesses.
          </Muted>
        ) : null}
      </Card>

      <Card title="Livestock and plants">
        {living.map((i) => (
          <Row
            key={i.id}
            title={`${i.count} × ${i.name}`}
            subtitle={[
              INHABITANT_KINDS[i.kind],
              i.species?.scientificName,
              i.addedOn && `added ${formatDate(i.addedOn)}`,
            ]
              .filter(Boolean)
              .join(' · ')}
            right={
              <Button
                title="Remove"
                variant="secondary"
                onPress={() =>
                  Alert.alert(`Remove ${i.name}?`, 'It stays in the aquarium history.', [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Remove', onPress: () => void removeInhabitant.run(i.id) },
                  ])
                }
              />
            }
          />
        ))}
        {living.length === 0 ? <Muted>Nothing added yet.</Muted> : null}
        <Button
          title="Add livestock or plants"
          variant="secondary"
          onPress={() => router.push(`/aquarium/${id}/inhabitant`)}
        />
        <Button
          title="Check compatibility"
          variant="secondary"
          onPress={() => router.push(`/aquarium/${id}/compatibility`)}
        />
        <Button
          title="Identify a fish or ask about care"
          variant="secondary"
          onPress={() => router.push(`/ai`)}
        />
      </Card>

      <Card title="Equipment">
        {a.equipment.map((e) => (
          <Row
            key={e.id}
            title={e.name}
            subtitle={[EQUIPMENT_KINDS[e.kind], e.installedOn && `installed ${formatDate(e.installedOn)}`]
              .filter(Boolean)
              .join(' · ')}
            right={
              <Button
                title="Delete"
                variant="secondary"
                onPress={() =>
                  Alert.alert(`Delete ${e.name}?`, undefined, [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Delete', style: 'destructive', onPress: () => void removeEquipment.run(e.id) },
                  ])
                }
              />
            }
          />
        ))}
        {a.equipment.length === 0 ? <Muted>No equipment yet.</Muted> : null}
        <Button
          title="Add equipment"
          variant="secondary"
          onPress={() => router.push(`/aquarium/${id}/equipment`)}
        />
      </Card>

      <Card title="Recent water tests">
        {(tests.data?.items ?? []).map((t) => (
          <Row
            key={t.id}
            title={formatDateTime(t.measuredAt)}
            subtitle={`${TEST_METHODS[t.method]} · ${t.values
              .map((v) => `${WATER_PARAMETERS[v.parameter].name} ${v.value}`)
              .join(', ')}`}
          />
        ))}
        {tests.data?.items.length === 0 ? <Muted>No tests yet.</Muted> : null}
      </Card>

      <Card title="Recent maintenance">
        {(logs.data?.items ?? []).map((m) => (
          <Row
            key={m.id}
            title={MAINTENANCE_TASKS[m.task]}
            subtitle={[formatDateTime(m.doneAt), m.notes].filter(Boolean).join(' · ')}
          />
        ))}
        {logs.data?.items.length === 0 ? <Muted>No maintenance logged yet.</Muted> : null}
      </Card>

      <Card title="Shared with">
        {a.shares.map((s) => (
          <Row
            key={s.id}
            title={s.shop.name}
            subtitle={`Since ${formatDate(s.grantedAt)} · read-only`}
            right={
              <Button
                title="Stop"
                variant="secondary"
                onPress={() =>
                  Alert.alert(
                    `Stop sharing with ${s.shop.name}?`,
                    'The shop can no longer see this aquarium.',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Stop sharing', style: 'destructive', onPress: () => void unshare.run(s.id) },
                    ],
                  )
                }
              />
            }
          />
        ))}
        {a.shares.length === 0 ? <Muted>Only you can see this aquarium.</Muted> : null}
        <Button
          title="Share with a shop"
          variant="secondary"
          onPress={() => router.push(`/aquarium/${id}/share`)}
        />
      </Card>
    </Screen>
  );
}
