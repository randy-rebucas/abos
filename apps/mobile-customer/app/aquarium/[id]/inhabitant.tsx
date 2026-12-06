import { INHABITANT_KINDS, type InhabitantKind, type SpeciesSummary } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Button, Card, Choice, Field, Muted, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { optionalDate, wholeNumber } from '../../../src/lib/forms';
import { keys, useAction } from '../../../src/lib/hooks';

function useDebounced(value: string, ms: number): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function AddInhabitant() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [kind, setKind] = useState<InhabitantKind>('fish');
  const [search, setSearch] = useState('');
  const [species, setSpecies] = useState<SpeciesSummary | null>(null);
  const [name, setName] = useState('');
  const [count, setCount] = useState('1');
  const [addedOn, setAddedOn] = useState('');
  const [notes, setNotes] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const term = useDebounced(search.trim(), 300);
  const results = useQuery({
    queryKey: ['species', term],
    queryFn: () => api<{ items: SpeciesSummary[] }>('/me/species', { query: { q: term, limit: 8 } }),
    enabled: term.length >= 2 && !species,
  });
  const save = useAction(
    (body: unknown) => api(`/me/aquariums/${id}/inhabitants`, { method: 'POST', body }),
    [keys.aquariums],
  );

  function pick(s: SpeciesSummary) {
    setSpecies(s);
    if (!name.trim()) setName(s.commonNames[0] ?? s.scientificName);
  }

  async function submit() {
    const c = wholeNumber(count, 'How many', 1, 10_000);
    if (!c.ok) return setLocal(c.error);
    const d = optionalDate(addedOn, 'Added on');
    if (!d.ok) return setLocal(d.error);
    if (!name.trim()) return setLocal('Give it a name.');
    setLocal(null);
    const body = {
      kind,
      speciesId: species?.id ?? null,
      name: name.trim(),
      count: c.value,
      addedOn: d.value,
      notes: notes.trim() || null,
    };
    if (await save.run(body)) router.back();
  }

  return (
    <Screen>
      <Card>
        <Choice label="What it is" options={INHABITANT_KINDS} value={kind} onChange={setKind} />
        {species ? (
          <Row
            title={species.scientificName}
            subtitle={species.commonNames.join(', ') || 'Published species'}
            right={<Button title="Change" variant="secondary" onPress={() => setSpecies(null)} />}
          />
        ) : (
          <>
            <Field
              label="Species (optional)"
              value={search}
              onChangeText={setSearch}
              placeholder="Search by common or scientific name"
              autoCorrect={false}
              hint="A published species gives the aquarium its water ranges."
            />
            {(results.data?.items ?? []).map((s) => (
              <Row
                key={s.id}
                title={s.scientificName}
                subtitle={s.commonNames.join(', ')}
                onPress={() => pick(s)}
              />
            ))}
            {term.length >= 2 && results.data?.items.length === 0 ? (
              <Muted>
                No published species matches. You can still add it by name; it gives no water ranges.
              </Muted>
            ) : null}
          </>
        )}
        <Field label="Name" value={name} onChangeText={setName} placeholder="What you call it" />
        <Field label="How many" value={count} onChangeText={setCount} keyboardType="number-pad" />
        <Field
          label="Added on"
          value={addedOn}
          onChangeText={setAddedOn}
          placeholder="YYYY-MM-DD"
          keyboardType="numbers-and-punctuation"
        />
        <Field label="Notes" value={notes} onChangeText={setNotes} multiline />
        {local || save.error ? <Notice text={(local ?? save.error)!} /> : null}
        <Button title="Add" onPress={() => void submit()} busy={save.busy} />
      </Card>
    </Screen>
  );
}
