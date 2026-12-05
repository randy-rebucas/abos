'use client';

import {
  BATCH_STATUSES,
  MORTALITY_CAUSES,
  type Batch,
  type BatchStatus,
  type Mortality,
  type MortalityCause,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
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
import { formatDate, formatDateTime, formatMoney, humanize, todayIso } from '@/lib/format';
import { parseHeads, SEX_LABELS, useLivestockAccess } from '@/lib/livestock';
import { useIdempotencyKey } from '@/lib/queries';

type Target = 'quarantine' | 'saleable' | 'on_hold' | 'sick';

const MOVEMENT_LABELS: Record<string, string> = {
  opening: 'Opening stock',
  mortality: 'Mortality',
  mortality_void: 'Mortality voided',
};

export default function BatchPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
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
        actions={<BatchStatusBadge status={b.status} quarantineUntil={b.quarantineUntil} />}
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
              ['Origin', humanize(b.origin)],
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

        <MortalityForm batch={b} onRecorded={refresh} />

        <Card
          title="Movements"
          description="The batch's ledger. Entries are never changed; a void adds a reversing entry."
        >
          <Table head={['When', 'Type', 'Tank', 'Heads', 'Value', 'On hand after', 'Value after', 'By']}>
            {b.movements.map((m) => (
              <tr key={m.id}>
                <Td className="whitespace-nowrap text-xs">{formatDateTime(m.createdAt)}</Td>
                <Td>
                  {m.sourceType === 'livestock_mortality' ? (
                    <Link
                      href={`/livestock/mortality/${m.sourceId}`}
                      className="text-brand-700 hover:underline"
                    >
                      {MOVEMENT_LABELS[m.type] ?? humanize(m.type)}
                    </Link>
                  ) : (
                    (MOVEMENT_LABELS[m.type] ?? humanize(m.type))
                  )}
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
      description="Only saleable batches can be sold. Quarantined, on-hold and sick animals never can."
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
