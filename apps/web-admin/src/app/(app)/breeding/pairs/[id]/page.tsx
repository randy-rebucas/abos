'use client';

import {
  BATCH_STATUSES,
  FRY_STAGES,
  PAIR_KINDS,
  type BreedingPair,
  type FryBatchSummary,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  EmptyState,
  Facts,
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
import { BREEDING_KEYS, pairLabel, rate, STAGE_TONES, useBreedingAccess } from '@/lib/breeding';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { SEX_LABELS, useTanks } from '@/lib/livestock';

export default function PairPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const access = useBreedingAccess();
  const [notice, setNotice] = useState<string | null>(null);
  const doc = useQuery({
    queryKey: ['breeding-pair', tenantId, id],
    queryFn: () => api<BreedingPair>(`/breeding/pairs/${id}`),
    enabled: access.read,
  });
  const fry = useQuery({
    queryKey: ['fry-batches', tenantId, 'pair', id],
    queryFn: () =>
      api<{ items: FryBatchSummary[]; nextCursor: string | null }>('/breeding/batches', {
        query: { pairId: id, limit: 100 },
      }),
    enabled: access.read,
  });
  const updated = (p: BreedingPair, message: string) => {
    qc.setQueryData(['breeding-pair', tenantId, id], p);
    void qc.invalidateQueries({ queryKey: ['breeding-pairs', tenantId] });
    setNotice(message);
  };

  if (!access.read) return <Alert>Your role does not include breeding records.</Alert>;
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const p = doc.data;
  const active = p.status === 'active';

  return (
    <>
      <BackLink href="/breeding/pairs">Breeding pairs</BackLink>
      <PageHeader
        title={`${PAIR_KINDS[p.kind].split(' (')[0]} ${pairLabel(p)}`}
        description={`${p.listingName} · ${p.warehouseCode}`}
        actions={
          <span className="flex items-center gap-2">
            {active && access.manage && (
              <Link href={`/breeding/spawn?pairId=${p.id}`}>
                <Button>Record a spawn</Button>
              </Link>
            )}
            <StatusBadge status={p.status} />
          </span>
        }
      />
      <div className="space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}
        <Card>
          <Facts
            items={[
              ['Tank', p.tankCode ?? 'No tank'],
              ['Spawns', p.spawns],
              ['Last spawn', formatDate(p.lastSpawnedOn)],
              ['In the nursery', `${p.activeFryBatches} fry batches`],
              ['Eggs', p.eggs],
              ['Hatched or born', p.hatched],
              ['Hatch rate', rate(p.hatchRate)],
              ['Survival', rate(p.survivalRate)],
              ['Released', p.released],
              ['Added to pools', formatMoney(p.costIn, p.currency)],
              ['Released value', formatMoney(p.releasedValue, p.currency)],
              [
                'Cost per released',
                p.costPerReleased === null ? '—' : formatMoney(p.costPerReleased, p.currency),
              ],
              [
                'Registered',
                `${formatDateTime(p.createdAt)}${p.createdByName ? ` · ${p.createdByName}` : ''}`,
              ],
              [
                'Retired',
                p.retiredAt
                  ? `${formatDateTime(p.retiredAt)}${p.retireReason ? ` · ${p.retireReason}` : ''}`
                  : '—',
              ],
            ]}
          />
          {p.notes && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{p.notes}</p>}
        </Card>

        <Card title="Parents" description="Broodstock: counted and valued as livestock, never sold.">
          <Table head={['Role', 'Batch', 'Listing', 'Animal', 'Heads now', 'Batch status']}>
            {p.parents.map((x) => (
              <tr key={`${x.role}-${x.batchId}-${x.itemId ?? ''}`}>
                <Td>{x.role === 'sire' ? 'Sire' : x.role === 'dam' ? 'Dam' : 'Group'}</Td>
                <Td>
                  <Link
                    href={`/livestock/batches/${x.batchId}`}
                    className="font-mono text-xs font-medium text-brand-700 hover:underline"
                  >
                    {x.batchNumber}
                  </Link>
                </Td>
                <Td>{x.listingName}</Td>
                <Td className="text-xs">
                  {x.itemId ? (
                    <Link href={`/livestock/animals/${x.itemId}`} className="text-brand-700 hover:underline">
                      {x.itemTag}
                      {x.itemName ? ` · ${x.itemName}` : ''}
                    </Link>
                  ) : (
                    '—'
                  )}
                  {x.itemSex && <div className="text-ink-muted">{SEX_LABELS[x.itemSex]}</div>}
                  {x.itemStatus && x.itemStatus !== 'alive' && (
                    <div className="text-danger">{x.itemStatus}</div>
                  )}
                </Td>
                <Td>{x.headsNow}</Td>
                <Td>{BATCH_STATUSES[x.batchStatus]}</Td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="Fry batches">
          {fry.isError ? (
            <Alert>{errorMessage(fry.error)}</Alert>
          ) : fry.isLoading ? (
            <Loading />
          ) : (fry.data?.items.length ?? 0) === 0 ? (
            <EmptyState title="No spawns recorded" />
          ) : (
            <Table
              head={[
                'Fry batch',
                'Spawned',
                'Stage',
                'Count',
                'Hatch rate',
                'Survival',
                'Released',
                'Pool',
                'Status',
              ]}
            >
              {fry.data!.items.map((f) => (
                <tr key={f.id}>
                  <Td>
                    <Link
                      href={`/breeding/batches/${f.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {f.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(f.spawnedOn)}</Td>
                  <Td>
                    <Badge tone={STAGE_TONES[f.stage]}>{FRY_STAGES[f.stage]}</Badge>
                  </Td>
                  <Td>{f.count}</Td>
                  <Td>{rate(f.hatchRate)}</Td>
                  <Td>{rate(f.survivalRate)}</Td>
                  <Td>{f.released}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(f.value, f.currency)}</Td>
                  <Td>
                    <StatusBadge status={f.status} />
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        {active && access.manage && (
          <>
            <EditPair pair={p} onSaved={(x) => updated(x, 'Pair saved.')} />
            <RetirePair
              pair={p}
              onRetired={(x) => {
                updated(
                  x,
                  'Pair retired. Its broodstock stays broodstock until you change the batch status.',
                );
                for (const k of BREEDING_KEYS) void qc.invalidateQueries({ queryKey: [k, tenantId] });
              }}
            />
          </>
        )}
      </div>
    </>
  );
}

function EditPair({ pair, onSaved }: { pair: BreedingPair; onSaved: (p: BreedingPair) => void }) {
  const [name, setName] = useState(pair.name ?? '');
  const [tankId, setTankId] = useState(pair.tankId ?? '');
  const [notes, setNotes] = useState(pair.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const tanks = useTanks(pair.warehouseId);
  const save = useMutation({
    mutationFn: () =>
      api<BreedingPair>(`/breeding/pairs/${pair.id}`, {
        method: 'PATCH',
        body: { name: name.trim() || null, tankId: tankId || null, notes: notes.trim() || null },
      }),
    onSuccess: onSaved,
    onError: (e) => setError(failureMessage(e)),
  });
  return (
    <Card title="Edit">
      <FormShell
        onSubmit={() => {
          setError(null);
          save.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name (optional)">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </Field>
          <Field label="Breeding tank">
            <Select value={tankId} onChange={(e) => setTankId(e.target.value)}>
              <option value="">No tank</option>
              {tanks.data?.items.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code} · {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Notes (optional)">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={3} />
            </Field>
          </div>
        </div>
        <Button type="submit" variant="secondary" busy={save.isPending}>
          Save
        </Button>
      </FormShell>
    </Card>
  );
}

function RetirePair({ pair, onRetired }: { pair: BreedingPair; onRetired: (p: BreedingPair) => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const retire = useMutation({
    mutationFn: () =>
      api<BreedingPair>(`/breeding/pairs/${pair.id}/retire`, {
        method: 'POST',
        body: { reason: reason.trim() || null },
      }),
    onSuccess: onRetired,
    onError: (e) => setError(failureMessage(e)),
  });
  return (
    <Card
      title="Retire the pair"
      description="No new spawns can be recorded. Fry batches already in the nursery carry on."
    >
      <FormShell
        className="flex flex-wrap items-end gap-3"
        onSubmit={() => {
          setError(null);
          retire.mutate();
        }}
      >
        {error && (
          <div className="w-full">
            <Alert>{error}</Alert>
          </div>
        )}
        <div className="min-w-72 flex-1">
          <Field label="Reason (optional)">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </Field>
        </div>
        <Button type="submit" variant="danger" busy={retire.isPending}>
          Retire
        </Button>
      </FormShell>
    </Card>
  );
}
