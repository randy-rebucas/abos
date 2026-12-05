'use client';

import {
  COMPATIBILITY_CHECKS,
  COMPATIBILITY_VERDICTS,
  type CompatibilityExplanation,
  type CompatibilityResult,
  type CompatibilityVerdict,
  SPECIES_FACTS,
  type Species,
  type SpeciesSummary,
} from '@abos/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import {
  Alert,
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
} from '@/components/ui';
import { aiErrorMessage } from '@/lib/ai';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useListings, useTanks } from '@/lib/livestock';

const TONE: Record<CompatibilityVerdict, 'success' | 'brand' | 'warn' | 'danger'> = {
  compatible: 'success',
  conditionally_compatible: 'brand',
  insufficient_information: 'warn',
  not_recommended: 'danger',
};
const STATUS: Record<string, { label: string; tone: 'success' | 'brand' | 'warn' | 'danger' | 'neutral' }> = {
  ok: { label: 'OK', tone: 'success' },
  caution: { label: 'Condition', tone: 'brand' },
  conflict: { label: 'Conflict', tone: 'danger' },
  unknown: { label: 'Unknown', tone: 'warn' },
  not_assessed: { label: 'Not assessed', tone: 'neutral' },
};

interface Pick {
  key: string;
  label: string;
  speciesId?: string;
  listingId?: string;
  quantity: string;
}

/**
 * The compatibility checker (spec §4.3): rules over published species knowledge, never a model. A
 * fact nobody has published stays unknown, and the answer says so; every fact used is cited.
 */
export default function CompatibilityPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Compatibility />
    </Suspense>
  );
}

function Compatibility() {
  const params = useSearchParams();
  const presetSpecies = params.get('species');
  const tenantId = useAuth().tenant?.tenant.id;
  const [picks, setPicks] = useState<Pick[]>([]);
  const [tankId, setTankId] = useState('');
  const [q, setQ] = useState('');
  const listings = useListings();
  const tanks = useTanks();
  const species = useQuery({
    queryKey: ['species-search', tenantId, q],
    queryFn: () => api<{ items: SpeciesSummary[] }>('/species', { query: { q, limit: 8 } }),
    enabled: q.trim().length >= 2,
  });
  const [error, setError] = useState<string | null>(null);
  const body = () => ({
    tankId: tankId || null,
    items: picks.map((p) => {
      const n = Number.parseInt(p.quantity, 10);
      return {
        speciesId: p.speciesId,
        listingId: p.listingId,
        quantity: Number.isInteger(n) && n > 0 ? n : null,
      };
    }),
  });
  const check = useMutation({
    mutationFn: () => api<CompatibilityResult>('/livestock/compatibility', { method: 'POST', body: body() }),
    onSuccess: () => {
      setError(null);
      explain.reset();
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const [explainError, setExplainError] = useState<string | null>(null);
  const explain = useMutation({
    mutationFn: () =>
      api<CompatibilityExplanation>('/livestock/compatibility/explain', { method: 'POST', body: body() }),
    onSuccess: () => setExplainError(null),
    onError: (e) => setExplainError(aiErrorMessage(e)),
  });
  const resetResults = () => {
    check.reset();
    explain.reset();
    setExplainError(null);
  };
  // A species chosen elsewhere (an identification result) starts the list.
  const preset = useQuery({
    queryKey: ['species-detail', tenantId, presetSpecies],
    queryFn: () => api<Species>(`/species/${presetSpecies}`),
    enabled: !!presetSpecies,
  });
  useEffect(() => {
    const s = preset.data;
    if (!s) return;
    setPicks((list) =>
      list.some((x) => x.key === `s:${s.id}`)
        ? list
        : [
            { key: `s:${s.id}`, label: s.commonNames[0] ?? s.scientificName, speciesId: s.id, quantity: '' },
            ...list,
          ],
    );
  }, [preset.data]);

  const add = (p: Omit<Pick, 'quantity'>) => {
    if (!picks.some((x) => x.key === p.key)) setPicks([...picks, { ...p, quantity: '' }]);
    resetResults();
  };
  const r = explain.data?.result ?? check.data;
  const x = explain.data?.explanation;
  const name = (key: string) => r?.subjects.find((s) => s.key === key)?.name ?? key;
  // Two kinds, or a tank (its own livestock counts).
  const canCheck = picks.length >= 2 || tankId !== '';

  return (
    <>
      <PageHeader
        title="Compatibility"
        description="Check whether livestock can share a tank, from published species knowledge. Missing facts are reported as unknown, never guessed."
      />
      <div className="space-y-6">
        <Card title="What to check">
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Add one of your listings">
              <Select
                value=""
                onChange={(e) => {
                  const l = listings.data?.items.find((x) => x.id === e.target.value);
                  if (l) add({ key: `l:${l.id}`, label: l.name, listingId: l.id });
                }}
              >
                <option value="">Choose a listing…</option>
                {listings.data?.items.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                    {l.speciesId ? '' : ' (no species knowledge)'}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Or find a species">
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Common or scientific name"
                maxLength={80}
              />
              {q.trim().length >= 2 && (species.data?.items.length ?? 0) > 0 && (
                <ul className="mt-1 divide-y divide-line rounded-md border border-line">
                  {species.data!.items.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        className="w-full px-3 py-1.5 text-left text-sm hover:bg-canvas"
                        onClick={() => {
                          add({
                            key: `s:${s.id}`,
                            label: s.commonNames[0] ?? s.scientificName,
                            speciesId: s.id,
                          });
                          setQ('');
                        }}
                      >
                        {s.commonNames[0] ?? s.scientificName}{' '}
                        <span className="italic text-ink-muted">{s.scientificName}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Field>
            <Field label="Tank (optional)" hint="Adds its water type, volume and the livestock in it now.">
              <Select
                value={tankId}
                onChange={(e) => {
                  setTankId(e.target.value);
                  resetResults();
                }}
              >
                <option value="">No tank</option>
                {tanks.data?.items.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} · {t.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {picks.length > 0 && (
            <ul className="mt-4 space-y-2">
              {picks.map((p) => (
                <li key={p.key} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-48 text-sm font-medium">{p.label}</span>
                  <Input
                    aria-label={`Heads of ${p.label}`}
                    placeholder="Heads"
                    inputMode="numeric"
                    value={p.quantity}
                    onChange={(e) =>
                      setPicks(picks.map((x) => (x.key === p.key ? { ...x, quantity: e.target.value } : x)))
                    }
                    className="w-24"
                  />
                  <Button
                    variant="ghost"
                    aria-label={`Remove ${p.label}`}
                    onClick={() => {
                      setPicks(picks.filter((x) => x.key !== p.key));
                      resetResults();
                    }}
                  >
                    <X className="size-4" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4">
            <Button busy={check.isPending} disabled={!canCheck} onClick={() => check.mutate()}>
              Check
            </Button>
          </div>
        </Card>

        {error && <Alert>{error}</Alert>}

        {r && (
          <>
            <Card>
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-lg font-semibold">{COMPATIBILITY_VERDICTS[r.verdict]}</h2>
                <Badge tone={TONE[r.verdict]}>{r.subjects.length} kinds checked</Badge>
              </div>
              <p className="mt-2 text-sm text-ink-muted">
                {r.verdict === 'insufficient_information'
                  ? 'Some facts these checks need are not published yet, so the checker cannot say.'
                  : 'A rule-based check of published facts. It does not replace watching the animals.'}
                {r.tank &&
                  ` Tank ${r.tank.code} is ${r.tank.waterType}${
                    r.tank.volumeLiters ? `, ${r.tank.volumeLiters} L` : ', volume not recorded'
                  }.`}
              </p>
              {!x && (
                <div className="mt-4">
                  <Button variant="secondary" busy={explain.isPending} onClick={() => explain.mutate()}>
                    Explain in plain words
                  </Button>
                  <p className="mt-1 text-xs text-ink-muted">
                    AI words the verdict; it uses AI credits and does not change the verdict.
                  </p>
                </div>
              )}
              {explainError && (
                <div className="mt-4">
                  <Alert>{explainError}</Alert>
                </div>
              )}
            </Card>

            {x && (
              <Card title="In plain words">
                <p className="text-sm">{x.summary}</p>
                {x.points.length > 0 && (
                  <ul className="mt-4 space-y-3">
                    {x.points.map((pt, i) => (
                      <li key={i} className="text-sm">
                        <p>{pt.text}</p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {pt.checks.map((c) => (
                            <span
                              key={c.id}
                              title={c.message}
                              className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 py-0.5 text-xs text-ink-muted"
                            >
                              {COMPATIBILITY_CHECKS[c.check]}
                              {c.subjects.length > 0 && ` · ${c.subjects.join(' + ')}`}
                              <Badge tone={STATUS[c.status]!.tone}>{STATUS[c.status]!.label}</Badge>
                            </span>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {x.missingKnowledge.length > 0 && (
                  <div className="mt-4">
                    <h3 className="text-sm font-medium">Knowledge not published yet</h3>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
                      {x.missingKnowledge.map((m, i) => (
                        <li key={i}>{m}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="mt-4 text-xs text-ink-muted">
                  Worded by AI (model {x.model}). The verdict comes from the rules.
                </p>
              </Card>
            )}

            {r.pairs.length > 0 && (
              <Card title="Pairs">
                <div className="space-y-5">
                  {r.pairs.map((p) => (
                    <div key={`${p.a}|${p.b}`}>
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <span className="font-medium">
                          {name(p.a)} + {name(p.b)}
                        </span>
                        <Badge tone={TONE[p.verdict]}>{COMPATIBILITY_VERDICTS[p.verdict]}</Badge>
                      </div>
                      <ChecksTable checks={p.checks} />
                    </div>
                  ))}
                </div>
              </Card>
            )}

            {r.subjectChecks.length > 0 && (
              <Card title="Each kind on its own">
                <div className="space-y-5">
                  {r.subjectChecks.map((s) => (
                    <div key={s.subject}>
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <span className="font-medium">{name(s.subject)}</span>
                        <Badge tone={TONE[s.verdict]}>{COMPATIBILITY_VERDICTS[s.verdict]}</Badge>
                      </div>
                      <ChecksTable checks={s.checks} />
                    </div>
                  ))}
                </div>
              </Card>
            )}

            <Card title="Sources" description="The published sources behind the facts these checks used.">
              {r.citations.length === 0 ? (
                <EmptyState title="No cited facts were used" />
              ) : (
                <Table head={['Species', 'Fact', 'Source']}>
                  {r.citations.map((c, i) => (
                    <tr key={i}>
                      <Td>{name(c.subject)}</Td>
                      <Td>{SPECIES_FACTS[c.fact]}</Td>
                      <Td>
                        {c.sourceUrl ? (
                          <a
                            href={c.sourceUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="underline"
                          >
                            {c.sourceTitle}
                          </a>
                        ) : (
                          c.sourceTitle
                        )}
                        {c.note && <div className="text-xs text-ink-muted">{c.note}</div>}
                      </Td>
                    </tr>
                  ))}
                </Table>
              )}
              <p className="mt-4 text-xs text-ink-muted">
                Rules: a shared temperature band under {r.rules.narrowTemperatureC} °C, pH band under{' '}
                {r.rules.narrowPh} or hardness band under {r.rules.narrowHardness} dGH is a condition; a fish{' '}
                {r.rules.predationSizeRatio} times larger than another may eat it, depending on its diet.
              </p>
            </Card>
          </>
        )}
      </div>
    </>
  );
}

function ChecksTable({ checks }: { checks: CompatibilityResult['pairs'][number]['checks'] }) {
  return (
    <Table head={['Check', 'Result', 'Detail']}>
      {checks.map((c, i) => (
        <tr key={i}>
          <Td className="whitespace-nowrap">{COMPATIBILITY_CHECKS[c.check]}</Td>
          <Td>
            <Badge tone={STATUS[c.status]!.tone}>{STATUS[c.status]!.label}</Badge>
          </Td>
          <Td>{c.message}</Td>
        </tr>
      ))}
    </Table>
  );
}
