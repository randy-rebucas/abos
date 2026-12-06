import { PHOTO_KINDS, type ServiceReport as Report } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import { Image, View } from 'react-native';
import { Badge, Card, Loading, Muted, Notice, Row, Screen } from '../../../../src/components/ui';
import { api } from '../../../../src/lib/api';
import { errorText } from '../../../../src/lib/client';
import { EVALUATION_LABELS, formatDateTime } from '../../../../src/lib/forms';
import { keys } from '../../../../src/lib/hooks';
import { formatQuantity, kindText, readingLine, readingTone, taskText } from '../../../../src/lib/services';
import { colors, radius, space } from '../../../../src/theme';

/**
 * A service report (Milestone 11a): the snapshot the shop sent when the visit was completed. Water
 * readings show the value, its evaluation against the reference range and nothing more; any advice
 * is the shop's own summary.
 */
export default function ServiceReport() {
  const { id } = useLocalSearchParams<{ linkId: string; id: string }>();
  const q = useQuery({
    queryKey: keys.serviceReport(id),
    queryFn: () => api<Report>(`/me/service-reports/${id}`),
  });

  if (q.isPending) return <Loading />;
  if (q.error)
    return (
      <Screen>
        <Notice text={errorText(q.error)} />
      </Screen>
    );
  const { report: r, photos } = q.data;

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Stack.Screen options={{ title: q.data.number }} />
      <Card title={r.job.title} right={<Badge tone="success" text="Completed" />}>
        <Muted>
          {kindText(r.job.kind)} · {r.job.number} · {r.shop}
        </Muted>
        {r.aquarium ? <Muted>Aquarium: {r.aquarium}</Muted> : null}
        {r.address ? <Muted>At {r.address}</Muted> : null}
        <Muted>
          {formatDateTime(r.startedAt)} to {formatDateTime(r.completedAt)}
        </Muted>
        {r.technicians.length > 0 ? <Muted>By {r.technicians.join(', ')}</Muted> : null}
      </Card>

      {r.summary ? (
        <Card title="From the shop">
          <Muted>{r.summary}</Muted>
        </Card>
      ) : null}

      {r.tasks.length > 0 ? (
        <Card title="Work done">
          {r.tasks.map((t, i) => (
            <Row key={i} title={taskText(t)} />
          ))}
        </Card>
      ) : null}

      {r.readings.length > 0 ? (
        <Card title="Water tests">
          {r.readings.map((reading) => (
            <Row
              key={reading.parameter}
              title={readingLine(reading)}
              right={<Badge tone={readingTone(reading)} text={EVALUATION_LABELS[reading.evaluation]} />}
            />
          ))}
        </Card>
      ) : null}

      {r.materials.length > 0 ? (
        <Card title="Materials used">
          {r.materials.map((m, i) => (
            <Row key={i} title={m.name} right={<Muted>{`${formatQuantity(m.quantity)} ${m.unit}`}</Muted>} />
          ))}
        </Card>
      ) : null}

      {photos.length > 0 ? (
        <Card title="Photos">
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {photos.map((p) =>
              p.url ? (
                <View key={p.id} style={{ gap: space.xs }}>
                  <Image
                    source={{ uri: p.url }}
                    accessibilityLabel={p.caption ?? `${PHOTO_KINDS[p.kind]} photo`}
                    style={{
                      width: 140,
                      height: 140,
                      borderRadius: radius,
                      borderWidth: 1,
                      borderColor: colors.line,
                    }}
                  />
                  <Muted>{p.caption ? `${PHOTO_KINDS[p.kind]}: ${p.caption}` : PHOTO_KINDS[p.kind]}</Muted>
                </View>
              ) : (
                <Muted key={p.id}>Photo no longer available</Muted>
              ),
            )}
          </View>
        </Card>
      ) : null}
    </Screen>
  );
}
