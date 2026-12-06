import {
  type AquariumDetail,
  type AquariumSummary,
  type MyServices,
  SERVICE_KINDS,
  type ServiceKind,
} from '@abos/contracts';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Choice, Field, Muted, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { keys, useAction } from '../../../src/lib/hooks';
import { buildServiceRequest } from '../../../src/lib/services';

/**
 * Ask a linked shop for a service (Milestone 11a). The person may point at one of their aquariums
 * they already share with this shop, so the shop can read it; nothing is shared by asking.
 */
export default function RequestService() {
  const { linkId } = useLocalSearchParams<{ linkId: string }>();
  const router = useRouter();
  const [kind, setKind] = useState<ServiceKind>('maintenance');
  const [description, setDescription] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [aquariumId, setAquariumId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Aquariums shared with this shop: the list says how many shares each has; the detail says with whom.
  const list = useQuery({
    queryKey: keys.aquariums,
    queryFn: () => api<{ items: AquariumSummary[] }>('/me/aquariums'),
  });
  const details = useQueries({
    queries: (list.data?.items ?? [])
      .filter((a) => a.sharedWith > 0)
      .map((a) => ({
        queryKey: keys.aquarium(a.id),
        queryFn: () => api<AquariumDetail>(`/me/aquariums/${a.id}`),
      })),
  });
  const shared = details
    .flatMap((d) => (d.data ? [d.data] : []))
    .filter((a) => a.shares.some((s) => s.linkId === linkId));

  const send = useAction(
    (body: unknown) => api<MyServices>(`/me/shops/${linkId}/service-requests`, { method: 'POST', body }),
    [keys.services(linkId)],
  );

  async function submit() {
    const parsed = buildServiceRequest({
      kind,
      description,
      sharedAquariumId: aquariumId,
      preferredFrom: from,
      preferredTo: to,
    });
    if (!parsed.ok) return setFormError(parsed.error);
    setFormError(null);
    if (await send.run(parsed.value)) router.back();
  }

  return (
    <Screen>
      {formError || send.error ? <Notice text={(formError ?? send.error)!} /> : null}
      <Choice label="What do you need?" options={SERVICE_KINDS} value={kind} onChange={setKind} />
      <Field
        label="Describe it"
        multiline
        maxLength={2000}
        value={description}
        onChangeText={setDescription}
        placeholder="For example: the glass is green and the filter is noisy"
      />
      <Field
        label="Earliest date (optional)"
        hint="YYYY-MM-DD"
        value={from}
        onChangeText={setFrom}
        autoCapitalize="none"
      />
      <Field
        label="Latest date (optional)"
        hint="YYYY-MM-DD"
        value={to}
        onChangeText={setTo}
        autoCapitalize="none"
      />

      <Card title="Which aquarium? (optional)">
        {shared.length === 0 ? (
          <Muted>
            None of your aquariums is shared with this shop. You can still ask; share one from its page if you
            want the shop to see its water tests and livestock.
          </Muted>
        ) : (
          <>
            <Row
              title="Not about a shared aquarium"
              onPress={() => setAquariumId(null)}
              right={aquariumId === null ? <Muted>Chosen</Muted> : undefined}
            />
            {shared.map((a) => (
              <Row
                key={a.id}
                title={a.name}
                subtitle="Shared with this shop"
                onPress={() => setAquariumId(a.id)}
                right={aquariumId === a.id ? <Muted>Chosen</Muted> : undefined}
              />
            ))}
          </>
        )}
      </Card>
      <Button title="Send to the shop" busy={send.busy} onPress={() => void submit()} />
      <Muted>The shop answers with a quotation in the app or contacts you.</Muted>
    </Screen>
  );
}
