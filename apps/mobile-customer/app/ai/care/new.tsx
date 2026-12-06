import type { AquariumSummary, CustomerThread, SpeciesSummary } from '@abos/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { AiShopPicker, useAiShop } from '../../../src/components/ai-shop';
import { SpeciesSearch } from '../../../src/components/species-search';
import { Button, Card, Choice, Field, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { keys, useAction } from '../../../src/lib/hooks';

const NONE = 'none';

/** A new care question, about an aquarium, a species or in general. */
export default function NewCareQuestion() {
  const params = useLocalSearchParams<{ linkId?: string; aquariumId?: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const ai = useAiShop(params.linkId);
  const [aquariumId, setAquariumId] = useState<string>(params.aquariumId || NONE);
  const [species, setSpecies] = useState<SpeciesSummary | null>(null);
  const [message, setMessage] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const aquariums = useQuery({
    queryKey: keys.aquariums,
    queryFn: () => api<{ items: AquariumSummary[] }>('/me/aquariums'),
  });
  const ask = useAction(
    async (body: unknown) => {
      const t = await api<CustomerThread>('/me/care/threads', { method: 'POST', body });
      qc.setQueryData(keys.careThread(t.id), t);
      return t;
    },
    [keys.careThreads, keys.shops],
  );

  async function submit() {
    if (!ai.shopId) return;
    if (!message.trim()) return setLocal('Write your question.');
    setLocal(null);
    const r = await ask.run({
      linkId: ai.shopId,
      aquariumId: aquariumId === NONE ? null : aquariumId,
      speciesId: species?.id ?? null,
      message: message.trim(),
    });
    if (r) router.replace(`/ai/care/${r.value.id}`);
  }

  const tanks = aquariums.data?.items ?? [];
  return (
    <Screen>
      <Card>
        <AiShopPicker ai={ai} />
      </Card>
      <Card>
        {tanks.length > 0 ? (
          <Choice
            label="About an aquarium (optional)"
            options={{ [NONE]: 'None', ...Object.fromEntries(tanks.map((t) => [t.id, t.name])) }}
            value={aquariumId}
            onChange={setAquariumId}
          />
        ) : null}
        {species ? (
          <Row
            title={species.scientificName}
            subtitle={species.commonNames.join(', ')}
            right={<Button title="Change" variant="secondary" onPress={() => setSpecies(null)} />}
          />
        ) : (
          <SpeciesSearch label="About a species (optional)" onPick={setSpecies} />
        )}
        <Field
          label="Your question"
          value={message}
          onChangeText={setMessage}
          multiline
          maxLength={2000}
          placeholder="How often should I feed my neon tetras?"
        />
        {local || ask.error ? <Notice text={(local ?? ask.error)!} /> : null}
        <Button title="Ask" busy={ask.busy} disabled={!ai.shopId} onPress={() => void submit()} />
      </Card>
    </Screen>
  );
}
