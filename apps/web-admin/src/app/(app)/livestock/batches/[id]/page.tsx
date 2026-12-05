'use client';

import {
  BATCH_STATUSES,
  MORTALITY_CAUSES,
  type Batch,
  type LivestockTransfer,
  type LivestockWriteDown,
  type BatchStatus,
  type Mortality,
  type MortalityCause,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { BatchHealth } from '@/components/batch-health';
import { BatchPhotos } from '@/components/batch-photos';
import { BatchStatusBadge } from '@/components/batch-status';
import { FormShell } from '@/components/customer-form';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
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
import { formatDate, formatDateTime, formatMoney, humanize, parseMoney, todayIso } from '@/lib/format';
import {
  LIVESTOCK_MOVEMENT_LABELS,
  livestockSourceHref,
  parseHeads,
  SEX_LABELS,
  useLivestockAccess,
  useTanks,
} from '@/lib/livestock';
import { useIdempotencyKey } from '@/lib/queries';

type Target = 'quarantine' | 'saleable' | 'on_hold' | 'sick' | 'broodstock';

export default function BatchPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const doc = useQuery({
    queryKey: ['livestock-batch', tenantId, id],
    queryFn: () => api<Batch>(`/livestock/batches/${id}`),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['livestock-batch', tenantId, id] });
    void qc.invalidateQueries({ queryKey: ['livestock-batches', tenantId] });
    void qc.invalidateQueries({ queryKey: ['livestock-listings', tenantId] });
    void qc.invalidateQueries({ queryKey: ['livestock-mortality', tenantId] });
    void qc.invalidateQueries({ queryKey: ['tanks', tenantId] });
    void qc.invalidateQueries({ queryKey: ['livestock-transfers', tenantId] });
    void qc.invalidateQueries({ queryKey: ['livestock-write-downs', tenantId] });
  };

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const b = doc.data;

  return (
    <>
      <BackLink href="/livestock">Livestock</BackLink>
      <PageHeader
        title={`Batch ${b.number}`}
        description={`${b.listingName} · ${b.listingCode}`}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            {auth.has('ai.assistants') && auth.can('ai.assist') && (
              <Link
                href={`/ai/assistant?assistant=health&batch=${b.id}${b.tanks.length === 1 && b.tanks[0]!.tankId ? `&tank=${b.tanks[0]!.tankId}` : ''}`}
                className="text-sm font-medium text-brand-700 hover:underline"
              >
                Ask the health assistant
              </Link>
            )}
            <BatchStatusBadge status={b.status} quarantineUntil={b.quarantineUntil} />
          </div>
        }
      />
      <div className="space-y-6">
        {b.status === 'quarantine' && (
          <Alert kind="info">
            {b.quarantineComplete
              ? 'The quarantine period is over: the batch can be released for sale.'
              : `In quarantine until ${formatDate(b.quarantineUntil)}. Animals in quarantine cannot be sold.`}
          </Alert>
        )}
        <Card>
          <Facts
            items={[
              ['Received', b.quantityReceived],
              ['On hand', b.onHand],
              ['Mortality', b.mortality],
              ['Acquisition cost', formatMoney(b.acquisitionCost, b.currency)],
              ['Value now', formatMoney(b.value, b.currency)],
              ['Unit cost', formatMoney(b.unitCost, b.currency)],
              ['Acquired on', formatDate(b.acquiredOn)],
              [
                'Origin',
                b.bredFrom ? (
                  <Link
                    key="o"
                    href={`/breeding/batches/${b.bredFrom.fryBatchId}`}
                    className="text-brand-700 hover:underline"
                  >
                    Bred, from {b.bredFrom.number}
                  </Link>
                ) : b.setAsideFrom ? (
                  <Link
                    key="o"
                    href={`/livestock/batches/${b.setAsideFrom.batchId}`}
                    className="text-brand-700 hover:underline"
                  >
                    {humanize(b.origin)}, set aside from {b.setAsideFrom.number}
                  </Link>
                ) : (
                  humanize(b.origin)
                ),
              ],
              ['Warehouse', b.warehouseCode],
              ['Supplier', b.supplierName ?? b.sourceNote ?? '—'],
              [
                'Listing',
                <Link
                  key="l"
                  href={`/livestock/listings/${b.listingId}`}
                  className="text-brand-700 hover:underline"
                >
                  {b.listingName}
                </Link>,
              ],
              ['Recorded', formatDateTime(b.createdAt)],
            ]}
          />
          {b.supplierName && b.sourceNote && (
            <p className="mt-4 text-sm text-ink-muted">Source: {b.sourceNote}</p>
          )}
          {b.notes && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{b.notes}</p>}
        </Card>

        <StatusActions batch={b} onChanged={refresh} />

        <Card title="Where the animals are">
          {b.tanks.length === 0 ? (
            <EmptyState title="No animals left in this batch" />
          ) : (
            <Table head={['Tank', 'On hand']}>
              {b.tanks.map((t) => (
                <tr key={t.tankId ?? 'none'}>
                  <Td className="font-mono text-xs">{t.tankCode ?? 'No tank'}</Td>
                  <Td>{t.onHand}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <BatchHealth batch={b} />

        <BatchPhotos batchId={b.id} label={`Batch ${b.number}`} canManage={access.manage} />

        <MortalityForm batch={b} onRecorded={refresh} />

        <MoveForm batch={b} onMoved={refresh} />

        <WriteDownForm batch={b} onWrittenDown={refresh} />

        <Card
          title="Movements"
          description="The batch's ledger. Entries are never changed; a void adds a reversing entry."
        >
          <Table head={['When', 'Type', 'Tank', 'Heads', 'Value', 'On hand after', 'Value after', 'By']}>
            {b.movements.map((m) => (
              <tr key={m.id}>
                <Td className="whitespace-nowrap text-xs">{formatDateTime(m.createdAt)}</Td>
                <Td>
                  <MovementLabel type={m.type} sourceType={m.sourceType} sourceId={m.sourceId} />
                </Td>
                <Td className="font-mono text-xs">{m.tankCode ?? '—'}</Td>
                <Td className={`font-medium ${m.quantity < 0 ? 'text-danger' : 'text-success'}`}>
                  {m.quantity > 0 ? '+' : ''}
                  {m.quantity}
                </Td>
                <Td className="whitespace-nowrap">{formatMoney(m.value, b.currency)}</Td>
                <Td>{m.onHandAfter}</Td>
                <Td className="whitespace-nowrap">{formatMoney(m.valueAfter, b.currency)}</Td>
                <Td className="text-xs">{m.actorName ?? '—'}</Td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="Status history">
          <Table head={['When', 'From', 'To', 'Quarantine until', 'Reason', 'By']}>
            {b.statusEvents.map((e) => (
              <tr key={e.id}>
                <Td className="whitespace-nowrap text-xs">{formatDateTime(e.createdAt)}</Td>
                <Td>{e.fromStatus ? BATCH_STATUSES[e.fromStatus] : '—'}</Td>
                <Td>
                  {BATCH_STATUSES[e.toStatus]}
                  {e.earlyRelease && <span className="block text-xs text-warn">released early</span>}
                </Td>
                <Td className="whitespace-nowrap">{formatDate(e.quarantineUntil)}</Td>
                <Td className="text-xs">{e.reason ?? '—'}</Td>
                <Td className="text-xs">{e.actorName ?? '—'}</Td>
              </tr>
            ))}
          </Table>
        </Card>

        {b.individualTracking && (
          <Card title="Animals" description="Each animal in this batch has its own record.">
            {b.items.length === 0 ? (
              <EmptyState title="No animals recorded" />
            ) : (
              <Table head={['Tag', 'Name', 'Sex', 'Hatched', 'Tank', 'Status']}>
                {b.items.map((it) => (
                  <tr key={it.id}>
                    <Td>
                      <Link
                        href={`/livestock/animals/${it.id}`}
                        className="font-mono text-xs font-medium text-brand-700 hover:underline"
                      >
                        {it.tag}
                      </Link>
                    </Td>
                    <Td>{it.name ?? '—'}</Td>
                    <Td>{SEX_LABELS[it.sex]}</Td>
                    <Td className="whitespace-nowrap">{formatDate(it.hatchedOn)}</Td>
                    <Td className="font-mono text-xs">{it.tankCode ?? '—'}</Td>
                    <Td>
                      <StatusBadge status={it.status} />
                    </Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        )}
      </div>
    </>
  );
}

/** The status moves a person may make from the current status, and whether each needs a reason. */
function targets(
  b: Batch,
  releaseEarly: boolean,
): { to: Target; label: string; reason: 'required' | 'optional' }[] {
  const s: BatchStatus = b.status;
  if (s === 'depleted') return [];
  const out: { to: Target; label: string; reason: 'required' | 'optional' }[] = [];
  if (s === 'quarantine') {
    if (b.quarantineComplete)
      out.push({ to: 'saleable', label: 'Release from quarantine', reason: 'optional' });
    else if (releaseEarly) out.push({ to: 'saleable', label: 'Release early', reason: 'required' });
  } else if (s !== 'saleable') {
    out.push({ to: 'saleable', label: 'Clear to saleable', reason: 'required' });
  }
  if (s !== 'on_hold') out.push({ to: 'on_hold', label: 'Put on hold', reason: 'required' });
  if (s !== 'sick') out.push({ to: 'sick', label: 'Mark sick', reason: 'required' });
  if (s !== 'quarantine') out.push({ to: 'quarantine', label: 'Back to quarantine', reason: 'optional' });
  // Broodstock is kept for breeding and never sold; like saleable, it waits for the end of quarantine.
  if (s !== 'broodstock' && (s !== 'quarantine' || b.quarantineComplete || releaseEarly))
    out.push({
      to: 'broodstock',
      label: 'Keep as broodstock',
      reason: s === 'quarantine' && !b.quarantineComplete ? 'required' : 'optional',
    });
  // Leaving broodstock always needs a reason.
  if (s === 'broodstock') return out.map((o) => ({ ...o, reason: 'required' as const }));
  return out;
}

function StatusActions({ batch, onChanged }: { batch: Batch; onChanged: () => void }) {
  const access = useLivestockAccess();
  const [open, setOpen] = useState<{ to: Target; label: string; reason: 'required' | 'optional' } | null>(
    null,
  );
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const change = useMutation({
    mutationFn: () => {
      if (!open) throw new Error('Choose an action.');
      let quarantineDays: number | undefined;
      if (open.to === 'quarantine' && days.trim()) {
        const d = parseHeads(days);
        if (d === null || d > 180) throw new Error('Quarantine days: enter a whole number from 1 to 180.');
        quarantineDays = d;
      }
      if (open.reason === 'required' && !reason.trim()) throw new Error('Give a reason.');
      return api<Batch>(`/livestock/batches/${batch.id}/status`, {
        method: 'POST',
        body: { status: open.to, reason: reason.trim() || null, quarantineDays },
      });
    },
    onSuccess: (b) => {
      setNotice(`The batch is now: ${BATCH_STATUSES[b.status].toLowerCase()}.`);
      setOpen(null);
      setReason('');
      setDays('');
      onChanged();
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.status || batch.status === 'depleted') return null;
  const options = targets(batch, access.releaseEarly);

  return (
    <Card
      title="Status"
      description="Only saleable batches can be sold. Quarantined, on-hold, sick and broodstock animals never can."
    >
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {batch.status === 'quarantine' && !batch.quarantineComplete && !access.releaseEarly && (
          <p className="text-sm text-ink-muted">
            Releasing before {formatDate(batch.quarantineUntil)} needs the early-release permission.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {options.map((o) => (
            <Button
              key={o.to}
              variant={open?.to === o.to ? 'primary' : 'secondary'}
              onClick={() => {
                setError(null);
                setNotice(null);
                setOpen(o);
              }}
            >
              {o.label}
            </Button>
          ))}
        </div>
        {open && (
          <FormShell
            onSubmit={() => {
              setError(null);
              change.mutate();
            }}
            className="space-y-3 rounded-md border border-line p-4"
          >
            <p className="text-sm font-medium">{open.label}</p>
            {open.to === 'quarantine' && (
              <Field
                label="Quarantine days"
                hint="Optional: instead of the policy's days for this species group."
              >
                <Input
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                  inputMode="numeric"
                  className="w-32"
                />
              </Field>
            )}
            <Field label={open.reason === 'required' ? 'Reason' : 'Reason (optional)'}>
              <Textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={500}
                rows={2}
                required={open.reason === 'required'}
              />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" busy={change.isPending}>
                Confirm
              </Button>
              <Button type="button" variant="ghost" onClick={() => setOpen(null)}>
                Back
              </Button>
            </div>
          </FormShell>
        )}
      </div>
    </Card>
  );
}

function MortalityForm({ batch, onRecorded }: { batch: Batch; onRecorded: () => void }) {
  const access = useLivestockAccess();
  const [quantity, setQuantity] = useState('1');
  const [place, setPlace] = useState('');
  const [itemId, setItemId] = useState('');
  const [occurredOn, setOccurredOn] = useState(todayIso());
  const [cause, setCause] = useState<MortalityCause>('unknown');
  const [observations, setObservations] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Mortality | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  const places = batch.tanks.filter((t) => t.onHand > 0);
  const live = batch.items.filter((i) => i.status === 'alive');

  const record = useMutation({
    mutationFn: () => {
      const qty = batch.individualTracking ? 1 : parseHeads(quantity);
      if (qty === null) throw new Error('Quantity: enter a whole number of heads above zero.');
      if (qty > batch.onHand) throw new Error(`Only ${batch.onHand} animals are on hand in this batch.`);
      if (batch.individualTracking && !itemId) throw new Error('Choose the animal that died.');
      if (!batch.individualTracking && places.length > 1 && !place)
        throw new Error('This batch is in more than one place: choose the tank.');
      const body: Record<string, unknown> = {
        batchId: batch.id,
        itemId: itemId || null,
        quantity: qty,
        occurredOn,
        cause,
        observations: observations.trim() || null,
      };
      if (!batch.individualTracking && place) body.tankId = place === 'none' ? null : place;
      return api<Mortality>('/livestock/mortality', { method: 'POST', idempotencyKey: key, body });
    },
    onSuccess: (m) => {
      renewKey();
      setResult(m);
      setQuantity('1');
      setItemId('');
      setObservations('');
      onRecorded();
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.mortality || (batch.status === 'depleted' && !result)) return null;

  return (
    <Card
      title="Record mortality"
      description="Lowers the head count at once and books the cost under the business's mortality policy."
    >
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {result && (
          <Alert kind="success">
            Recorded{' '}
            <Link href={`/livestock/mortality/${result.id}`} className="font-medium underline">
              {result.number}
            </Link>
            : {result.quantity} head{result.quantity === 1 ? '' : 's'} costing{' '}
            {formatMoney(result.headCost, result.currency)}. Booked as loss:{' '}
            {formatMoney(result.bookedLoss, result.currency)}. Unit cost of the survivors:{' '}
            {result.unitCostAfter === null ? 'none left' : formatMoney(result.unitCostAfter, result.currency)}
            .
          </Alert>
        )}
        {batch.status !== 'depleted' && (
          <FormShell
            onSubmit={() => {
              setError(null);
              setResult(null);
              record.mutate();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {batch.individualTracking ? (
                <Field label="Animal">
                  <Select value={itemId} onChange={(e) => setItemId(e.target.value)} required>
                    <option value="">Choose…</option>
                    {live.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.tag}
                        {i.name ? ` · ${i.name}` : ''}
                        {i.tankCode ? ` (${i.tankCode})` : ''}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                <Field label="Quantity (heads)">
                  <Input
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    inputMode="numeric"
                    required
                  />
                </Field>
              )}
              {!batch.individualTracking && places.length > 1 && (
                <Field label="Tank">
                  <Select value={place} onChange={(e) => setPlace(e.target.value)} required>
                    <option value="">Choose…</option>
                    {places.map((t) => (
                      <option key={t.tankId ?? 'none'} value={t.tankId ?? 'none'}>
                        {t.tankCode ?? 'No tank'} ({t.onHand} on hand)
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <Field label="Date">
                <Input
                  type="date"
                  value={occurredOn}
                  min={batch.acquiredOn}
                  max={todayIso()}
                  onChange={(e) => setOccurredOn(e.target.value)}
                  required
                />
              </Field>
              <Field label="Cause">
                <Select value={cause} onChange={(e) => setCause(e.target.value as MortalityCause)}>
                  {Object.entries(MORTALITY_CAUSES).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="sm:col-span-2 lg:col-span-3">
                <Field label="Observations" hint="What was seen: symptoms, water condition, behaviour.">
                  <Textarea
                    value={observations}
                    onChange={(e) => setObservations(e.target.value)}
                    maxLength={2000}
                    rows={2}
                  />
                </Field>
              </div>
            </div>
            <Button type="submit" variant="danger" busy={record.isPending}>
              Record mortality
            </Button>
          </FormShell>
        )}
      </div>
    </Card>
  );
}

function MovementLabel({
  type,
  sourceType,
  sourceId,
}: {
  type: string;
  sourceType: string;
  sourceId: string;
}) {
  const label = LIVESTOCK_MOVEMENT_LABELS[type] ?? humanize(type);
  const href = livestockSourceHref(sourceType, sourceId);
  if (!href) return <>{label}</>;
  return (
    <Link href={href} className="text-brand-700 hover:underline">
      {label}
    </Link>
  );
}

function MoveForm({ batch, onMoved }: { batch: Batch; onMoved: () => void }) {
  const access = useLivestockAccess();
  const allowed = access.transfer && access.tanks && batch.status !== 'depleted';
  const tanks = useTanks(batch.warehouseId, allowed);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [quantity, setQuantity] = useState('');
  const [itemId, setItemId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LivestockTransfer | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  const places = batch.tanks.filter((t) => t.onHand > 0);
  const live = batch.items.filter((i) => i.status === 'alive');
  // With one place, the animals come from there.
  const fromValue = places.length === 1 ? (places[0]!.tankId ?? 'none') : from;
  const item = live.find((i) => i.id === itemId);

  const move = useMutation({
    mutationFn: () => {
      let fromTankId: string | null;
      let qty: number;
      if (batch.individualTracking) {
        if (!item) throw new Error('Choose the animal to move.');
        fromTankId = item.tankId;
        qty = 1;
      } else {
        if (!fromValue) throw new Error('Choose the tank to move from.');
        fromTankId = fromValue === 'none' ? null : fromValue;
        const n = parseHeads(quantity);
        if (n === null) throw new Error('Quantity: enter a whole number of heads above zero.');
        const there = places.find((t) => (t.tankId ?? 'none') === fromValue)?.onHand ?? 0;
        if (n > there) throw new Error(`Only ${there} animals are in that place.`);
        qty = n;
      }
      if (!to) throw new Error('Choose the tank to move to.');
      const toTankId = to === 'none' ? null : to;
      if (toTankId === fromTankId) throw new Error('Choose a different tank to move to.');
      return api<LivestockTransfer>('/livestock/transfers', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          batchId: batch.id,
          fromTankId,
          toTankId,
          quantity: qty,
          itemId: batch.individualTracking ? itemId : null,
          note: note.trim() || null,
        },
      });
    },
    onSuccess: (t) => {
      renewKey();
      setResult(t);
      setQuantity('');
      setItemId('');
      setNote('');
      setTo('');
      onMoved();
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!allowed && !result) return null;

  return (
    <Card title="Move to tank" description="Moves animals of this batch between tanks of its warehouse.">
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {result && (
          <Alert kind="success">
            Moved{' '}
            <Link href={`/livestock/transfers/${result.id}`} className="font-medium underline">
              {result.number}
            </Link>
            : {result.quantity} head{result.quantity === 1 ? '' : 's'} from {result.fromTankCode ?? 'no tank'}{' '}
            to {result.toTankCode ?? 'no tank'}.
          </Alert>
        )}
        {allowed && (
          <FormShell
            onSubmit={() => {
              setError(null);
              setResult(null);
              move.mutate();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {batch.individualTracking ? (
                <Field label="Animal">
                  <Select value={itemId} onChange={(e) => setItemId(e.target.value)} required>
                    <option value="">Choose…</option>
                    {live.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.tag}
                        {i.name ? ` · ${i.name}` : ''} ({i.tankCode ?? 'no tank'})
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : (
                <>
                  <Field label="From">
                    <Select
                      value={fromValue}
                      onChange={(e) => setFrom(e.target.value)}
                      required
                      disabled={places.length === 1}
                    >
                      <option value="">Choose…</option>
                      {places.map((t) => (
                        <option key={t.tankId ?? 'none'} value={t.tankId ?? 'none'}>
                          {t.tankCode ?? 'No tank'} ({t.onHand} on hand)
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Quantity (heads)">
                    <Input
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      inputMode="numeric"
                      required
                    />
                  </Field>
                </>
              )}
              <Field label="To">
                <Select value={to} onChange={(e) => setTo(e.target.value)} required>
                  <option value="">Choose…</option>
                  {tanks.data?.items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} · {t.name}
                    </option>
                  ))}
                  <option value="none">No tank</option>
                </Select>
              </Field>
              <Field label="Note (optional)">
                <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
              </Field>
            </div>
            {tanks.isError && <Alert>{errorMessage(tanks.error)}</Alert>}
            <Button type="submit" busy={move.isPending}>
              Move
            </Button>
          </FormShell>
        )}
      </div>
    </Card>
  );
}

function WriteDownForm({ batch, onWrittenDown }: { batch: Batch; onWrittenDown: () => void }) {
  const access = useLivestockAccess();
  const allowed = access.adjust && batch.status !== 'depleted' && batch.value > 0;
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LivestockWriteDown | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  const writeDown = useMutation({
    mutationFn: () => {
      const minor = parseMoney(amount);
      if (minor === null || minor <= 0) throw new Error('Amount: enter an amount above zero.');
      if (minor > batch.value)
        throw new Error(
          `The batch is carried at ${formatMoney(batch.value, batch.currency)}; enter at most that.`,
        );
      if (!reason.trim()) throw new Error('Give a reason.');
      return api<LivestockWriteDown>('/livestock/write-downs', {
        method: 'POST',
        idempotencyKey: key,
        body: { batchId: batch.id, amount: minor, reason: reason.trim() },
      });
    },
    onSuccess: (w) => {
      renewKey();
      setResult(w);
      setAmount('');
      setReason('');
      onWrittenDown();
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!allowed && !result) return null;

  return (
    <Card
      title="Write down value"
      description={`Lowers what the batch is carried at without removing animals. Carried at ${formatMoney(batch.value, batch.currency)} now.`}
    >
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {result && (
          <Alert kind="success">
            Written down{' '}
            <Link href={`/livestock/write-downs/${result.id}`} className="font-medium underline">
              {result.number}
            </Link>
            : {formatMoney(result.amount, result.currency)}. The batch is now carried at{' '}
            {formatMoney(result.valueAfter, result.currency)}.
          </Alert>
        )}
        {allowed && (
          <FormShell
            onSubmit={() => {
              setError(null);
              setResult(null);
              writeDown.mutate();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Amount">
                <Input
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  inputMode="decimal"
                  required
                />
              </Field>
              <div className="sm:col-span-1 lg:col-span-2">
                <Field label="Reason">
                  <Textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={500}
                    rows={2}
                    required
                  />
                </Field>
              </div>
            </div>
            <Button type="submit" variant="danger" busy={writeDown.isPending}>
              Write down
            </Button>
          </FormShell>
        )}
      </div>
    </Card>
  );
}
