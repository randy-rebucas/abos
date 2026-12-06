import {
  type CustomerIdentification,
  IDENTIFICATION_STATUSES,
  type IdentificationCandidate,
  type Species,
} from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Alert, Image, View } from 'react-native';
import { Badge, Button, Card, Loading, Muted, Notice, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { confidenceText } from '../../../src/lib/ai';
import { errorText } from '../../../src/lib/client';
import { formatDate, formatDateTime } from '../../../src/lib/forms';
import { keys, useAction } from '../../../src/lib/hooks';
import { colors, radius, space } from '../../../src/theme';

const TONE = { likely: 'success', uncertain: 'warn', not_identified: 'neutral' } as const;
const BAND_TONE = { high: 'success', medium: 'brand', low: 'warn' } as const;

function range(r: { min: number; max: number } | null, unit: string): string | null {
  return r ? `${r.min}–${r.max}${unit}` : null;
}

/** Published care facts for a candidate, each with the source it was published from. */
function Knowledge({ s }: { s: Species }) {
  const facts = [
    s.waterType ? `Water: ${s.waterType}` : null,
    range(s.temperature, ' °C') ? `Temperature: ${range(s.temperature, ' °C')}` : null,
    range(s.ph, '') ? `pH: ${range(s.ph, '')}` : null,
    range(s.hardness, ' dGH') ? `Hardness: ${range(s.hardness, ' dGH')}` : null,
    s.adultSizeCm ? `Adult size: ${s.adultSizeCm} cm` : null,
    s.minTankLiters ? `Smallest aquarium: ${s.minTankLiters} L` : null,
    s.minGroupSize ? `Keep at least ${s.minGroupSize} together` : null,
    s.temperament ? `Temperament: ${s.temperament.replace(/_/g, ' ')}` : null,
    s.diet ? `Diet: ${s.diet}` : null,
    s.careLevel ? `Care level: ${s.careLevel}` : null,
  ].filter((f): f is string => f !== null);
  const sources = [...new Map(s.citations.map((c) => [c.sourceTitle, c])).values()];
  return (
    <>
      <Muted>Published knowledge, version {s.version}</Muted>
      {facts.map((f) => (
        <Muted key={f}>• {f}</Muted>
      ))}
      {facts.length === 0 ? <Muted>No care facts are published for it yet.</Muted> : null}
      {sources.length > 0 ? <Muted>Sources: {sources.map((c) => c.sourceTitle).join('; ')}</Muted> : null}
    </>
  );
}

function Candidate({ c }: { c: IdentificationCandidate }) {
  return (
    <Card
      title={c.commonNames[0] ?? c.scientificName}
      right={<Badge tone={BAND_TONE[c.confidenceBand]} text={confidenceText(c)} />}
    >
      <Muted>
        {c.scientificName}
        {c.commonNames.length > 1 ? ` · also ${c.commonNames.slice(1).join(', ')}` : ''}
      </Muted>
      {c.warnings.map((w, i) => (
        <Notice key={i} kind="info" text={w} />
      ))}
      {c.visibleFeatures.length > 0 ? (
        <>
          <Muted>What in the photos fits:</Muted>
          {c.visibleFeatures.map((f, i) => (
            <Muted key={i}>• {f}</Muted>
          ))}
        </>
      ) : null}
      {c.lookAlikes.length > 0 ? (
        <>
          <Muted>Look-alikes and how to tell them apart:</Muted>
          {c.lookAlikes.map((l, i) => (
            <Muted key={i}>
              • {l.scientificName}
              {l.commonName ? ` (${l.commonName})` : ''}: {l.howToTell}
            </Muted>
          ))}
        </>
      ) : null}
      {c.knowledge ? (
        <Knowledge s={c.knowledge} />
      ) : (
        <Muted>No published knowledge for this species yet, so no care facts are shown.</Muted>
      )}
    </Card>
  );
}

export default function IdentificationScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const q = useQuery({
    queryKey: keys.identification(id),
    queryFn: () => api<CustomerIdentification>(`/me/identifications/${id}`),
  });
  const remove = useAction(
    () => api(`/me/identifications/${id}`, { method: 'DELETE' }),
    [keys.identifications],
  );

  if (q.isPending) return <Loading />;
  if (q.error) return <Notice text={errorText(q.error)} />;
  const r = q.data;

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Card
        title={IDENTIFICATION_STATUSES[r.status]}
        right={<Badge tone={TONE[r.status]} text={`Photos: ${r.imageQuality}`} />}
      >
        <Muted>
          {formatDateTime(r.createdAt)}
          {r.shop ? ` · AI from ${r.shop.name}` : ''}
          {r.aquarium ? ` · ${r.aquarium.name}` : ''}
        </Muted>
        {r.notes ? <Muted>Your notes: {r.notes}</Muted> : null}
      </Card>
      {/* The rules put the estimate notice first, then what the outcome calls for (ADR-033). */}
      {r.limitations.map((n, i) => (
        <Notice key={i} kind="info" text={n} />
      ))}
      {r.photos.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {r.photos.map((p) =>
            p.url && !p.deleted ? (
              <Image
                key={p.id}
                source={{ uri: p.url }}
                accessibilityLabel="Your photo"
                style={{
                  width: 96,
                  height: 96,
                  borderRadius: radius,
                  borderWidth: 1,
                  borderColor: colors.line,
                }}
              />
            ) : (
              <Muted key={p.id}>Photo deleted</Muted>
            ),
          )}
        </View>
      ) : null}
      {r.photos.some((p) => !p.deleted) ? (
        <Muted>
          Photos are kept until {formatDate(r.photos.find((p) => !p.deleted)!.expiresAt)}; this result stays.
        </Muted>
      ) : null}
      {r.candidates.map((c) => (
        <Candidate key={c.rank} c={c} />
      ))}
      {remove.error ? <Notice text={remove.error} /> : null}
      <Button
        title="Delete"
        variant="danger"
        busy={remove.busy}
        onPress={() =>
          Alert.alert('Delete this identification?', 'Its photos are deleted too.', [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Delete',
              style: 'destructive',
              onPress: () => void remove.run().then((ok) => ok && router.back()),
            },
          ])
        }
      />
    </Screen>
  );
}
