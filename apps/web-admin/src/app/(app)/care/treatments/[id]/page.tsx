'use client';

import { BATCH_STATUSES, TREATMENT_OUTCOMES, type Treatment, type TreatmentOutcome } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { LotSelect } from '@/components/lot-select';
import { StatusBadge } from '@/components/status-badge';
import { type PickedVariant, VariantPicker, variantLabel } from '@/components/variant-picker';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Checkbox,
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
import { localToIso, useCareAccess } from '@/lib/care';
import { formatDateTime, formatMoney, formatQty, humanize, parseQty } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

const statusLabel = (s: string) => BATCH_STATUSES[s as keyof typeof BATCH_STATUSES] ?? humanize(s);

export default function TreatmentPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const access = useCareAccess();
  const doc = useQuery({
    queryKey: ['treatment', tenantId, id],
    queryFn: () => api<Treatment>(`/health/treatments/${id}`),
    enabled: access.health,
  });
  const updated = (t: Treatment) => {
    qc.setQueryData(['treatment', tenantId, id], t);
    for (const key of ['treatments', 'care-overview', 'livestock-batches', 'livestock-batch', 'movements'])
      void qc.invalidateQueries({ queryKey: [key, tenantId] });
  };

  if (!access.health) return <Alert>Your role does not include health records.</Alert>;
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const t = doc.data;

  return (
    <>
      <BackLink href="/care/treatments">Treatments</BackLink>
      <PageHeader
        title={`Treatment ${t.number}`}
        description={t.reason}
        actions={<StatusBadge status={t.status} />}
      />
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              ['Started', formatDateTime(t.startedAt)],
              ['Started by', t.startedByName ?? '—'],
              [
                'Tank',
                t.tankId ? (
                  <Link key="tank" href={`/tanks/${t.tankId}`} className="text-brand-700 hover:underline">
                    {t.tankCode}
                  </Link>
                ) : (
                  'Chosen batches'
                ),
              ],
              ['Cost of medication', formatMoney(t.totalCost, t.currency)],
              ['Closed', formatDateTime(t.closedAt)],
              ['Closed by', t.closedByName ?? '—'],
              ['Outcome', t.outcome ? TREATMENT_OUTCOMES[t.outcome] : '—'],
              [
                'Observation',
                t.observationId ? (
                  <Link
                    key="obs"
                    href={`/care/observations?batchId=${t.batches[0]?.batchId ?? ''}`}
                    className="text-brand-700 hover:underline"
                  >
                    Linked
                  </Link>
                ) : (
                  '—'
                ),
              ],
            ]}
          />
          {t.notes && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{t.notes}</p>}
          {t.closingNotes && (
            <p className="mt-2 whitespace-pre-line text-sm text-ink-muted">Closing notes: {t.closingNotes}</p>
          )}
        </Card>

        {t.batches.length > 0 && (
          <Card
            title="Batches"
            description="Treated batches are sick (not saleable) while the treatment is active."
          >
            <Table
              head={[
                'Batch',
                'Listing',
                'Heads at start',
                'Heads now',
                'Deaths since',
                'Status before',
                'Status now',
                'Cost added',
              ]}
            >
              {t.batches.map((b) => (
                <tr key={b.batchId}>
                  <Td>
                    <Link
                      href={`/livestock/batches/${b.batchId}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {b.number}
                    </Link>
                  </Td>
                  <Td>{b.listingName}</Td>
                  <Td>{b.headsAtStart}</Td>
                  <Td>{b.headsNow}</Td>
                  <Td className={b.deathsSince > 0 ? 'font-medium text-danger' : undefined}>
                    {b.deathsSince}
                  </Td>
                  <Td>{statusLabel(b.previousStatus)}</Td>
                  <Td>{statusLabel(b.statusNow)}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(b.costAdded, t.currency)}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        )}

        {t.fryBatches.length > 0 && (
          <Card
            title="Fry batches"
            description="Eggs and fry in the nursery. Medication from stock adds to their cost pool."
          >
            <Table head={['Fry batch', 'Listing', 'Count at start', 'Count now', 'Cost added']}>
              {t.fryBatches.map((f) => (
                <tr key={f.fryBatchId}>
                  <Td>
                    <Link
                      href={`/breeding/batches/${f.fryBatchId}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {f.number}
                    </Link>
                  </Td>
                  <Td>{f.listingName}</Td>
                  <Td>{f.countAtStart}</Td>
                  <Td>{f.countNow}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(f.costAdded, t.currency)}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        )}

        <Card
          title="Doses"
          description="What was given, as recorded. Medication taken from stock leaves inventory and its cost goes into the treated batches and fry batches."
        >
          {t.doses.length === 0 ? (
            <EmptyState title="No doses recorded" />
          ) : (
            <Table head={['Given', 'Medication', 'Amount', 'From stock', 'Cost', 'By']}>
              {t.doses.map((d) => (
                <tr key={d.id}>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(d.givenAt)}</Td>
                  <Td>
                    {d.medication}
                    {d.notes && <div className="text-xs text-ink-muted">{d.notes}</div>}
                  </Td>
                  <Td className="text-xs">{d.amount ?? '—'}</Td>
                  <Td className="text-xs">
                    {d.variantId ? (
                      <>
                        <span className="font-mono">{d.sku}</span> {d.productName}
                        <div className="text-ink-muted">{formatQty(d.quantity)}</div>
                      </>
                    ) : (
                      '—'
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">{d.variantId ? formatMoney(d.cost, t.currency) : '—'}</Td>
                  <Td className="text-xs">{d.recordedByName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        {t.status === 'active' && access.treat && (
          <>
            <DoseForm treatment={t} onAdded={updated} />
            <CloseForm treatment={t} onClosed={updated} />
          </>
        )}
      </div>
    </>
  );
}

function DoseForm({ treatment, onAdded }: { treatment: Treatment; onAdded: (t: Treatment) => void }) {
  const auth = useAuth();
  const [medication, setMedication] = useState('');
  const [amount, setAmount] = useState('');
  const [givenAt, setGivenAt] = useState('');
  const [notes, setNotes] = useState('');
  const [fromStock, setFromStock] = useState(false);
  const [variant, setVariant] = useState<PickedVariant | null>(null);
  const [quantity, setQuantity] = useState('');
  const [lotId, setLotId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const canStock = auth.has('inventory');

  const add = useMutation({
    mutationFn: () => {
      if (!medication.trim()) throw new Error('Name the medication or product given.');
      let stock: { variantId: string; quantity: number; lotId?: string } | undefined;
      if (fromStock) {
        if (!variant) throw new Error('Choose the product taken from stock.');
        const q = parseQty(quantity);
        if (q === null || q <= 0) throw new Error('Quantity: enter an amount above zero (up to 3 decimals).');
        stock = { variantId: variant.variantId, quantity: q, lotId: lotId || undefined };
      }
      return api<Treatment>(`/health/treatments/${treatment.id}/doses`, {
        method: 'POST',
        idempotencyKey: key,
        body: {
          medication: medication.trim(),
          amount: amount.trim() || null,
          givenAt: localToIso(givenAt),
          stock,
          notes: notes.trim() || null,
        },
      });
    },
    onSuccess: (t) => {
      renewKey();
      const dose = [...t.doses].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      setNotice(
        dose?.variantId
          ? `Dose recorded. ${formatMoney(dose?.cost ?? 0, t.currency)} of stock added to the batches' cost.`
          : 'Dose recorded.',
      );
      setMedication('');
      setAmount('');
      setGivenAt('');
      setNotes('');
      setVariant(null);
      setQuantity('');
      setLotId('');
      setFromStock(false);
      onAdded(t);
    },
    onError: (e) => {
      setNotice(null);
      setError(failureMessage(e));
    },
  });

  return (
    <Card
      title="Add a dose"
      description="Record what was given and how much, as you gave it. ABOS does not suggest medicines or amounts."
    >
      <FormShell
        onSubmit={() => {
          setError(null);
          setNotice(null);
          add.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Medication or product">
            <Input
              value={medication}
              onChange={(e) => setMedication(e.target.value)}
              maxLength={120}
              required
            />
          </Field>
          <Field label="Amount given" hint='As recorded, such as "5 ml in 40 L". Optional.'>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} maxLength={120} />
          </Field>
          <Field label="Given at" hint="Leave empty for now.">
            <Input type="datetime-local" value={givenAt} onChange={(e) => setGivenAt(e.target.value)} />
          </Field>
          <div className="sm:col-span-2 lg:col-span-3">
            <Field label="Notes (optional)">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={2} />
            </Field>
          </div>
        </div>
        {canStock && (
          <Checkbox
            label="Take from stock"
            description="The product leaves this treatment's warehouse and its cost is added to the treated batches."
            checked={fromStock}
            onChange={(e) => setFromStock(e.target.checked)}
          />
        )}
        {fromStock && (
          <div className="space-y-3 rounded-md border border-line p-4">
            {variant ? (
              <div className="flex flex-wrap items-end gap-3">
                <div className="text-sm">
                  <p className="font-medium">{variantLabel(variant)}</p>
                  <p className="font-mono text-xs text-ink-muted">{variant.sku}</p>
                </div>
                <Field label={`Quantity (${variant.stockUnit})`}>
                  <Input
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    inputMode="decimal"
                    className="w-32"
                    required
                  />
                </Field>
                {variant.trackExpiry && (
                  <Field label="Lot">
                    <LotSelect
                      productId={variant.productId}
                      variantId={variant.variantId}
                      warehouseId={treatment.warehouseId}
                      value={lotId}
                      onChange={setLotId}
                    />
                  </Field>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setVariant(null);
                    setLotId('');
                  }}
                >
                  Change product
                </Button>
              </div>
            ) : (
              <VariantPicker
                label="Product taken from stock"
                onPick={(v) => {
                  setVariant(v);
                  setLotId('');
                  if (!medication.trim()) setMedication(variantLabel(v));
                }}
              />
            )}
          </div>
        )}
        <Button type="submit" busy={add.isPending}>
          Add dose
        </Button>
      </FormShell>
    </Card>
  );
}

function CloseForm({ treatment, onClosed }: { treatment: Treatment; onClosed: (t: Treatment) => void }) {
  const [outcome, setOutcome] = useState<TreatmentOutcome | ''>('');
  const [notes, setNotes] = useState('');
  const [batches, setBatches] = useState<'previous' | 'keep_sick'>('previous');
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  const close = useMutation({
    mutationFn: () => {
      if (!outcome) throw new Error('Choose the outcome.');
      return api<Treatment>(`/health/treatments/${treatment.id}/close`, {
        method: 'POST',
        idempotencyKey: key,
        body: { outcome, notes: notes.trim() || null, batches },
      });
    },
    onSuccess: (t) => {
      renewKey();
      onClosed(t);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  return (
    <Card title="Close the treatment">
      <FormShell
        onSubmit={() => {
          setError(null);
          close.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Outcome">
            <Select value={outcome} onChange={(e) => setOutcome(e.target.value as TreatmentOutcome)} required>
              <option value="">Choose…</option>
              {Object.entries(TREATMENT_OUTCOMES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="The batches">
            <Select value={batches} onChange={(e) => setBatches(e.target.value as typeof batches)}>
              <option value="previous">Back to the status they had before</option>
              <option value="keep_sick">Keep them sick</option>
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field
              label="Notes (optional)"
              hint="Batches going back to quarantine keep their original end date. Deaths are recorded on the batch's page."
            >
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={3} />
            </Field>
          </div>
        </div>
        <Button type="submit" variant="secondary" busy={close.isPending}>
          Close treatment
        </Button>
      </FormShell>
    </Card>
  );
}
