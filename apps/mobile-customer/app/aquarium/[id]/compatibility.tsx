import {
  type AquariumCompatibility,
  type AquariumCompatibilityExplanation,
  COMPATIBILITY_CHECKS,
  COMPATIBILITY_VERDICTS,
} from '@abos/contracts';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { AiShopPicker, useAiShop } from '../../../src/components/ai-shop';
import { SpeciesSearch } from '../../../src/components/species-search';
import { Badge, Button, Card, Field, Muted, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import {
  additionsBody,
  checkLine,
  type PlannedAddition,
  sortChecks,
  subjectName,
  VERDICT_TONES,
} from '../../../src/lib/ai';
import { keys, useAction } from '../../../src/lib/hooks';
import { colors, space } from '../../../src/theme';

function Result({ r }: { r: AquariumCompatibility }) {
  const name = (key: string) => subjectName(r, key);
  return (
    <>
      <Card
        title="Result"
        right={<Badge tone={VERDICT_TONES[r.verdict]} text={COMPATIBILITY_VERDICTS[r.verdict]} />}
      >
        <Muted>
          {r.aquarium.name} · {r.aquarium.waterType}
          {r.aquarium.volumeLiters ? ` · ${r.aquarium.volumeLiters} L` : ' · volume not set'}
        </Muted>
        <Muted>
          Checked:{' '}
          {r.subjects
            .map((s) => `${s.name}${s.quantity ? ` × ${s.quantity}` : ''}${s.inTank ? '' : ' (to add)'}`)
            .join(', ')}
        </Muted>
        {r.notChecked.length > 0 ? (
          <Muted>Not checked (no published species): {r.notChecked.map((n) => n.name).join(', ')}</Muted>
        ) : null}
        <Muted>These are rules applied to published species facts. Missing facts stay missing.</Muted>
      </Card>
      {r.subjectChecks.map((s) => (
        <Card
          key={s.subject}
          title={name(s.subject)}
          right={<Badge tone={VERDICT_TONES[s.verdict]} text={COMPATIBILITY_VERDICTS[s.verdict]} />}
        >
          {sortChecks(s.checks).map((c, i) => (
            <Muted key={i}>• {checkLine(c)}</Muted>
          ))}
        </Card>
      ))}
      {r.pairs.map((p) => (
        <Card
          key={`${p.a}|${p.b}`}
          title={`${name(p.a)} with ${name(p.b)}`}
          right={<Badge tone={VERDICT_TONES[p.verdict]} text={COMPATIBILITY_VERDICTS[p.verdict]} />}
        >
          {sortChecks(p.checks).map((c, i) => (
            <Muted key={i}>• {checkLine(c)}</Muted>
          ))}
        </Card>
      ))}
      {r.citations.length > 0 ? (
        <Card title="Sources">
          {r.citations.map((c, i) => (
            <Muted key={i}>
              {name(c.subject)}, {c.fact}: {c.sourceTitle}
              {c.note ? ` (${c.note})` : ''}
            </Muted>
          ))}
        </Card>
      ) : null}
    </>
  );
}

function Explanation({ e }: { e: AquariumCompatibilityExplanation['explanation'] }) {
  return (
    <Card title="In plain words">
      <Text style={{ color: colors.ink, fontSize: 15 }}>{e.summary}</Text>
      {e.points.map((p, i) => (
        <View key={i} style={{ gap: 2 }}>
          <Text style={{ color: colors.ink }}>• {p.text}</Text>
          {p.checks.length > 0 ? (
            <Muted>
              Based on: {p.checks.map((c) => `${COMPATIBILITY_CHECKS[c.check]} (${c.id})`).join(', ')}
            </Muted>
          ) : null}
        </View>
      ))}
      {e.missingKnowledge.length > 0 ? (
        <>
          <Muted>Not known from published knowledge:</Muted>
          {e.missingKnowledge.map((m, i) => (
            <Muted key={i}>• {m}</Muted>
          ))}
        </>
      ) : null}
      <Muted>Worded by AI ({e.model}); the verdict above comes from the rules and does not change.</Muted>
    </Card>
  );
}

/**
 * Compatibility for this aquarium: what lives in it plus species the person is thinking of adding.
 * The rule check is free; "Explain in plain words" uses a linked shop's AI.
 */
export default function AquariumCompatibilityScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const ai = useAiShop();
  const [adds, setAdds] = useState<PlannedAddition[]>([]);
  const [local, setLocal] = useState<string | null>(null);
  const [result, setResult] = useState<AquariumCompatibility | null>(null);
  const [explanation, setExplanation] = useState<AquariumCompatibilityExplanation['explanation'] | null>(
    null,
  );
  const check = useAction((add: unknown) =>
    api<AquariumCompatibility>(`/me/aquariums/${id}/compatibility`, { method: 'POST', body: { add } }),
  );
  const explain = useAction(
    (linkId: string, add: unknown) =>
      api<AquariumCompatibilityExplanation>(`/me/aquariums/${id}/compatibility/explain`, {
        method: 'POST',
        body: { linkId, add },
      }),
    [keys.shops],
  );

  function body() {
    const b = additionsBody(adds);
    if (!b.ok) {
      setLocal(b.error);
      return null;
    }
    setLocal(null);
    return b.value;
  }
  async function runCheck() {
    const add = body();
    if (!add) return;
    setExplanation(null);
    const r = await check.run(add);
    if (r) setResult(r.value);
  }
  async function runExplain() {
    const add = body();
    if (!add || !ai.shopId) return;
    const r = await explain.run(ai.shopId, add);
    if (r) {
      setResult(r.value.result);
      setExplanation(r.value.explanation);
    }
  }
  function update(speciesId: string, quantity: string) {
    setAdds((all) => all.map((a) => (a.speciesId === speciesId ? { ...a, quantity } : a)));
    setResult(null);
    setExplanation(null);
  }

  return (
    <Screen>
      <Card title="Thinking of adding">
        <Muted>Leave this empty to check only what lives in the aquarium now.</Muted>
        {adds.map((a) => (
          <View key={a.speciesId} style={{ gap: space.xs }}>
            <Row
              title={a.name}
              right={
                <Button
                  title="Remove"
                  variant="secondary"
                  onPress={() => {
                    setAdds((all) => all.filter((x) => x.speciesId !== a.speciesId));
                    setResult(null);
                    setExplanation(null);
                  }}
                />
              }
            />
            <Field
              label={`How many ${a.name} (optional)`}
              value={a.quantity}
              onChangeText={(v) => update(a.speciesId, v)}
              keyboardType="number-pad"
            />
          </View>
        ))}
        {adds.length < 30 ? (
          <SpeciesSearch
            label="Add a species"
            onPick={(s) => {
              if (adds.some((a) => a.speciesId === s.id)) return;
              setAdds((all) => [
                ...all,
                { speciesId: s.id, name: s.commonNames[0] ?? s.scientificName, quantity: '' },
              ]);
              setResult(null);
              setExplanation(null);
            }}
          />
        ) : null}
        {local || check.error ? <Notice text={(local ?? check.error)!} /> : null}
        <Button title="Check compatibility" busy={check.busy} onPress={() => void runCheck()} />
        <Muted>The rule check is free and needs no shop.</Muted>
      </Card>
      {result ? <Result r={result} /> : null}
      {explanation ? <Explanation e={explanation} /> : null}
      {result && !explanation ? (
        <Card title="Explain in plain words">
          <AiShopPicker ai={ai} />
          {explain.error ? <Notice text={explain.error} /> : null}
          <Button
            title="Explain in plain words"
            variant="secondary"
            busy={explain.busy}
            disabled={!ai.shopId}
            onPress={() => void runExplain()}
          />
        </Card>
      ) : null}
    </Screen>
  );
}
