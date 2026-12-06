import { EQUIPMENT_KINDS, type EquipmentKind } from '@abos/contracts';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Choice, Field, Notice, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { optionalDate } from '../../../src/lib/forms';
import { keys, useAction } from '../../../src/lib/hooks';

export default function AddEquipment() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [kind, setKind] = useState<EquipmentKind>('filter');
  const [name, setName] = useState('');
  const [installedOn, setInstalledOn] = useState('');
  const [notes, setNotes] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const save = useAction(
    (body: unknown) => api(`/me/aquariums/${id}/equipment`, { method: 'POST', body }),
    [keys.aquariums],
  );

  async function submit() {
    const d = optionalDate(installedOn, 'Installed on');
    if (!d.ok) return setLocal(d.error);
    if (!name.trim()) return setLocal('Name the equipment, such as its brand and model.');
    setLocal(null);
    if (await save.run({ kind, name: name.trim(), installedOn: d.value, notes: notes.trim() || null }))
      router.back();
  }

  return (
    <Screen>
      <Card>
        <Choice label="Kind" options={EQUIPMENT_KINDS} value={kind} onChange={setKind} />
        <Field label="Name" value={name} onChangeText={setName} placeholder="Brand and model" />
        <Field
          label="Installed on"
          value={installedOn}
          onChangeText={setInstalledOn}
          placeholder="YYYY-MM-DD"
          keyboardType="numbers-and-punctuation"
        />
        <Field label="Notes" value={notes} onChangeText={setNotes} multiline />
        {local || save.error ? <Notice text={(local ?? save.error)!} /> : null}
        <Button title="Add equipment" onPress={() => void submit()} busy={save.busy} />
      </Card>
    </Screen>
  );
}
