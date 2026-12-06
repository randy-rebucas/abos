import {
  type TechnicianPack,
  TEST_METHODS,
  type TestMethod,
  WATER_PARAMETER_KEYS,
  WATER_PARAMETERS,
  type WaterParameter,
} from '@abos/contracts';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  Badge,
  Button,
  Card,
  Choice,
  Empty,
  Field,
  Muted,
  Notice,
  Row,
  Screen,
  Toggle,
} from '../../../src/components/ui';
import { localJobState } from '../../../src/lib/outbox';
import { useSync } from '../../../src/lib/sync';
import {
  buildCompletionRecord,
  checkReading,
  type CompletionDraft,
  draftFromRecord,
  EVALUATION_TEXT,
  type MaterialDraft,
  rangeText,
  searchStock,
  TASK_OPTIONS,
  uuid,
} from '../../../src/lib/work';
import { colors } from '../../../src/theme';

const TONE = { in_range: 'success', low: 'warn', high: 'warn', no_reference: 'neutral' } as const;

/**
 * The completion form: summary, tasks, readings judged live against the aquarium's ranges, and
 * materials from the stock in the pack. Saved to the device first; sent when there is a connection.
 * With `fix`, it reopens a record the server refused, under the same client UUID.
 */
export default function CompleteJob() {
  const { id, fix } = useLocalSearchParams<{ id: string; fix?: string }>();
  const router = useRouter();
  const { pack, outbox, owner, addRecord, replaceRecord } = useSync();
  const job = pack?.jobs.find((j) => j.id === id);
  const fixing = fix ? outbox.find((i) => i.clientUuid === fix && i.type === 'record') : undefined;

  const [draft, setDraft] = useState<CompletionDraft | null>(() => {
    if (!job || !owner || !pack) return null;
    const jobWarehouseId = job.warehouse?.id ?? null;
    if (fixing?.type === 'record') {
      const d = draftFromRecord(fixing.record, pack.stock, jobWarehouseId);
      return { ...d, readings: withAllParameters(d.readings) };
    }
    const local = localJobState(outbox, owner, job.id);
    return {
      clientUuid: uuid(),
      jobId: job.id,
      startedAt: local.startedAt ?? job.startedAt ?? new Date().toISOString(),
      completedAt: new Date().toISOString(),
      summary: '',
      tasks: [],
      readings: withAllParameters([]),
      materials: [],
      jobWarehouseId,
    };
  });
  const [method, setMethod] = useState<TestMethod>(
    (draft?.readings.find((r) => r.text)?.method as TestMethod | undefined) ?? 'test_strip',
  );
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const hits = useMemo(
    () => (pack && draft ? searchStock(pack.stock, query, draft.jobWarehouseId) : []),
    [pack, draft, query],
  );

  if (!job || !pack || !draft)
    return (
      <Screen>
        <Empty title="Job not on this device">Download your jobs again from the jobs list.</Empty>
      </Screen>
    );

  const set = (patch: Partial<CompletionDraft>) => setDraft({ ...draft, ...patch });
  const withRange = new Set(job.ranges.map((r) => r.parameter));
  const shown = draft.readings.filter((r) => showAll || withRange.has(r.parameter) || r.text.trim() !== '');
  const warehouseName = (wid: string) =>
    wid === job.warehouse?.id
      ? job.warehouse.name
      : (pack.jobs.find((j) => j.warehouse?.id === wid)?.warehouse?.name ?? 'Other location');

  function setReading(p: WaterParameter, text: string) {
    set({ readings: draft!.readings.map((r) => (r.parameter === p ? { ...r, text } : r)) });
  }
  function addMaterial(s: TechnicianPack['stock'][number]) {
    const existing = draft!.materials.find(
      (m) => m.variantId === s.variantId && m.warehouseId === s.warehouseId,
    );
    if (existing) return;
    const line: MaterialDraft = {
      clientUuid: uuid(),
      variantId: s.variantId,
      warehouseId: s.warehouseId,
      name: s.name,
      sku: s.sku,
      unit: s.unit,
      text: '1',
      billable: job!.chargeMaterials,
    };
    set({ materials: [...draft!.materials, line] });
    setQuery('');
  }
  function setMaterial(clientUuid: string, patch: Partial<MaterialDraft>) {
    set({ materials: draft!.materials.map((m) => (m.clientUuid === clientUuid ? { ...m, ...patch } : m)) });
  }

  function save() {
    const now = new Date();
    const completedAt = new Date(Math.max(now.getTime(), Date.parse(draft!.startedAt))).toISOString();
    const result = buildCompletionRecord({
      ...draft!,
      completedAt: fixing ? draft!.completedAt : completedAt,
      readings: draft!.readings.map((r) => ({ ...r, method })),
    });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors([]);
    if (fixing) replaceRecord(result.record);
    else addRecord(result.record);
    router.back();
  }

  return (
    <Screen>
      <Muted>
        {job.number} · {job.customer.name}
      </Muted>
      {fixing?.error ? <Notice text={`The server refused this record: ${fixing.error.message}`} /> : null}

      <Card title="Work done">
        <Field
          label="Summary"
          value={draft.summary}
          onChangeText={(summary) => set({ summary })}
          multiline
          maxLength={4000}
          placeholder="What you did, and anything the customer or office should know"
        />
        <Text style={{ fontSize: 14, fontWeight: '500', color: colors.ink }}>Tasks</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {TASK_OPTIONS.map((t) => (
            <Toggle
              key={t.key}
              text={t.label}
              on={draft.tasks.includes(t.key)}
              onChange={(on) =>
                set({ tasks: on ? [...draft.tasks, t.key] : draft.tasks.filter((x) => x !== t.key) })
              }
            />
          ))}
        </View>
      </Card>

      <Card title="Water readings">
        <Choice label="Tested with" options={TEST_METHODS} value={method} onChange={setMethod} />
        {shown.length === 0 ? (
          <Muted>This aquarium has no reference ranges. Show all parameters to record readings.</Muted>
        ) : null}
        {shown.map((r) => {
          const c = checkReading(r.parameter, r.text, job.ranges);
          const info = WATER_PARAMETERS[r.parameter];
          return (
            <View key={r.parameter} style={{ gap: 4 }}>
              <Field
                label={`${info.name} (${info.unit})`}
                value={r.text}
                onChangeText={(t) => setReading(r.parameter, t)}
                keyboardType="decimal-pad"
                hint={`Range: ${rangeText(r.parameter, c.range)}`}
              />
              {c.error ? <Notice text={c.error} /> : null}
              {c.evaluation ? <Badge text={EVALUATION_TEXT[c.evaluation]} tone={TONE[c.evaluation]} /> : null}
            </View>
          );
        })}
        <Button
          title={showAll ? 'Show only parameters with a range' : 'Show all parameters'}
          variant="secondary"
          onPress={() => setShowAll(!showAll)}
        />
      </Card>

      <Card title="Materials used">
        <Field
          label="Find a product"
          value={query}
          onChangeText={setQuery}
          placeholder="Name, SKU or barcode"
          autoCapitalize="none"
          autoCorrect={false}
        />
        {query.trim() && hits.length === 0 ? <Muted>No product in this device's stock matches.</Muted> : null}
        {hits.map((s) => (
          <Row
            key={`${s.warehouseId}:${s.variantId}`}
            title={s.name}
            subtitle={`${s.sku} · ${s.onHand} ${s.unit} at ${warehouseName(s.warehouseId)}`}
            onPress={() => addMaterial(s)}
          />
        ))}
        {draft.materials.map((m) => (
          <View
            key={m.clientUuid}
            style={{ gap: 6, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 8 }}
          >
            <Text style={{ fontWeight: '600', color: colors.ink }}>{m.name}</Text>
            <Muted>
              {m.sku} · from {warehouseName(m.warehouseId)}
            </Muted>
            <Field
              label={`Quantity (${m.unit})`}
              value={m.text}
              onChangeText={(text) => setMaterial(m.clientUuid, { text })}
              keyboardType="decimal-pad"
            />
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <Toggle
                text="Charge the customer"
                on={m.billable}
                onChange={(billable) => setMaterial(m.clientUuid, { billable })}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${m.name}`}
                onPress={() =>
                  set({ materials: draft.materials.filter((x) => x.clientUuid !== m.clientUuid) })
                }
                style={{ padding: 8 }}
              >
                <Text style={{ color: colors.danger }}>Remove</Text>
              </Pressable>
            </View>
          </View>
        ))}
      </Card>

      {errors.length > 0 ? <Notice text={errors.join('\n')} /> : null}
      <Button title={fixing ? 'Save and send again' : 'Complete job'} onPress={save} />
      <Muted>Saved on this device first. It is sent when there is a connection.</Muted>
    </Screen>
  );
}

function withAllParameters(readings: CompletionDraft['readings']): CompletionDraft['readings'] {
  return WATER_PARAMETER_KEYS.map(
    (p) =>
      readings.find((r) => r.parameter === p) ?? {
        parameter: p,
        text: '',
        method: 'test_strip' as TestMethod,
      },
  );
}
