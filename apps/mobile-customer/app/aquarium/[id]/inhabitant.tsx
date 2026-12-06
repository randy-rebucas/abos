import { INHABITANT_KINDS, type InhabitantKind, type SpeciesSummary } from '@abos/contracts';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { SpeciesSearch } from '../../../src/components/species-search';
import { Button, Card, Choice, Field, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { optionalDate, wholeNumber } from '../../../src/lib/forms';
import { keys, useAction } from '../../../src/lib/hooks';

export default function AddInhabitant() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [kind, setKind] = useState<InhabitantKind>('fish');
  const [species, setSpecies] = useState<SpeciesSummary | null>(null);
  const [name, setName] = useState('');
  const [count, setCount] = useState('1');
  const [addedOn, setAddedOn] = useState('');
  const [notes, setNotes] = useState('');
  const [local, setLocal] = useState<string | null>(null);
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
          <SpeciesSearch
            label="Species (optional)"
            hint="A published species gives the aquarium its water ranges."
            noMatch="No published species matches. You can still add it by name; it gives no water ranges."
            onPick={pick}
          />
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
