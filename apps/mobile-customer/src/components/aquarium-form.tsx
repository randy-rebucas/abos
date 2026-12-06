import type { AquariumDetail, CreateAquariumRequest } from '@abos/contracts';
import { useState } from 'react';
import { optionalDate, optionalNumber } from '../lib/forms';
import { Button, Card, Choice, Field, Notice } from './ui';

const WATER = { freshwater: 'Freshwater', brackish: 'Brackish', marine: 'Marine' } as const;

/** The aquarium's fields, for both a new aquarium and an edit. */
export function AquariumForm({
  initial,
  submitLabel,
  busy,
  error,
  onSubmit,
}: {
  initial?: AquariumDetail;
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (v: CreateAquariumRequest) => void;
}) {
  const s = (n: number | null | undefined) => (n == null ? '' : String(n));
  const [name, setName] = useState(initial?.name ?? '');
  const [waterType, setWaterType] = useState<keyof typeof WATER>(initial?.waterType ?? 'freshwater');
  const [volume, setVolume] = useState(s(initial?.volumeLiters));
  const [length, setLength] = useState(s(initial?.lengthCm));
  const [width, setWidth] = useState(s(initial?.widthCm));
  const [height, setHeight] = useState(s(initial?.heightCm));
  const [setUpOn, setSetUpOn] = useState(initial?.setUpOn ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [local, setLocal] = useState<string | null>(null);

  function submit() {
    const v = optionalNumber(volume, 'Volume', 100_000);
    const l = optionalNumber(length, 'Length', 1000);
    const w = optionalNumber(width, 'Width', 1000);
    const h = optionalNumber(height, 'Height', 1000);
    const d = optionalDate(setUpOn, 'Set up on');
    for (const p of [v, l, w, h, d]) if (!p.ok) return setLocal(p.error);
    if (!name.trim()) return setLocal('Give the aquarium a name.');
    setLocal(null);
    onSubmit({
      name: name.trim(),
      waterType,
      volumeLiters: v.ok ? v.value : null,
      lengthCm: l.ok ? l.value : null,
      widthCm: w.ok ? w.value : null,
      heightCm: h.ok ? h.value : null,
      setUpOn: d.ok ? d.value : null,
      notes: notes.trim() || null,
    });
  }

  return (
    <Card>
      <Field label="Name" value={name} onChangeText={setName} placeholder="Living room tank" />
      <Choice label="Water" options={WATER} value={waterType} onChange={setWaterType} />
      <Field label="Volume (litres)" value={volume} onChangeText={setVolume} keyboardType="decimal-pad" />
      <Field label="Length (cm)" value={length} onChangeText={setLength} keyboardType="decimal-pad" />
      <Field label="Width (cm)" value={width} onChangeText={setWidth} keyboardType="decimal-pad" />
      <Field label="Height (cm)" value={height} onChangeText={setHeight} keyboardType="decimal-pad" />
      <Field
        label="Set up on"
        value={setUpOn}
        onChangeText={setSetUpOn}
        placeholder="YYYY-MM-DD"
        keyboardType="numbers-and-punctuation"
      />
      <Field label="Notes" value={notes} onChangeText={setNotes} multiline />
      {local || error ? <Notice text={(local ?? error)!} /> : null}
      <Button title={submitLabel} onPress={submit} busy={busy} />
    </Card>
  );
}
