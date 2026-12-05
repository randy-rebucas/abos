'use client';

import {
  WATER_PARAMETER_KEYS,
  WATER_PARAMETERS,
  type KnowledgeSource,
  type WaterParameter,
  type WaterProfileRecord,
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
import { parseParam, scaleHint } from '@/lib/care';
import { formatDateTime } from '@/lib/format';
import { WATER_TYPES } from '@/lib/livestock';
import { SPECIES_STATUS_TONE, usePlatformPermissions } from '@/lib/platform';

type WaterType = keyof typeof WATER_TYPES;

interface Citation {
  parameter: WaterParameter;
  sourceId: string;
  note: string;
}

interface Draft {
  name: string;
  waterType: WaterType;
  description: string;
  /** Empty strings mean the profile says nothing about the parameter. */
  ranges: Record<WaterParameter, { min: string; max: string }>;
  citations: Citation[];
}

function toDraft(r: WaterProfileRecord): Draft {
  const ranges = Object.fromEntries(
    WATER_PARAMETER_KEYS.map((p) => {
      const x = r.ranges.find((y) => y.parameter === p);
      return [p, { min: x ? String(x.min) : '', max: x ? String(x.max) : '' }];
    }),
  ) as Draft['ranges'];
  return {
    name: r.name,
    waterType: r.waterType,
    description: r.description ?? '',
    ranges,
    citations: r.citations.map((c) => ({ parameter: c.parameter, sourceId: c.sourceId, note: c.note ?? '' })),
  };
}

/** The ranges of a draft; throws a readable message when invalid. */
function toRanges(d: Draft) {
  const out: { parameter: WaterParameter; min: number; max: number }[] = [];
  for (const p of WATER_PARAMETER_KEYS) {
    const name = WATER_PARAMETERS[p].name;
    const min = parseParam(p, d.ranges[p].min, `${name} minimum`);
    const max = parseParam(p, d.ranges[p].max, `${name} maximum`);
    if ((min === null) !== (max === null))
      throw new Error(`${name}: enter both the minimum and the maximum, or neither.`);
    if (min === null || max === null) continue;
    if (min > max) throw new Error(`${name}: the minimum is above the maximum.`);
    out.push({ parameter: p, min, max });
  }
  return out;
}

/** Ranges with a value but no citation in the draft; null when the draft does not parse yet. */
function draftUncited(d: Draft): WaterParameter[] | null {
  try {
    const cited = new Set(d.citations.map((c) => c.parameter));
    return toRanges(d)
      .map((r) => r.parameter)
      .filter((p) => !cited.has(p));
  } catch {
    return null;
  }
}

export default function PlatformWaterProfileEditor() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const perms = usePlatformPermissions();
  const canPublish = perms.has('platform.knowledge.publish');
  const rec = useQuery({
    queryKey: ['platform-water-profile', id],
    queryFn: () => api<WaterProfileRecord>(`/platform/water-profiles/${id}`, { tenant: false }),
  });
  const sources = useQuery({
    queryKey: ['platform-sources'],
    queryFn: () => api<{ items: KnowledgeSource[] }>('/platform/knowledge-sources', { tenant: false }),
  });
  const [d, setD] = useState<Draft | null>(null);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState<{ message: string; parameters?: WaterParameter[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [publishNote, setPublishNote] = useState('');

  const load = (r: WaterProfileRecord) => {
    const draft = toDraft(r);
    setD(draft);
    setSaved(JSON.stringify(draft));
  };
  useEffect(() => {
    if (rec.data && d === null) load(rec.data);
  }, [rec.data]);

  const after = (r: WaterProfileRecord, message: string) => {
    setError(null);
    setNotice(message);
    qc.setQueryData(['platform-water-profile', id], r);
    load(r);
    void qc.invalidateQueries({ queryKey: ['platform-water-profiles'] });
  };
  const fail = (e: unknown) => {
    setNotice(null);
    const parameters =
      e instanceof ApiError && e.code === 'facts_uncited'
        ? ((e.details as unknown as { parameters?: WaterParameter[] } | undefined)?.parameters ?? undefined)
        : undefined;
    setError({ message: failureMessage(e), parameters });
  };

  const save = useMutation({
    mutationFn: (draft: Draft) =>
      api<WaterProfileRecord>(`/platform/water-profiles/${id}`, {
        method: 'PATCH',
        tenant: false,
        body: {
          name: draft.name.trim(),
          waterType: draft.waterType,
          description: draft.description.trim() || null,
          ranges: toRanges(draft),
          citations: draft.citations.map((c) => ({
            parameter: c.parameter,
            sourceId: c.sourceId,
            note: c.note.trim() || null,
          })),
        },
      }),
    onSuccess: (r) => after(r, 'Saved. Businesses see the change once it is published.'),
    onError: fail,
  });
  const publish = useMutation({
    mutationFn: () =>
      api<WaterProfileRecord>(`/platform/water-profiles/${id}/publish`, {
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
      api<WaterProfileRecord>(`/platform/water-profiles/${id}/archive`, { method: 'POST', tenant: false }),
    onSuccess: (r) => after(r, 'Archived: no longer offered for new tanks.'),
    onError: fail,
  });

  if (rec.isLoading || !d) return rec.isError ? <Alert>{errorMessage(rec.error)}</Alert> : <Loading />;
  if (rec.isError || !rec.data) return <Alert>{errorMessage(rec.error)}</Alert>;
  const r = rec.data;
  const dirty = JSON.stringify(d) !== saved;
  const missing = dirty ? draftUncited(d) : r.uncitedParameters;
  const set = (patch: Partial<Draft>) => setD({ ...d, ...patch });
  const setRange = (p: WaterParameter, side: 'min' | 'max', v: string) =>
    set({ ranges: { ...d.ranges, [p]: { ...d.ranges[p], [side]: v } } });

  return (
    <>
      <BackLink href="/platform/water-profiles">Water profiles</BackLink>
      <PageHeader
        title={r.name}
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
            {error.parameters && error.parameters.length > 0 && (
              <ul className="mt-1 list-disc pl-5">
                {error.parameters.map((p) => (
                  <li key={p}>{WATER_PARAMETERS[p].name}</li>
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
          <Card title="Profile">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name">
                <Input
                  value={d.name}
                  onChange={(e) => set({ name: e.target.value })}
                  maxLength={80}
                  required
                />
              </Field>
              <Field label="Water type">
                <Select value={d.waterType} onChange={(e) => set({ waterType: e.target.value as WaterType })}>
                  {Object.entries(WATER_TYPES).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="sm:col-span-2">
                <Field label="Description">
                  <Textarea
                    value={d.description}
                    onChange={(e) => set({ description: e.target.value })}
                    maxLength={1000}
                    rows={3}
                  />
                </Field>
              </div>
            </div>
          </Card>

          <Card
            title="Safe ranges"
            description="Leave a parameter empty when the sources say nothing about it: never guess. A range needs both a minimum and a maximum."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              {WATER_PARAMETER_KEYS.map((p) => (
                <Field
                  key={p}
                  label={`${WATER_PARAMETERS[p].name} (${WATER_PARAMETERS[p].unit})`}
                  hint={scaleHint(p)}
                >
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label={`${WATER_PARAMETERS[p].name} minimum`}
                      placeholder="Min"
                      value={d.ranges[p].min}
                      onChange={(e) => setRange(p, 'min', e.target.value)}
                      inputMode="decimal"
                    />
                    <span className="text-ink-muted">to</span>
                    <Input
                      aria-label={`${WATER_PARAMETERS[p].name} maximum`}
                      placeholder="Max"
                      value={d.ranges[p].max}
                      onChange={(e) => setRange(p, 'max', e.target.value)}
                      inputMode="decimal"
                    />
                  </div>
                </Field>
              ))}
            </div>
          </Card>

          <Citations
            draft={d}
            sources={sources.data?.items ?? []}
            sourcesError={sources.isError ? errorMessage(sources.error) : null}
            onChange={(citations) => set({ citations })}
          />

          <Card
            title="Ranges without a source"
            description={dirty ? 'Worked out from your unsaved changes.' : 'As saved.'}
          >
            {missing === null ? (
              <p className="text-sm text-ink-muted">Fix the ranges above to see which still need a source.</p>
            ) : missing.length === 0 ? (
              <p className="text-sm text-success">Every range has a source.</p>
            ) : (
              <>
                <p className="mb-2 text-sm text-ink-muted">
                  Publishing is refused until each of these has a source:
                </p>
                <ul className="list-disc pl-5 text-sm">
                  {missing.map((p) => (
                    <li key={p}>{WATER_PARAMETERS[p].name}</li>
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
                  Tanks that already use an archived profile keep it; publishing again offers it for new
                  tanks.
                </p>
              )}
            </div>
          </Card>
        )}
      </div>
    </>
  );
}

/** Sources per parameter: pick a source and an optional note (page, section or table). */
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
  const [parameter, setParameter] = useState<WaterParameter>('temperature');
  const [sourceId, setSourceId] = useState('');
  const [note, setNote] = useState('');
  const title = (sid: string) => sources.find((s) => s.id === sid)?.title ?? 'Unknown source';
  const add = () => {
    if (!sourceId) return;
    if (draft.citations.some((c) => c.parameter === parameter && c.sourceId === sourceId)) return;
    onChange([...draft.citations, { parameter, sourceId, note }]);
    setNote('');
  };
  return (
    <Card title="Sources" description="Each range needs at least one source before publishing.">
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
            <Field label="Parameter">
              <Select
                value={parameter}
                onChange={(e) => setParameter(e.target.value as WaterParameter)}
                className="w-60"
              >
                {WATER_PARAMETER_KEYS.map((p) => (
                  <option key={p} value={p}>
                    {WATER_PARAMETERS[p].name}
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
          <Table head={['Parameter', 'Source', 'Note', 'Remove']}>
            {WATER_PARAMETER_KEYS.flatMap((p) =>
              draft.citations.map((c, i) => ({ c, i })).filter(({ c }) => c.parameter === p),
            ).map(({ c, i }) => (
              <tr key={`${c.parameter}-${c.sourceId}`}>
                <Td className="font-medium">{WATER_PARAMETERS[c.parameter].name}</Td>
                <Td>{title(c.sourceId)}</Td>
                <Td>
                  <Input
                    aria-label="Citation note"
                    value={c.note}
                    onChange={(e) =>
                      onChange(draft.citations.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))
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
