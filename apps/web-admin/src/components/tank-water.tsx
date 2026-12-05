'use client';

import {
  WATER_PARAMETER_KEYS,
  WATER_PARAMETERS,
  TEST_METHODS,
  type Tank,
  type TankWater,
  type TestMethod,
  type WaterParameter,
  type WaterTest,
} from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import {
  BASIS_LABELS,
  EVALUATION_LABELS,
  EVALUATION_TONES,
  formatParam,
  formatRange,
  localToIso,
  parseParam,
  scaleHint,
  useCareAccess,
} from '@/lib/care';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { FormShell } from './customer-form';
import { ReasonAction } from './reason-action';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Input,
  Loading,
  Select,
  Table,
  Td,
  Textarea,
} from './ui';
import { parseValues, TestValues, type ValueDraft, WaterValuesInput } from './water-values';

/** Invalidates everything that shows water state (the tank's, its system's, the overview). */
export function useRefreshWater() {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  return () => {
    void qc.invalidateQueries({ queryKey: ['tank-water', tenantId] });
    void qc.invalidateQueries({ queryKey: ['water-tests', tenantId] });
    void qc.invalidateQueries({ queryKey: ['care-overview', tenantId] });
  };
}

/** A tank's water: effective ranges and their sources, tests, and the tank's own overrides. */
export function TankWaterSection({ tank }: { tank: Tank }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCareAccess();
  const water = useQuery({
    queryKey: ['tank-water', tenantId, tank.id],
    queryFn: () => api<TankWater>(`/tanks/${tank.id}/water`),
  });

  if (water.isLoading) return <Loading label="Loading water" />;
  if (water.isError || !water.data) return <Alert>{errorMessage(water.error)}</Alert>;
  const w = water.data;

  return (
    <>
      <RangesCard water={w} />
      {access.maintain && tank.status === 'active' && <RecordTestForm tank={tank} water={w} />}
      <TestHistory tank={tank} />
      {access.manageTanks && <OverridesEditor tank={tank} water={w} />}
    </>
  );
}

function RangesCard({ water: w }: { water: TankWater }) {
  const conflicts = w.parameters.filter((p) => p.conflict);
  return (
    <Card
      title="Water"
      description="Safe ranges come from the published knowledge of the species in the tank, narrowed by the tank's water profile, unless the tank has its own range. Nothing is assumed where knowledge is missing."
    >
      <div className="space-y-4">
        <div className="grid gap-4 text-sm sm:grid-cols-3">
          <div>
            <p className="text-xs uppercase tracking-wide text-ink-muted">Water profile</p>
            <p className="mt-0.5">
              {w.profile ? (
                <>
                  {w.profile.name} <span className="text-xs text-ink-muted">v{w.profile.version}</span>
                  {w.profile.archived && (
                    <span className="ml-1">
                      <Badge tone="warn">archived</Badge>
                    </span>
                  )}
                </>
              ) : (
                'None'
              )}
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-ink-muted">Species stocked</p>
            {w.species.length === 0 ? (
              <p className="mt-0.5 text-ink-muted">None with published knowledge</p>
            ) : (
              <ul className="mt-0.5">
                {w.species.map((s) => (
                  <li key={s.id}>
                    <Link href={`/species/${s.id}`} className="italic text-brand-700 hover:underline">
                      {s.scientificName}
                    </Link>{' '}
                    <span className="text-xs text-ink-muted">v{s.version}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-ink-muted">
              Listings without species knowledge
            </p>
            {w.listingsWithoutKnowledge.length === 0 ? (
              <p className="mt-0.5 text-ink-muted">None</p>
            ) : (
              <ul className="mt-0.5">
                {w.listingsWithoutKnowledge.map((l) => (
                  <li key={l.id}>
                    <Link href={`/livestock/listings/${l.id}`} className="text-brand-700 hover:underline">
                      {l.name}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        {w.listingsWithoutKnowledge.length > 0 && (
          <Alert kind="info">
            Some animals in this tank have no published species record, so their needs are not part of the
            ranges below.
          </Alert>
        )}
        {conflicts.length > 0 && (
          <Alert>
            Incompatible mix: the known ranges for {conflicts.map((p) => p.name.toLowerCase()).join(', ')} do
            not overlap, so there is no safe range that suits every species and the profile.
          </Alert>
        )}
        <Table head={['Parameter', 'Safe range', 'Basis', 'Sources', 'Latest value']}>
          {w.parameters.map((p) => (
            <tr key={p.parameter}>
              <Td className="font-medium">
                {p.name}
                <div className="text-xs font-normal text-ink-muted">{p.unit}</div>
              </Td>
              <Td className="whitespace-nowrap">
                {p.range ? (
                  formatRange(p.parameter, p.range)
                ) : (
                  <span className="text-ink-muted">No reference range</span>
                )}
                {p.conflict && (
                  <div className="mt-1">
                    <Badge tone="danger">Incompatible mix</Badge>
                  </div>
                )}
              </Td>
              <Td className="text-xs">{BASIS_LABELS[p.basis]}</Td>
              <Td className="text-xs">
                {p.sources.length === 0 ? (
                  <span className="text-ink-muted">—</span>
                ) : (
                  <ul className="space-y-0.5">
                    {p.sources.map((s, i) => (
                      <li key={`${s.kind}-${i}`}>
                        <span className={s.kind === 'species' ? 'italic' : undefined}>{s.label}</span>:{' '}
                        {formatRange(p.parameter, s)}
                        {s.note && <span className="text-ink-muted"> · {s.note}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </Td>
              <Td className="whitespace-nowrap">
                {p.latest ? (
                  <>
                    <span className="font-medium">{formatParam(p.parameter, p.latest.value)}</span>{' '}
                    <Badge tone={EVALUATION_TONES[p.latest.evaluation]}>
                      {EVALUATION_LABELS[p.latest.evaluation]}
                    </Badge>
                    <div className="text-xs text-ink-muted">{formatDateTime(p.latest.measuredAt)}</div>
                  </>
                ) : (
                  <span className="text-ink-muted">Not tested</span>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      </div>
    </Card>
  );
}

function RecordTestForm({ tank, water }: { tank: Tank; water: TankWater }) {
  const refresh = useRefreshWater();
  const [method, setMethod] = useState<TestMethod>('liquid_kit');
  const [values, setValues] = useState<ValueDraft>({});
  const [measuredAt, setMeasuredAt] = useState('');
  const [notes, setNotes] = useState('');
  const [applyToSystem, setApplyToSystem] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const record = useMutation({
    mutationFn: () => {
      const list = parseValues(values);
      if (list.length === 0) throw new Error('Enter at least one value.');
      return api<{ items: WaterTest[] }>(`/tanks/${tank.id}/water-tests`, {
        method: 'POST',
        body: {
          method,
          values: list,
          measuredAt: localToIso(measuredAt),
          notes: notes.trim() || null,
          applyToSystem: !!tank.systemGroup && applyToSystem,
        },
      });
    },
    onSuccess: (r) => {
      const out = r.items.reduce((n, t) => n + t.outOfRange, 0);
      setNotice(
        `Recorded on ${r.items.map((t) => t.tankCode).join(', ')}. ${
          out === 0
            ? 'No value is outside its range.'
            : `${out} value${out === 1 ? ' is' : 's are'} outside the range.`
        }`,
      );
      setValues({});
      setNotes('');
      setMeasuredAt('');
      refresh();
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  return (
    <Card
      title="Record water test"
      description="Values are judged against the tank's safe ranges as they are now."
    >
      <FormShell
        onSubmit={() => {
          setError(null);
          setNotice(null);
          record.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <WaterValuesInput
          method={method}
          onMethod={setMethod}
          values={values}
          onValues={setValues}
          parameters={water.parameters}
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Measured at" hint="Leave empty for now.">
            <Input type="datetime-local" value={measuredAt} onChange={(e) => setMeasuredAt(e.target.value)} />
          </Field>
          <div className="sm:col-span-1 lg:col-span-2">
            <Field label="Notes (optional)">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={2} />
            </Field>
          </div>
        </div>
        {tank.systemGroup && (
          <Checkbox
            label={`Also record on the other tanks of system group ${tank.systemGroup}`}
            description="They share one filtration system, so the same values apply."
            checked={applyToSystem}
            onChange={(e) => setApplyToSystem(e.target.checked)}
          />
        )}
        <Button type="submit" busy={record.isPending}>
          Record test
        </Button>
      </FormShell>
    </Card>
  );
}

function TestHistory({ tank }: { tank: Tank }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCareAccess();
  const refresh = useRefreshWater();
  const [includeVoided, setIncludeVoided] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tests = useInfiniteQuery({
    queryKey: ['water-tests', tenantId, tank.id, includeVoided],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: WaterTest[]; nextCursor: string | null }>(`/tanks/${tank.id}/water-tests`, {
        query: { includeVoided: includeVoided ? 'true' : undefined, cursor: pageParam, limit: 25 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const voidTest = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api<WaterTest>(`/water-tests/${id}/void`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const items = tests.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Card
      title="Test history"
      description="Newest first. Values are coloured by how they compared when recorded."
    >
      <div className="space-y-4">
        <Checkbox
          label="Include voided tests"
          checked={includeVoided}
          onChange={(e) => setIncludeVoided(e.target.checked)}
        />
        {error && <Alert>{error}</Alert>}
        {tests.isError ? (
          <Alert>{errorMessage(tests.error)}</Alert>
        ) : tests.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No water tests yet" />
        ) : (
          <>
            <Table head={['Measured', 'Method', 'Values', 'By', ...(access.maintain ? [''] : [])]}>
              {items.map((t) => (
                <tr key={t.id}>
                  <Td className="whitespace-nowrap text-xs">
                    {formatDateTime(t.measuredAt)}
                    {t.source === 'maintenance' && <div className="text-ink-muted">with maintenance</div>}
                  </Td>
                  <Td className="text-xs">{TEST_METHODS[t.method]}</Td>
                  <Td>
                    <TestValues test={t} />
                    {t.notes && <div className="mt-1 text-xs text-ink-muted">{t.notes}</div>}
                    {t.voidedAt && (
                      <div className="mt-1 text-xs text-danger">
                        Voided {formatDateTime(t.voidedAt)}: {t.voidReason}
                      </div>
                    )}
                  </Td>
                  <Td className="text-xs">{t.recordedByName ?? '—'}</Td>
                  {access.maintain && (
                    <Td>
                      {!t.voidedAt && (
                        <ReasonAction
                          label="Void"
                          confirmLabel="Void test"
                          busy={voidTest.isPending && voidTest.variables?.id === t.id}
                          onConfirm={(reason) => voidTest.mutate({ id: t.id, reason })}
                        />
                      )}
                    </Td>
                  )}
                </tr>
              ))}
            </Table>
            {tests.hasNextPage && (
              <Button
                variant="secondary"
                onClick={() => tests.fetchNextPage()}
                busy={tests.isFetchingNextPage}
              >
                Load more
              </Button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

interface OverrideRow {
  parameter: WaterParameter;
  min: string;
  max: string;
  note: string;
}

function currentOverrides(w: TankWater): OverrideRow[] {
  return w.parameters.flatMap((p) =>
    p.sources
      .filter((s) => s.kind === 'override')
      .map((s) => ({ parameter: p.parameter, min: String(s.min), max: String(s.max), note: s.note ?? '' })),
  );
}

function OverridesEditor({ tank, water }: { tank: Tank; water: TankWater }) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const refresh = useRefreshWater();
  const [rows, setRows] = useState<OverrideRow[]>(() => currentOverrides(water));
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const overrides = rows.map((r) => {
        const name = WATER_PARAMETERS[r.parameter].name;
        const min = parseParam(r.parameter, r.min, `${name} minimum`);
        const max = parseParam(r.parameter, r.max, `${name} maximum`);
        if (min === null || max === null) throw new Error(`${name}: enter both the minimum and the maximum.`);
        if (min > max) throw new Error(`${name}: the minimum is above the maximum.`);
        return { parameter: r.parameter, min, max, note: r.note.trim() || null };
      });
      return api<TankWater>(`/tanks/${tank.id}/water-ranges`, { method: 'PUT', body: { overrides } });
    },
    onSuccess: (w) => {
      qc.setQueryData(['tank-water', tenantId, tank.id], w);
      setRows(currentOverrides(w));
      setEditing(false);
      setError(null);
      setNotice('The tank’s own ranges are saved.');
      refresh();
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  const used = new Set(rows.map((r) => r.parameter));
  const free = WATER_PARAMETER_KEYS.filter((p) => !used.has(p));
  const saved = currentOverrides(water);

  return (
    <Card
      title="Tank's own ranges"
      description="Overrides replace the knowledge-based range for a parameter on this tank only. Use them where you have your own reason, such as a breeding setup."
      actions={
        !editing && (
          <Button
            variant="secondary"
            onClick={() => {
              setRows(saved);
              setNotice(null);
              setEditing(true);
            }}
          >
            Edit
          </Button>
        )
      }
    >
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {!editing ? (
          saved.length === 0 ? (
            <p className="text-sm text-ink-muted">No overrides: the knowledge-based ranges apply.</p>
          ) : (
            <Table head={['Parameter', 'Range', 'Note']}>
              {saved.map((r) => (
                <tr key={r.parameter}>
                  <Td className="font-medium">{WATER_PARAMETERS[r.parameter].name}</Td>
                  <Td className="whitespace-nowrap">
                    {formatRange(r.parameter, { min: Number(r.min), max: Number(r.max) })}
                  </Td>
                  <Td className="text-xs">{r.note || '—'}</Td>
                </tr>
              ))}
            </Table>
          )
        ) : (
          <FormShell
            onSubmit={() => {
              setError(null);
              save.mutate();
            }}
          >
            {rows.length === 0 ? (
              <p className="text-sm text-ink-muted">No overrides. Saving with none removes them all.</p>
            ) : (
              <div className="space-y-3">
                {rows.map((r, i) => {
                  const setRow = (patch: Partial<OverrideRow>) =>
                    setRows(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                  return (
                    <div key={r.parameter} className="flex flex-wrap items-end gap-2">
                      <Field label="Parameter" hint={scaleHint(r.parameter)}>
                        <Select
                          value={r.parameter}
                          onChange={(e) => setRow({ parameter: e.target.value as WaterParameter })}
                          className="w-56"
                        >
                          {[r.parameter, ...free].map((p) => (
                            <option key={p} value={p}>
                              {WATER_PARAMETERS[p].name} ({WATER_PARAMETERS[p].unit})
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="Minimum">
                        <Input
                          value={r.min}
                          onChange={(e) => setRow({ min: e.target.value })}
                          inputMode="decimal"
                          className="w-28"
                          required
                        />
                      </Field>
                      <Field label="Maximum">
                        <Input
                          value={r.max}
                          onChange={(e) => setRow({ max: e.target.value })}
                          inputMode="decimal"
                          className="w-28"
                          required
                        />
                      </Field>
                      <Field label="Note">
                        <Input
                          value={r.note}
                          onChange={(e) => setRow({ note: e.target.value })}
                          maxLength={300}
                          className="w-64"
                        />
                      </Field>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={`Remove ${WATER_PARAMETERS[r.parameter].name}`}
                        onClick={() => setRows(rows.filter((_, j) => j !== i))}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
            {free.length > 0 && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => setRows([...rows, { parameter: free[0]!, min: '', max: '', note: '' }])}
              >
                <Plus className="size-4" aria-hidden /> Add a range
              </Button>
            )}
            <div className="flex gap-2">
              <Button type="submit" busy={save.isPending}>
                Save ranges
              </Button>
              <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </FormShell>
        )}
      </div>
    </Card>
  );
}
