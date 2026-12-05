'use client';

import {
  SPECIES_FACTS,
  SPECIES_GROUPS,
  careLevel as careLevelEnum,
  citesAppendix as citesEnum,
  diet as dietEnum,
  factsWithValues,
  type KnowledgeSource,
  type SpeciesFact,
  type SpeciesFields,
  type SpeciesGroup,
  type SpeciesRecord,
  temperament as temperamentEnum,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FormShell } from '@/components/customer-form';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { ApiError, api, errorMessage, failureMessage } from '@/lib/api';
import { formatDateTime, humanize } from '@/lib/format';
import { WATER_TYPES } from '@/lib/livestock';
import { SPECIES_STATUS_TONE, usePlatformPermissions } from '@/lib/platform';

type RangeKey = 'temperature' | 'ph' | 'hardness' | 'salinity';
const RANGES: { key: RangeKey; label: string; unit: string; step: string }[] = [
  { key: 'temperature', label: 'Temperature', unit: '°C, 0–40, steps of 0.1', step: '0.1' },
  { key: 'ph', label: 'pH', unit: '0–14, steps of 0.1', step: '0.1' },
  { key: 'hardness', label: 'Hardness', unit: 'dGH, 0–50, steps of 0.1', step: '0.1' },
  {
    key: 'salinity',
    label: 'Salinity',
    unit: 'specific gravity, 1.000–1.040, steps of 0.001',
    step: '0.001',
  },
];

interface Citation {
  fact: SpeciesFact;
  sourceId: string;
  note: string;
}

interface Draft {
  scientificName: string;
  commonNames: string;
  group: SpeciesGroup;
  order: string;
  family: string;
  waterType: string;
  ranges: Record<RangeKey, { min: string; max: string }>;
  diet: string;
  dietNotes: string;
  temperament: string;
  adultSizeCm: string;
  minTankLiters: string;
  careLevel: string;
  minGroupSize: string;
  reefSafe: '' | 'yes' | 'no';
  compatibilityNotes: string;
  legalNotes: string;
  citesAppendix: string;
  citations: Citation[];
}

const str = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

function toDraft(r: SpeciesRecord): Draft {
  const rng = (v: { min: number; max: number } | null) => ({ min: str(v?.min), max: str(v?.max) });
  return {
    scientificName: r.scientificName,
    commonNames: r.commonNames.join(', '),
    group: r.group,
    order: r.order ?? '',
    family: r.family ?? '',
    waterType: r.waterType ?? '',
    ranges: {
      temperature: rng(r.temperature),
      ph: rng(r.ph),
      hardness: rng(r.hardness),
      salinity: rng(r.salinity),
    },
    diet: r.diet ?? '',
    dietNotes: r.dietNotes ?? '',
    temperament: r.temperament ?? '',
    adultSizeCm: str(r.adultSizeCm),
    minTankLiters: str(r.minTankLiters),
    careLevel: r.careLevel ?? '',
    minGroupSize: str(r.minGroupSize),
    reefSafe: r.reefSafe === null ? '' : r.reefSafe ? 'yes' : 'no',
    compatibilityNotes: r.compatibilityNotes ?? '',
    legalNotes: r.legalNotes ?? '',
    citesAppendix: r.citesAppendix ?? '',
    citations: r.citations.map((c) => ({ fact: c.fact, sourceId: c.sourceId, note: c.note ?? '' })),
  };
}

function number(text: string, label: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error(`${label}: enter a number, or leave it empty if unknown.`);
  return Number(t);
}

function whole(text: string, label: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  if (!/^\d+$/.test(t)) throw new Error(`${label}: enter a whole number, or leave it empty if unknown.`);
  return Number(t);
}

const opt = (s: string) => s.trim() || null;

/** The field values of a draft (null means unknown); throws a readable message when invalid. */
function toFields(d: Draft): SpeciesFields {
  const ranges = {} as Record<RangeKey, { min: number; max: number } | null>;
  for (const r of RANGES) {
    const v = d.ranges[r.key];
    const min = number(v.min, `${r.label} minimum`);
    const max = number(v.max, `${r.label} maximum`);
    if ((min === null) !== (max === null))
      throw new Error(`${r.label}: enter both the minimum and the maximum, or neither.`);
    if (min !== null && max !== null && min > max)
      throw new Error(`${r.label}: the minimum is above the maximum.`);
    ranges[r.key] = min === null || max === null ? null : { min, max };
  }
  return {
    scientificName: d.scientificName.trim(),
    commonNames: d.commonNames
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean),
    group: d.group,
    order: opt(d.order),
    family: opt(d.family),
    waterType: (d.waterType || null) as SpeciesFields['waterType'],
    ...ranges,
    diet: (d.diet || null) as SpeciesFields['diet'],
    dietNotes: opt(d.dietNotes),
    temperament: (d.temperament || null) as SpeciesFields['temperament'],
    adultSizeCm: number(d.adultSizeCm, 'Adult size'),
    minTankLiters: whole(d.minTankLiters, 'Minimum tank size'),
    careLevel: (d.careLevel || null) as SpeciesFields['careLevel'],
    minGroupSize: whole(d.minGroupSize, 'Minimum group size'),
    reefSafe: d.reefSafe === '' ? null : d.reefSafe === 'yes',
    compatibilityNotes: opt(d.compatibilityNotes),
    legalNotes: opt(d.legalNotes),
    citesAppendix: (d.citesAppendix || null) as SpeciesFields['citesAppendix'],
  };
}

/** Facts with a value but no citation in the draft; null when the draft does not parse yet. */
function draftUncited(d: Draft): SpeciesFact[] | null {
  try {
    const cited = new Set(d.citations.map((c) => c.fact));
    return factsWithValues(toFields(d)).filter((f) => !cited.has(f));
  } catch {
    return null;
  }
}

export default function PlatformSpeciesEditor() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const perms = usePlatformPermissions();
  const canPublish = perms.has('platform.knowledge.publish');
  const rec = useQuery({
    queryKey: ['platform-species-record', id],
    queryFn: () => api<SpeciesRecord>(`/platform/species/${id}`, { tenant: false }),
  });
  const sources = useQuery({
    queryKey: ['platform-sources'],
    queryFn: () => api<{ items: KnowledgeSource[] }>('/platform/knowledge-sources', { tenant: false }),
  });
  const versions = useQuery({
    queryKey: ['platform-species-versions', id],
    queryFn: () =>
      api<{
        items: {
          version: number;
          note: string | null;
          publishedAt: string;
          publishedByName: string | null;
        }[];
      }>(`/platform/species/${id}/versions`, { tenant: false }),
  });
  const [d, setD] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<string>('');
  const [error, setError] = useState<{ message: string; facts?: SpeciesFact[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [publishNote, setPublishNote] = useState('');

  const load = (r: SpeciesRecord) => {
    const draft = toDraft(r);
    setD(draft);
    setSaved(JSON.stringify(draft));
  };
  useEffect(() => {
    if (rec.data && d === null) load(rec.data);
  }, [rec.data]);

  const after = (r: SpeciesRecord, message: string) => {
    setError(null);
    setNotice(message);
    qc.setQueryData(['platform-species-record', id], r);
    load(r);
    void qc.invalidateQueries({ queryKey: ['platform-species'] });
    void qc.invalidateQueries({ queryKey: ['platform-species-versions', id] });
    void qc.invalidateQueries({ queryKey: ['platform-sources'] });
  };
  const fail = (e: unknown) => {
    setNotice(null);
    const facts =
      e instanceof ApiError && e.code === 'facts_uncited'
        ? ((e.details as unknown as { facts?: SpeciesFact[] } | undefined)?.facts ?? undefined)
        : undefined;
    setError({ message: failureMessage(e), facts });
  };

  const save = useMutation({
    mutationFn: (draft: Draft) =>
      api<SpeciesRecord>(`/platform/species/${id}`, {
        method: 'PATCH',
        tenant: false,
        body: {
          ...toFields(draft),
          citations: draft.citations.map((c) => ({ fact: c.fact, sourceId: c.sourceId, note: opt(c.note) })),
        },
      }),
    onSuccess: (r) => after(r, 'Saved. Businesses see the change once it is published.'),
    onError: fail,
  });
  const publish = useMutation({
    mutationFn: () =>
      api<SpeciesRecord>(`/platform/species/${id}/publish`, {
        method: 'POST',
        tenant: false,
        body: { note: publishNote.trim() || null },
      }),
    onSuccess: (r) => {
      setPublishNote('');
      after(r, `Published as version ${r.publishedVersion}.`);
    },
    onError: fail,
  });
  const archive = useMutation({
    mutationFn: () =>
      api<SpeciesRecord>(`/platform/species/${id}/archive`, { method: 'POST', tenant: false }),
    onSuccess: (r) => after(r, 'Archived: withdrawn from new listings.'),
    onError: fail,
  });

  if (rec.isLoading || !d) return rec.isError ? <Alert>{errorMessage(rec.error)}</Alert> : <Loading />;
  if (rec.isError || !rec.data) return <Alert>{errorMessage(rec.error)}</Alert>;
  const r = rec.data;
  const dirty = JSON.stringify(d) !== saved;
  // The server's list for the saved copy; while editing, the same rule applied to the draft.
  const missing = dirty ? draftUncited(d) : r.uncitedFacts;
  const set = (patch: Partial<Draft>) => setD({ ...d, ...patch });
  const setRange = (k: RangeKey, side: 'min' | 'max', v: string) =>
    set({ ranges: { ...d.ranges, [k]: { ...d.ranges[k], [side]: v } } });

  return (
    <>
      <BackLink href="/platform/species">Species knowledge</BackLink>
      <PageHeader
        title={r.scientificName}
        description={`Last edited ${formatDateTime(r.updatedAt)}${r.updatedByName ? ` by ${r.updatedByName}` : ''}`}
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={SPECIES_STATUS_TONE[r.status]}>{r.status}</Badge>
            {r.publishedVersion !== null && <Badge tone="neutral">version {r.publishedVersion}</Badge>}
            {r.unpublishedChanges && r.status !== 'draft' && <Badge tone="warn">unpublished changes</Badge>}
          </div>
        }
      />
      <div className="space-y-6">
        {error && (
          <Alert>
            {error.message}
            {error.facts && error.facts.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {error.facts.map((f) => (
                  <li key={f}>{SPECIES_FACTS[f]}</li>
                ))}
              </ul>
            )}
          </Alert>
        )}
        {notice && <Alert kind="success">{notice}</Alert>}

        <FormShell
          className="space-y-6"
          onSubmit={() => {
            setError(null);
            setNotice(null);
            save.mutate(d);
          }}
        >
          <Card title="Identity">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Scientific name" hint="Binomial, such as Paracheirodon innesi.">
                <Input
                  value={d.scientificName}
                  onChange={(e) => set({ scientificName: e.target.value })}
                  maxLength={160}
                  required
                />
              </Field>
              <Field label="Common names" hint="Separated by commas, up to 12.">
                <Input value={d.commonNames} onChange={(e) => set({ commonNames: e.target.value })} />
              </Field>
              <Field label="Group">
                <Select value={d.group} onChange={(e) => set({ group: e.target.value as SpeciesGroup })}>
                  {Object.entries(SPECIES_GROUPS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Order">
                <Input value={d.order} onChange={(e) => set({ order: e.target.value })} maxLength={80} />
              </Field>
              <Field label="Family">
                <Input value={d.family} onChange={(e) => set({ family: e.target.value })} maxLength={80} />
              </Field>
            </div>
          </Card>

          <Card title="Water" description="Empty means unknown. Ranges need both a minimum and a maximum.">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Water type">
                <Select value={d.waterType} onChange={(e) => set({ waterType: e.target.value })}>
                  <option value="">Unknown</option>
                  {Object.entries(WATER_TYPES).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>
              {RANGES.map((rg) => (
                <Field key={rg.key} label={rg.label} hint={rg.unit}>
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label={`${rg.label} minimum`}
                      placeholder="Min"
                      value={d.ranges[rg.key].min}
                      onChange={(e) => setRange(rg.key, 'min', e.target.value)}
                      inputMode="decimal"
                    />
                    <span className="text-ink-muted">to</span>
                    <Input
                      aria-label={`${rg.label} maximum`}
                      placeholder="Max"
                      value={d.ranges[rg.key].max}
                      onChange={(e) => setRange(rg.key, 'max', e.target.value)}
                      inputMode="decimal"
                    />
                  </div>
                </Field>
              ))}
            </div>
          </Card>

          <Card title="Care" description="Empty means unknown.">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Diet">
                <Select value={d.diet} onChange={(e) => set({ diet: e.target.value })}>
                  <option value="">Unknown</option>
                  {dietEnum.options.map((v) => (
                    <option key={v} value={v}>
                      {humanize(v)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Temperament">
                <Select value={d.temperament} onChange={(e) => set({ temperament: e.target.value })}>
                  <option value="">Unknown</option>
                  {temperamentEnum.options.map((v) => (
                    <option key={v} value={v}>
                      {humanize(v)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Care level">
                <Select value={d.careLevel} onChange={(e) => set({ careLevel: e.target.value })}>
                  <option value="">Unknown</option>
                  {careLevelEnum.options.map((v) => (
                    <option key={v} value={v}>
                      {humanize(v)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Adult size (cm)" hint="Steps of 0.1.">
                <Input
                  value={d.adultSizeCm}
                  onChange={(e) => set({ adultSizeCm: e.target.value })}
                  inputMode="decimal"
                />
              </Field>
              <Field label="Minimum tank (litres)">
                <Input
                  value={d.minTankLiters}
                  onChange={(e) => set({ minTankLiters: e.target.value })}
                  inputMode="numeric"
                />
              </Field>
              <Field label="Minimum group size">
                <Input
                  value={d.minGroupSize}
                  onChange={(e) => set({ minGroupSize: e.target.value })}
                  inputMode="numeric"
                />
              </Field>
              <Field label="Reef safe">
                <Select
                  value={d.reefSafe}
                  onChange={(e) => set({ reefSafe: e.target.value as Draft['reefSafe'] })}
                >
                  <option value="">Unknown</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </Select>
              </Field>
              <Field label="CITES appendix">
                <Select value={d.citesAppendix} onChange={(e) => set({ citesAppendix: e.target.value })}>
                  <option value="">None recorded</option>
                  {citesEnum.options.map((v) => (
                    <option key={v} value={v}>
                      Appendix {v}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="sm:col-span-2 lg:col-span-3">
                <Field label="Diet notes">
                  <Textarea
                    value={d.dietNotes}
                    onChange={(e) => set({ dietNotes: e.target.value })}
                    maxLength={500}
                    rows={2}
                  />
                </Field>
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <Field label="Compatibility notes">
                  <Textarea
                    value={d.compatibilityNotes}
                    onChange={(e) => set({ compatibilityNotes: e.target.value })}
                    maxLength={2000}
                    rows={3}
                  />
                </Field>
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <Field label="Legal and trade notes (BFAR, CITES)">
                  <Textarea
                    value={d.legalNotes}
                    onChange={(e) => set({ legalNotes: e.target.value })}
                    maxLength={2000}
                    rows={3}
                  />
                </Field>
              </div>
            </div>
          </Card>

          <Citations
            draft={d}
            sources={sources.data?.items ?? []}
            sourcesError={sources.isError ? errorMessage(sources.error) : null}
            onChange={(citations) => set({ citations })}
          />

          <Card
            title="Facts without a source"
            description={dirty ? 'Worked out from your unsaved changes.' : 'As saved.'}
          >
            {missing === null ? (
              <p className="text-sm text-ink-muted">
                Fix the values above to see which facts still need a source.
              </p>
            ) : missing.length === 0 ? (
              <p className="text-sm text-success">Every fact with a value has a source.</p>
            ) : (
              <>
                <p className="mb-2 text-sm text-ink-muted">
                  Publishing is refused until each of these has a source:
                </p>
                <ul className="list-disc pl-5 text-sm">
                  {missing.map((f) => (
                    <li key={f}>{SPECIES_FACTS[f]}</li>
                  ))}
                </ul>
              </>
            )}
          </Card>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" busy={save.isPending} disabled={!dirty}>
              Save
            </Button>
            {dirty && (
              <>
                <Button type="button" variant="ghost" onClick={() => load(r)}>
                  Discard changes
                </Button>
                <span className="text-sm text-warn">Unsaved changes</span>
              </>
            )}
          </div>
        </FormShell>

        {canPublish && (
          <Card
            title="Publish"
            description="Publishing makes the saved copy the next version every business reads. Save first."
          >
            <div className="space-y-3">
              <Field label="What changed (for the version history)">
                <Input value={publishNote} onChange={(e) => setPublishNote(e.target.value)} maxLength={300} />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button
                  busy={publish.isPending}
                  disabled={dirty || (r.status === 'published' && !r.unpublishedChanges)}
                  onClick={() => {
                    setError(null);
                    setNotice(null);
                    publish.mutate();
                  }}
                >
                  Publish
                </Button>
                {r.status === 'published' && (
                  <Button
                    variant="danger"
                    busy={archive.isPending}
                    onClick={() => {
                      setError(null);
                      setNotice(null);
                      archive.mutate();
                    }}
                  >
                    Archive
                  </Button>
                )}
              </div>
              {r.status === 'archived' && (
                <p className="text-sm text-ink-muted">
                  Archived species stay readable for existing listings; publishing again makes it available
                  for new listings.
                </p>
              )}
            </div>
          </Card>
        )}

        <Card title="Version history">
          {versions.isError ? (
            <Alert>{errorMessage(versions.error)}</Alert>
          ) : versions.isLoading ? (
            <Loading />
          ) : !versions.data?.items.length ? (
            <EmptyState title="Not published yet" />
          ) : (
            <Table head={['Version', 'Published', 'By', 'Note']}>
              {versions.data.items.map((v) => (
                <tr key={v.version}>
                  <Td>{v.version}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(v.publishedAt)}</Td>
                  <Td className="text-xs">{v.publishedByName ?? '—'}</Td>
                  <Td className="text-xs">{v.note ?? '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

/** Sources per fact: pick a source and an optional note (page, section or table). */
function Citations({
  draft,
  sources,
  sourcesError,
  onChange,
}: {
  draft: Draft;
  sources: KnowledgeSource[];
  sourcesError: string | null;
  onChange: (c: Citation[]) => void;
}) {
  const [fact, setFact] = useState<SpeciesFact>('taxonomy');
  const [sourceId, setSourceId] = useState('');
  const [note, setNote] = useState('');
  const title = (sid: string) => sources.find((s) => s.id === sid)?.title ?? 'Unknown source';
  const facts = Object.keys(SPECIES_FACTS) as SpeciesFact[];
  const add = () => {
    if (!sourceId) return;
    if (draft.citations.some((c) => c.fact === fact && c.sourceId === sourceId)) return;
    onChange([...draft.citations, { fact, sourceId, note }]);
    setNote('');
  };
  return (
    <Card title="Sources" description="Each fact with a value needs at least one source before publishing.">
      <div className="space-y-4">
        {sourcesError && <Alert>{sourcesError}</Alert>}
        {sources.length === 0 && !sourcesError ? (
          <p className="text-sm text-ink-muted">
            No knowledge sources yet.{' '}
            <Link href="/platform/sources" className="font-medium text-brand-700 underline">
              Add a source
            </Link>{' '}
            first.
          </p>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Fact">
              <Select value={fact} onChange={(e) => setFact(e.target.value as SpeciesFact)} className="w-60">
                {facts.map((f) => (
                  <option key={f} value={f}>
                    {SPECIES_FACTS[f]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Source">
              <Select value={sourceId} onChange={(e) => setSourceId(e.target.value)} className="w-64">
                <option value="">Choose…</option>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Note">
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Page, section or table"
                maxLength={200}
                className="w-56"
              />
            </Field>
            <Button type="button" variant="secondary" onClick={add} disabled={!sourceId}>
              Add source
            </Button>
          </div>
        )}
        {draft.citations.length === 0 ? (
          <EmptyState title="No sources cited yet" />
        ) : (
          <Table head={['Fact', 'Source', 'Note', 'Remove']}>
            {facts
              .flatMap((f) => draft.citations.map((c, i) => ({ c, i })).filter(({ c }) => c.fact === f))
              .map(({ c, i }) => (
                <tr key={`${c.fact}-${c.sourceId}`}>
                  <Td className="font-medium">{SPECIES_FACTS[c.fact]}</Td>
                  <Td>{title(c.sourceId)}</Td>
                  <Td>
                    <Input
                      aria-label="Citation note"
                      value={c.note}
                      onChange={(e) =>
                        onChange(
                          draft.citations.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)),
                        )
                      }
                      maxLength={200}
                      className="w-56"
                    />
                  </Td>
                  <Td>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label="Remove citation"
                      onClick={() => onChange(draft.citations.filter((_, j) => j !== i))}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  </Td>
                </tr>
              ))}
          </Table>
        )}
      </div>
    </Card>
  );
}
