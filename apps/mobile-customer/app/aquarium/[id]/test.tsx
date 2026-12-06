import { TEST_METHODS, type TestMethod, WATER_PARAMETERS, type WaterParameter } from '@abos/contracts';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Choice, Field, Notice, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { parseTestValues } from '../../../src/lib/forms';
import { keys, useAction } from '../../../src/lib/hooks';

const PARAMS = Object.keys(WATER_PARAMETERS) as WaterParameter[];
const METHODS = Object.fromEntries(
  Object.entries(TEST_METHODS).filter(([k]) => k !== 'sensor' && k !== 'lab'),
) as Record<Exclude<TestMethod, 'sensor' | 'lab'>, string>;

export default function WaterTest() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [method, setMethod] = useState<keyof typeof METHODS>('test_strip');
  const [values, setValues] = useState<Partial<Record<WaterParameter, string>>>({});
  const [notes, setNotes] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const save = useAction(
    (body: unknown) => api(`/me/aquariums/${id}/tests`, { method: 'POST', body }),
    [keys.aquariums, keys.tests(id)],
  );

  async function submit() {
    const parsed = parseTestValues(values);
    if (!parsed.ok) return setLocal(parsed.error);
    setLocal(null);
    if (await save.run({ method, values: parsed.value, notes: notes.trim() || null })) router.back();
  }

  return (
    <Screen>
      <Card>
        <Choice label="How you tested" options={METHODS} value={method} onChange={setMethod} />
        {PARAMS.map((p) => (
          <Field
            key={p}
            label={`${WATER_PARAMETERS[p].name} (${WATER_PARAMETERS[p].unit})`}
            value={values[p] ?? ''}
            onChangeText={(t) => setValues((v) => ({ ...v, [p]: t }))}
            keyboardType="decimal-pad"
          />
        ))}
        <Field label="Notes" value={notes} onChangeText={setNotes} multiline />
        {local || save.error ? <Notice text={(local ?? save.error)!} /> : null}
        <Button title="Save test" onPress={() => void submit()} busy={save.busy} />
      </Card>
    </Screen>
  );
}
