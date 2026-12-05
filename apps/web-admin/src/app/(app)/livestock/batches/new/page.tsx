'use client';

import { type Batch, type SpeciesListing } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { failureMessage, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney, parseMoney, todayIso } from '@/lib/format';
import { parseHeads, SEX_LABELS, useListings, useLivestockAccess, useTanks } from '@/lib/livestock';
import { useIdempotencyKey, useSuppliers, useWarehouses } from '@/lib/queries';

interface AnimalRow {
  tag: string;
  name: string;
  sex: keyof typeof SEX_LABELS;
  hatchedOn: string;
}

const blankAnimal = (): AnimalRow => ({ tag: '', name: '', sex: 'unknown', hatchedOn: '' });

export default function NewBatchPage() {
  const auth = useAuth();
  const access = useLivestockAccess();
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const warehouses = useWarehouses();
  const canPickSupplier = auth.has('procurement') && auth.can('procurement.read');
  const suppliers = useSuppliers(canPickSupplier);

  const [listingQ, setListingQ] = useState('');
  const [listingSearch, setListingSearch] = useState('');
  const listings = useListings(listingSearch, 'active');
  const [listing, setListing] = useState<SpeciesListing | null>(null);
  const [warehouseId, setWarehouseId] = useState('');
  const tanks = useTanks(warehouseId, !!warehouseId);
  const [tankId, setTankId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [totalCost, setTotalCost] = useState('');
  const [acquiredOn, setAcquiredOn] = useState(todayIso());
  const [supplierId, setSupplierId] = useState('');
  const [sourceNote, setSourceNote] = useState('');
  const [status, setStatus] = useState<'' | 'quarantine' | 'saleable'>('');
  const [quarantineDays, setQuarantineDays] = useState('');
  const [notes, setNotes] = useState('');
  const [detailAnimals, setDetailAnimals] = useState(false);
  const [animals, setAnimals] = useState<AnimalRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();

  const heads = parseHeads(quantity);
  const tracked = listing?.individualTracking ?? false;
  // One row per animal, kept in step with the quantity.
  const rows =
    tracked && detailAnimals && heads !== null && heads <= 500
      ? Array.from({ length: heads }, (_, i) => animals[i] ?? blankAnimal())
      : [];

  const save = useMutation({
    mutationFn: () => {
      if (!listing) throw new Error('Choose a species listing.');
      if (!warehouseId) throw new Error('Choose a warehouse.');
      if (heads === null) throw new Error('Quantity: enter a whole number of heads above zero.');
      const cost = parseMoney(totalCost);
      if (cost === null) throw new Error('Total cost: enter an amount such as 1500.00.');
      let days: number | undefined;
      if (status !== 'saleable' && quarantineDays.trim()) {
        days = parseHeads(quarantineDays) ?? undefined;
        if (days === undefined || days > 180)
          throw new Error('Quarantine days: enter a whole number from 1 to 180.');
      }
      if (tracked && detailAnimals && heads > 500)
        throw new Error('Enter at most 500 animals one by one; leave the details off for more.');
      return api<Batch>('/livestock/batches', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          listingId: listing.id,
          warehouseId,
          tankId: tankId || null,
          quantity: heads,
          totalCost: cost,
          acquiredOn: acquiredOn || undefined,
          supplierId: supplierId || null,
          sourceNote: sourceNote.trim() || null,
          status: status || undefined,
          quarantineDays: days,
          notes: notes.trim() || null,
          items:
            rows.length > 0
              ? rows.map((r) => ({
                  tag: r.tag.trim() || null,
                  name: r.name.trim() || null,
                  sex: r.sex,
                  hatchedOn: r.hatchedOn || null,
                }))
              : undefined,
        },
      });
    },
    onSuccess: (b) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['livestock-batches', tenantId] });
      void qc.invalidateQueries({ queryKey: ['livestock-listings', tenantId] });
      void qc.invalidateQueries({ queryKey: ['tanks', tenantId] });
      router.push(`/livestock/batches/${b.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.adjust) return <Alert>Your role does not include recording opening livestock.</Alert>;

  const setAnimal = (i: number, patch: Partial<AnimalRow>) => {
    const next = [...rows];
    next[i] = { ...next[i]!, ...patch };
    setAnimals(next);
  };
  const cost = parseMoney(totalCost);

  return (
    <>
      <BackLink href="/livestock">Livestock</BackLink>
      <PageHeader
        title="New opening batch"
        description="Animals already in the shop when you start with ABOS. Livestock bought on purchase orders is received there instead."
      />
      <FormShell
        className="space-y-6"
        onSubmit={() => {
          setError(null);
          save.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Card title="Species listing">
          <div className="space-y-3">
            <div className="flex gap-2">
              <Input
                type="search"
                aria-label="Search listings"
                placeholder="Search by code or name"
                value={listingQ}
                onChange={(e) => setListingQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    setListingSearch(listingQ.trim());
                  }
                }}
                className="max-w-sm"
              />
              <Button type="button" variant="secondary" onClick={() => setListingSearch(listingQ.trim())}>
                Search
              </Button>
            </div>
            <Field label="Listing">
              <Select
                value={listing?.id ?? ''}
                onChange={(e) => {
                  setListing(listings.data?.items.find((l) => l.id === e.target.value) ?? null);
                  setDetailAnimals(false);
                }}
                required
              >
                <option value="">Choose…</option>
                {listing && !listings.data?.items.some((l) => l.id === listing.id) && (
                  <option value={listing.id}>
                    {listing.code} · {listing.name}
                  </option>
                )}
                {listings.data?.items.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                    {l.sizeGrade ? ` (${l.sizeGrade})` : ''}
                    {l.individualTracking ? ' · tracked individually' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            {listings.data && listings.data.items.length === 0 && (
              <p className="text-sm text-ink-muted">
                No active listings match.{' '}
                {access.manage && (
                  <Link href="/livestock/listings" className="font-medium text-brand-700 underline">
                    Add a listing
                  </Link>
                )}
              </p>
            )}
          </div>
        </Card>

        <Card title="Batch">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Warehouse">
              <Select
                value={warehouseId}
                onChange={(e) => {
                  setWarehouseId(e.target.value);
                  setTankId('');
                }}
                required
              >
                <option value="">Choose…</option>
                {warehouses.data?.items
                  .filter((w) => w.status === 'active')
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} · {w.name}
                    </option>
                  ))}
              </Select>
            </Field>
            {access.tanks && (
              <Field label="Tank" hint="Optional: where the animals are kept.">
                <Select value={tankId} onChange={(e) => setTankId(e.target.value)} disabled={!warehouseId}>
                  <option value="">{warehouseId ? 'No tank' : 'Choose a warehouse first'}</option>
                  {tanks.data?.items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} · {t.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Quantity (heads)">
              <Input
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                inputMode="numeric"
                required
              />
            </Field>
            <Field
              label={`Total cost (${currency})`}
              hint={
                heads !== null && cost !== null
                  ? `About ${formatMoney(Math.round(cost / heads), currency)} per head.`
                  : 'What all the animals cost together.'
              }
            >
              <Input
                value={totalCost}
                onChange={(e) => setTotalCost(e.target.value)}
                inputMode="decimal"
                required
              />
            </Field>
            <Field label="Acquired on">
              <Input
                type="date"
                value={acquiredOn}
                max={todayIso()}
                onChange={(e) => setAcquiredOn(e.target.value)}
              />
            </Field>
            {canPickSupplier && (
              <Field label="Supplier" hint="Optional.">
                <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">None</option>
                  {suppliers.data?.items.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Source" hint="The breeder or seller, when not a supplier on file.">
              <Input value={sourceNote} onChange={(e) => setSourceNote(e.target.value)} maxLength={200} />
            </Field>
            <Field label="Status">
              <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
                <option value="">Follow the quarantine policy</option>
                <option value="quarantine">Start in quarantine</option>
                <option value="saleable">Saleable now (already settled in the shop)</option>
              </Select>
            </Field>
            {status !== 'saleable' && (
              <Field label="Quarantine days" hint="Optional: instead of the policy's days.">
                <Input
                  value={quarantineDays}
                  onChange={(e) => setQuarantineDays(e.target.value)}
                  inputMode="numeric"
                />
              </Field>
            )}
            <div className="sm:col-span-2 lg:col-span-3">
              <Field label="Notes">
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={1000}
                  rows={2}
                />
              </Field>
            </div>
          </div>
        </Card>

        {tracked && (
          <Card
            title="Animals"
            description="This listing tracks each animal. Give each one a tag, name, sex and hatch date now, or leave the details off and ABOS numbers them from the batch number."
          >
            <div className="space-y-4">
              <Checkbox
                label="Enter details for each animal"
                checked={detailAnimals}
                onChange={(e) => setDetailAnimals(e.target.checked)}
              />
              {detailAnimals &&
                (heads === null ? (
                  <p className="text-sm text-ink-muted">Enter the quantity first.</p>
                ) : heads > 500 ? (
                  <Alert>Enter at most 500 animals one by one.</Alert>
                ) : (
                  <Table head={['#', 'Tag', 'Name', 'Sex', 'Hatched on']}>
                    {rows.map((r, i) => (
                      <tr key={i}>
                        <Td className="text-ink-muted">{i + 1}</Td>
                        <Td>
                          <Input
                            aria-label={`Tag of animal ${i + 1}`}
                            placeholder="Generated if empty"
                            value={r.tag}
                            onChange={(e) => setAnimal(i, { tag: e.target.value })}
                            maxLength={40}
                            className="w-40"
                          />
                        </Td>
                        <Td>
                          <Input
                            aria-label={`Name of animal ${i + 1}`}
                            value={r.name}
                            onChange={(e) => setAnimal(i, { name: e.target.value })}
                            maxLength={80}
                            className="w-44"
                          />
                        </Td>
                        <Td>
                          <Select
                            aria-label={`Sex of animal ${i + 1}`}
                            value={r.sex}
                            onChange={(e) => setAnimal(i, { sex: e.target.value as AnimalRow['sex'] })}
                            className="w-32"
                          >
                            {Object.entries(SEX_LABELS).map(([k, label]) => (
                              <option key={k} value={k}>
                                {label}
                              </option>
                            ))}
                          </Select>
                        </Td>
                        <Td>
                          <Input
                            type="date"
                            aria-label={`Hatch date of animal ${i + 1}`}
                            value={r.hatchedOn}
                            max={todayIso()}
                            onChange={(e) => setAnimal(i, { hatchedOn: e.target.value })}
                            className="w-40"
                          />
                        </Td>
                      </tr>
                    ))}
                  </Table>
                ))}
            </div>
          </Card>
        )}

        <div className="flex gap-2">
          <Button type="submit" busy={save.isPending}>
            Record batch
          </Button>
          <Button type="button" variant="secondary" onClick={() => router.push('/livestock')}>
            Cancel
          </Button>
        </div>
      </FormShell>
    </>
  );
}
