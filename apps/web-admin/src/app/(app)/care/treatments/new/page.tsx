'use client';

import { SYMPTOMS, type Observation, type Treatment } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { BatchPicker } from '@/components/batch-picker';
import { FormShell } from '@/components/customer-form';
import { useBatch } from '@/components/observation-form';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useActiveFryBatches, useBreedingAccess } from '@/lib/breeding';
import { localToIso, SEVERITY_LABELS, useCareAccess } from '@/lib/care';
import { formatDateTime } from '@/lib/format';
import { useTanks } from '@/lib/livestock';
import { useIdempotencyKey } from '@/lib/queries';

interface Chosen {
  id: string;
  number: string;
  listingName: string;
  onHand: number;
  warehouseCode: string;
}

export default function NewTreatmentPage() {
  return (
    <Suspense fallback={<Loading />}>
      <NewTreatment />
    </Suspense>
  );
}

function NewTreatment() {
  const params = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const access = useCareAccess();
  const presetBatchId = params.get('batchId');
  const presetTankId = params.get('tankId');
  const [mode, setMode] = useState<'batches' | 'tank'>(presetTankId ? 'tank' : 'batches');
  const [batches, setBatches] = useState<Chosen[]>([]);
  const [tankId, setTankId] = useState(presetTankId ?? '');
  const [reason, setReason] = useState('');
  const [observationId, setObservationId] = useState(params.get('observationId') ?? '');
  const [startedAt, setStartedAt] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const tanks = useTanks(undefined, access.treat);
  const breeding = useBreedingAccess();
  const [fryIds, setFryIds] = useState<string[]>(params.get('fryBatchId') ? [params.get('fryBatchId')!] : []);
  const fryBatches = useActiveFryBatches(access.treat && breeding.read);
  const fryChosen = fryIds
    .map((id) => fryBatches.data?.items.find((f) => f.id === id))
    .filter((f) => f !== undefined);

  // A batch named in the address starts the list.
  const preset = useBatch(presetBatchId);
  useEffect(() => {
    const b = preset.data;
    if (b && b.status !== 'depleted')
      setBatches((list) =>
        list.some((x) => x.id === b.id)
          ? list
          : [
              ...list,
              {
                id: b.id,
                number: b.number,
                listingName: b.listingName,
                onHand: b.onHand,
                warehouseCode: b.warehouseCode,
              },
            ],
      );
  }, [preset.data]);

  // Observations that could have led to this treatment: of the one batch chosen, or of the tank.
  const obsFilter =
    mode === 'tank'
      ? tankId
        ? { tankId }
        : null
      : batches.length === 1
        ? { batchId: batches[0]!.id }
        : null;
  const observations = useQuery({
    queryKey: ['observations', tenantId, 'picker', obsFilter],
    queryFn: () =>
      api<{ items: Observation[]; nextCursor: string | null }>('/health/observations', {
        query: { ...obsFilter, limit: 20 },
      }),
    enabled: obsFilter !== null && access.health,
  });

  const start = useMutation({
    mutationFn: () => {
      if (!reason.trim()) throw new Error('Say what is being treated.');
      const body: Record<string, unknown> = {
        reason: reason.trim(),
        observationId: observationId || undefined,
        startedAt: localToIso(startedAt),
        notes: notes.trim() || null,
      };
      if (mode === 'tank') {
        if (!tankId) throw new Error('Choose the tank.');
        body.tankId = tankId;
      } else {
        if (batches.length === 0 && fryIds.length === 0) throw new Error('Add at least one batch.');
        body.batchIds = batches.map((b) => b.id);
        if (fryIds.length > 0) body.fryBatchIds = fryIds;
      }
      return api<Treatment>('/health/treatments', { method: 'POST', idempotencyKey: key, body });
    },
    onSuccess: (t) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['treatments', tenantId] });
      void qc.invalidateQueries({ queryKey: ['care-overview', tenantId] });
      void qc.invalidateQueries({ queryKey: ['livestock-batches', tenantId] });
      void qc.invalidateQueries({ queryKey: ['livestock-batch', tenantId] });
      void qc.invalidateQueries({ queryKey: ['fry-batches', tenantId] });
      void qc.invalidateQueries({ queryKey: ['fry-batch', tenantId] });
      router.push(`/care/treatments/${t.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.treat) return <Alert>Your role does not include starting treatments.</Alert>;

  return (
    <>
      <BackLink href="/care/treatments">Treatments</BackLink>
      <PageHeader
        title="Start treatment"
        description="The treated batches are marked sick, so they cannot be sold, until the treatment is closed. ABOS records what you give; it does not suggest medicines or doses."
      />
      <FormShell
        className="space-y-6"
        onSubmit={() => {
          setError(null);
          start.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Card title="What is treated">
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Treat">
              <Button
                type="button"
                variant={mode === 'batches' ? 'primary' : 'secondary'}
                aria-pressed={mode === 'batches'}
                onClick={() => setMode('batches')}
              >
                Chosen batches
              </Button>
              <Button
                type="button"
                variant={mode === 'tank' ? 'primary' : 'secondary'}
                aria-pressed={mode === 'tank'}
                onClick={() => setMode('tank')}
              >
                A whole tank
              </Button>
            </div>
            {mode === 'tank' ? (
              <div className="max-w-md">
                <Field
                  label="Tank"
                  hint="Every batch with animals in the tank is treated, and any fry batch kept in it."
                >
                  <Select value={tankId} onChange={(e) => setTankId(e.target.value)} required>
                    <option value="">Choose…</option>
                    {tanks.data?.items.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.code} · {t.name} ({t.headCount} heads)
                      </option>
                    ))}
                  </Select>
                </Field>
                {tanks.isError && <Alert>{errorMessage(tanks.error)}</Alert>}
              </div>
            ) : (
              <>
                {!access.batches && (
                  <Alert kind="info">Choosing batches needs permission to read livestock.</Alert>
                )}
                <Field label="Add a batch" hint="All batches of one treatment must be in one warehouse.">
                  <BatchPicker
                    value=""
                    excludeIds={batches.map((b) => b.id)}
                    onPick={(b) =>
                      b &&
                      setBatches([
                        ...batches,
                        {
                          id: b.id,
                          number: b.number,
                          listingName: b.listingName,
                          onHand: b.onHand,
                          warehouseCode: b.warehouseCode,
                        },
                      ])
                    }
                  />
                </Field>
                {batches.length > 0 && (
                  <Table head={['Batch', 'Listing', 'On hand', 'Warehouse', '']}>
                    {batches.map((b) => (
                      <tr key={b.id}>
                        <Td className="font-mono text-xs font-medium">{b.number}</Td>
                        <Td>{b.listingName}</Td>
                        <Td>{b.onHand}</Td>
                        <Td className="font-mono text-xs">{b.warehouseCode}</Td>
                        <Td>
                          <Button
                            type="button"
                            variant="ghost"
                            aria-label={`Remove ${b.number}`}
                            onClick={() => setBatches(batches.filter((x) => x.id !== b.id))}
                          >
                            <Trash2 className="size-4" aria-hidden />
                          </Button>
                        </Td>
                      </tr>
                    ))}
                  </Table>
                )}
                {breeding.read && (
                  <>
                    <Field
                      label="Add a fry batch"
                      hint="Eggs and fry in the nursery. The cost of medication from stock goes into their cost pool."
                    >
                      <Select
                        value=""
                        onChange={(e) => e.target.value && setFryIds([...fryIds, e.target.value])}
                      >
                        <option value="">Choose…</option>
                        {fryBatches.data?.items
                          .filter((f) => !fryIds.includes(f.id))
                          .map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.number} · {f.listingName} · {f.count} {f.stage === 'eggs' ? 'eggs' : 'fry'}
                              {f.tankCode ? ` · ${f.tankCode}` : ''}
                            </option>
                          ))}
                      </Select>
                    </Field>
                    {fryBatches.isError && <Alert>{errorMessage(fryBatches.error)}</Alert>}
                    {fryChosen.length > 0 && (
                      <Table head={['Fry batch', 'Listing', 'Count', 'Warehouse', '']}>
                        {fryChosen.map((f) => (
                          <tr key={f.id}>
                            <Td className="font-mono text-xs font-medium">{f.number}</Td>
                            <Td>{f.listingName}</Td>
                            <Td>{f.count}</Td>
                            <Td className="font-mono text-xs">{f.warehouseCode}</Td>
                            <Td>
                              <Button
                                type="button"
                                variant="ghost"
                                aria-label={`Remove ${f.number}`}
                                onClick={() => setFryIds(fryIds.filter((x) => x !== f.id))}
                              >
                                <Trash2 className="size-4" aria-hidden />
                              </Button>
                            </Td>
                          </tr>
                        ))}
                      </Table>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </Card>
        <Card title="Details">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label="What is being treated" hint="In your own words, such as the signs you saw.">
                <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required />
              </Field>
            </div>
            <Field label="Linked observation (optional)">
              <Select value={observationId} onChange={(e) => setObservationId(e.target.value)}>
                <option value="">None</option>
                {observationId && !observations.data?.items.some((o) => o.id === observationId) && (
                  <option value={observationId}>The observation you came from</option>
                )}
                {observations.data?.items.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.number} · {formatDateTime(o.observedAt)} · {SEVERITY_LABELS[o.severity]} ·{' '}
                    {o.symptoms.map((s) => SYMPTOMS[s]).join(', ') || 'notes only'}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Started at" hint="Leave empty for now.">
              <Input type="datetime-local" value={startedAt} onChange={(e) => setStartedAt(e.target.value)} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Notes (optional)">
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={2000}
                  rows={3}
                />
              </Field>
            </div>
          </div>
        </Card>
        <Button type="submit" busy={start.isPending}>
          Start treatment
        </Button>
      </FormShell>
    </>
  );
}
