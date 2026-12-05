'use client';

import { CHARGE_KINDS, type GoodsReceipt, type PurchaseReturn, type ShipmentSummary } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useSupplierPrices } from '@/components/po-lines-editor';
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
import { VariantPicker, variantLabel } from '@/components/variant-picker';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatQty,
  humanize,
  moneyInput,
  parseMoney,
  parseQty,
  qtyInput,
} from '@/lib/format';
import { parseWhole, useListings, useLivestockAccess, useTanks } from '@/lib/livestock';
import { useIdempotencyKey } from '@/lib/queries';

type Condition = GoodsReceipt['lines'][number]['condition'];
type ChargeKind = GoodsReceipt['charges'][number]['kind'];

interface LineDraft {
  key: string;
  purchaseOrderLineId: string | null;
  /** Exactly one of a product variant or a livestock species listing. */
  variantId: string | null;
  listingId: string | null;
  label: string;
  sku: string;
  stockUnit: string;
  trackExpiry: boolean;
  outstanding: number | null;
  received: string;
  rejected: string;
  condition: Condition;
  inspectionNotes: string;
  unitCost: string;
  lotCode: string;
  expiryDate: string;
  /** Livestock: heads dead on arrival, and the tank the live heads go into. */
  deadOnArrival: string;
  tankId: string;
}

interface ChargeDraft {
  key: string;
  kind: ChargeKind;
  description: string;
  amount: string;
  allocation: 'value' | 'quantity';
}

function linesFrom(r: GoodsReceipt): LineDraft[] {
  return r.lines.map((l) => ({
    key: l.id,
    purchaseOrderLineId: l.purchaseOrderLineId,
    variantId: l.variantId,
    listingId: l.listingId,
    label: variantLabel(l),
    sku: l.sku,
    stockUnit: l.stockUnit,
    trackExpiry: l.trackExpiry,
    outstanding: l.outstandingQuantity,
    received: qtyInput(l.receivedQuantity),
    rejected: l.rejectedQuantity ? qtyInput(l.rejectedQuantity) : '',
    condition: l.condition,
    inspectionNotes: l.inspectionNotes ?? '',
    unitCost: moneyInput(l.unitCost),
    lotCode: l.lotCode ?? '',
    expiryDate: l.expiryDate ?? '',
    deadOnArrival: l.deadOnArrival ? String(l.deadOnArrival) : '',
    tankId: l.tankId ?? '',
  }));
}

function chargesFrom(r: GoodsReceipt): ChargeDraft[] {
  return r.charges.map((c) => ({
    key: c.id,
    kind: c.kind,
    description: c.description ?? '',
    amount: moneyInput(c.amount),
    allocation: c.allocation,
  }));
}

/** The PATCH body for a draft receipt. Throws a plain Error naming the line on bad input. */
function draftBody(
  lines: LineDraft[],
  charges: ChargeDraft[],
  refs: { supplierReference: string; note: string; shipmentId: string },
) {
  return {
    supplierReference: refs.supplierReference.trim() || null,
    note: refs.note.trim() || null,
    shipmentId: refs.shipmentId || null,
    lines: lines.map((l, i) => {
      const name = `Line ${i + 1} (${l.label})`;
      if (l.listingId) {
        const received = parseWhole(l.received || '0', `${name}, accepted`) ?? 0;
        const rejected = parseWhole(l.rejected || '0', `${name}, rejected`) ?? 0;
        const dead = parseWhole(l.deadOnArrival || '0', `${name}, dead on arrival`) ?? 0;
        const cost = parseMoney(l.unitCost);
        if (cost === null) throw new Error(`${name}: enter the cost per head such as 120.50.`);
        return {
          purchaseOrderLineId: l.purchaseOrderLineId,
          listingId: l.listingId,
          receivedQuantity: received,
          rejectedQuantity: rejected,
          deadOnArrival: dead,
          tankId: l.tankId || null,
          condition: l.condition,
          inspectionNotes: l.inspectionNotes.trim() || null,
          unitCost: cost,
          lot: null,
        };
      }
      const receivedQuantity = parseQty(l.received || '0');
      if (receivedQuantity === null) throw new Error(`${name}: enter the quantity accepted (0 or more).`);
      const rejectedQuantity = parseQty(l.rejected || '0');
      if (rejectedQuantity === null) throw new Error(`${name}: enter the quantity rejected (0 or more).`);
      const unitCost = parseMoney(l.unitCost);
      if (unitCost === null) throw new Error(`${name}: enter a unit cost such as 120.50.`);
      let lot: { code: string; expiryDate: string } | null = null;
      if (l.trackExpiry && receivedQuantity > 0) {
        if (!l.lotCode.trim() || !l.expiryDate)
          throw new Error(`${name}: enter the lot code and expiry date.`);
        lot = { code: l.lotCode.trim(), expiryDate: l.expiryDate };
      }
      return {
        purchaseOrderLineId: l.purchaseOrderLineId,
        variantId: l.variantId,
        receivedQuantity,
        rejectedQuantity,
        condition: l.condition,
        inspectionNotes: l.inspectionNotes.trim() || null,
        unitCost,
        lot,
      };
    }),
    charges: charges.map((c, i) => {
      const amount = parseMoney(c.amount);
      if (amount === null || amount <= 0) throw new Error(`Charge ${i + 1}: enter an amount above zero.`);
      return { kind: c.kind, description: c.description.trim() || null, amount, allocation: c.allocation };
    }),
  };
}

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const key = ['goods-receipt', tenantId, id];
  const doc = useQuery({ queryKey: key, queryFn: () => api<GoodsReceipt>(`/goods-receipts/${id}`) });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = (r: GoodsReceipt, message: string) => {
    qc.setQueryData(key, r);
    void qc.invalidateQueries({ queryKey: ['goods-receipts', tenantId] });
    void qc.invalidateQueries({ queryKey: ['purchase-orders', tenantId] });
    if (r.purchaseOrderId)
      void qc.invalidateQueries({ queryKey: ['purchase-order', tenantId, r.purchaseOrderId] });
    setError(null);
    setNotice(message);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(failureMessage(e));
  };

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const r = doc.data;
  const canReceive = auth.can('procurement.receive');

  return (
    <>
      <BackLink href="/procurement/receipts">Goods receipts</BackLink>
      <PageHeader
        title={`Goods receipt ${r.number}`}
        description={`${r.supplierName} → ${r.warehouseCode}`}
        actions={<StatusBadge status={r.status} />}
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <Card>
          <Facts
            items={[
              [
                'Purchase order',
                r.purchaseOrderId ? (
                  <Link
                    key="po"
                    href={`/procurement/orders/${r.purchaseOrderId}`}
                    className="font-mono text-brand-700 hover:underline"
                  >
                    {r.purchaseOrderNumber}
                  </Link>
                ) : (
                  'None'
                ),
              ],
              [
                'Shipment',
                r.shipmentId ? (
                  <Link
                    key="sh"
                    href={`/procurement/shipments/${r.shipmentId}`}
                    className="text-brand-700 hover:underline"
                  >
                    Open shipment
                  </Link>
                ) : (
                  'None'
                ),
              ],
              ['Supplier reference', r.supplierReference ?? '—'],
              ['Posted', formatDateTime(r.postedAt)],
              ['Goods', formatMoney(r.goodsTotal, r.currency)],
              ['Charges', formatMoney(r.chargesTotal, r.currency)],
              ['Total', formatMoney(r.total, r.currency)],
            ]}
          />
          {r.note && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{r.note}</p>}
        </Card>
        {r.status === 'draft' && canReceive ? (
          <DraftEditor key={r.id} receipt={r} onSaved={apply} onError={fail} />
        ) : (
          <PostedView receipt={r} canReturn={r.status === 'posted' && canReceive} onError={fail} />
        )}
      </div>
    </>
  );
}

function DraftEditor({
  receipt: r,
  onSaved,
  onError,
}: {
  receipt: GoodsReceipt;
  onSaved: (r: GoodsReceipt, message: string) => void;
  onError: (e: unknown) => void;
}) {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const currency = r.currency;
  const [lines, setLines] = useState(() => linesFrom(r));
  const [charges, setCharges] = useState(() => chargesFrom(r));
  const [refs, setRefs] = useState({
    supplierReference: r.supplierReference ?? '',
    note: r.note ?? '',
    shipmentId: r.shipmentId ?? '',
  });
  const [idemKey, renewKey] = useIdempotencyKey();
  const prices = useSupplierPrices(r.supplierId);
  const livestock = useLivestockAccess();
  const hasLivestock = lines.some((l) => l.listingId);
  const canAddLivestock = auth.has('livestock.basic') && livestock.read;
  const listings = useListings('', 'active', canAddLivestock);
  const tanks = useTanks(r.warehouseId, hasLivestock);
  const shipments = useQuery({
    queryKey: ['shipments', tenantId, 'supplier', r.supplierId],
    queryFn: () =>
      api<{ items: ShipmentSummary[] }>('/shipments', { query: { supplierId: r.supplierId, limit: 100 } }),
  });

  const reset = (x: GoodsReceipt) => {
    setLines(linesFrom(x));
    setCharges(chargesFrom(x));
  };
  const save = useMutation({
    mutationFn: () =>
      api<GoodsReceipt>(`/goods-receipts/${r.id}`, {
        method: 'PATCH',
        body: draftBody(lines, charges, refs),
      }),
    onSuccess: (x) => {
      reset(x);
      onSaved(x, 'Saved.');
    },
    onError,
  });
  const post = useMutation({
    mutationFn: async () => {
      await api<GoodsReceipt>(`/goods-receipts/${r.id}`, {
        method: 'PATCH',
        body: draftBody(lines, charges, refs),
      });
      return api<GoodsReceipt>(`/goods-receipts/${r.id}/post`, { method: 'POST', idempotencyKey: idemKey });
    },
    onSuccess: (x) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['stock', tenantId] });
      void qc.invalidateQueries({ queryKey: ['product-stock', tenantId] });
      void qc.invalidateQueries({ queryKey: ['livestock-batches', tenantId] });
      void qc.invalidateQueries({ queryKey: ['livestock-listings', tenantId] });
      onSaved(
        x,
        x.lines.some((l) => l.listingId)
          ? 'Posted: accepted goods are in stock and live animals are in new batches.'
          : 'Posted: accepted goods are in stock.',
      );
    },
    onError,
  });
  const cancel = useMutation({
    mutationFn: () => api<GoodsReceipt>(`/goods-receipts/${r.id}/cancel`, { method: 'POST' }),
    onSuccess: (x) => onSaved(x, 'Cancelled.'),
    onError,
  });

  const setLine = (k: string, patch: Partial<LineDraft>) =>
    setLines(lines.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  const setCharge = (k: string, patch: Partial<ChargeDraft>) =>
    setCharges(charges.map((c) => (c.key === k ? { ...c, ...patch } : c)));

  return (
    <>
      <Card title="Delivery">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Supplier reference" hint="Their delivery note or invoice number">
            <Input
              value={refs.supplierReference}
              onChange={(e) => setRefs({ ...refs, supplierReference: e.target.value })}
              maxLength={80}
            />
          </Field>
          <Field label="Shipment">
            <Select
              value={refs.shipmentId}
              onChange={(e) => setRefs({ ...refs, shipmentId: e.target.value })}
            >
              <option value="">None</option>
              {shipments.data?.items
                .filter((s) => s.status !== 'cancelled' || s.id === refs.shipmentId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.number}
                    {s.reference ? ` · ${s.reference}` : ''}
                  </option>
                ))}
            </Select>
          </Field>
          <div className="sm:col-span-3">
            <Field label="Note">
              <Textarea
                value={refs.note}
                onChange={(e) => setRefs({ ...refs, note: e.target.value })}
                maxLength={1000}
                rows={2}
              />
            </Field>
          </div>
        </div>
      </Card>

      <Card
        title="Lines and inspection"
        description="Accepted goods go into stock; rejected goods are not stocked and count against the supplier."
      >
        <div className="space-y-4">
          {lines.length === 0 ? (
            <EmptyState title="No lines">Add the products that arrived.</EmptyState>
          ) : (
            lines.map((l) => (
              <fieldset key={l.key} className="space-y-3 rounded-md border border-line p-4">
                <legend className="sr-only">{l.label}</legend>
                <div className="flex flex-wrap items-start gap-3">
                  <div>
                    <div className="font-medium">
                      {l.label} {l.listingId && <Badge tone="brand">livestock</Badge>}
                    </div>
                    <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
                  </div>
                  {l.outstanding !== null && (
                    <span className="text-sm text-ink-muted">
                      Outstanding on the order: {formatQty(l.outstanding, l.stockUnit)}
                    </span>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    className="ml-auto"
                    aria-label={`Remove ${l.sku}`}
                    onClick={() => setLines(lines.filter((x) => x.key !== l.key))}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
                <div className="grid gap-3 sm:grid-cols-4">
                  <Field label={l.listingId ? 'Accepted alive (heads)' : `Accepted (${l.stockUnit})`}>
                    <Input
                      value={l.received}
                      onChange={(e) => setLine(l.key, { received: e.target.value })}
                      inputMode={l.listingId ? 'numeric' : 'decimal'}
                    />
                  </Field>
                  <Field label="Rejected">
                    <Input
                      value={l.rejected}
                      onChange={(e) => setLine(l.key, { rejected: e.target.value })}
                      inputMode={l.listingId ? 'numeric' : 'decimal'}
                      placeholder="0"
                    />
                  </Field>
                  {l.listingId && (
                    <>
                      <Field label="Dead on arrival" hint="Never stocked; a claim against the supplier.">
                        <Input
                          value={l.deadOnArrival}
                          onChange={(e) => setLine(l.key, { deadOnArrival: e.target.value })}
                          inputMode="numeric"
                          placeholder="0"
                        />
                      </Field>
                      <Field label="Tank">
                        <Select value={l.tankId} onChange={(e) => setLine(l.key, { tankId: e.target.value })}>
                          <option value="">No tank yet</option>
                          {tanks.data?.items.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.code} · {t.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    </>
                  )}
                  <Field label="Condition">
                    <Select
                      value={l.condition}
                      onChange={(e) => setLine(l.key, { condition: e.target.value as Condition })}
                    >
                      <option value="good">Good</option>
                      <option value="damaged">Damaged</option>
                      <option value="mixed">Mixed</option>
                    </Select>
                  </Field>
                  <Field label={l.listingId ? `Cost per head (${currency})` : `Unit cost (${currency})`}>
                    <Input
                      value={l.unitCost}
                      onChange={(e) => setLine(l.key, { unitCost: e.target.value })}
                      inputMode="decimal"
                      required
                    />
                  </Field>
                  {l.trackExpiry && !l.listingId && (
                    <>
                      <Field label="Lot code">
                        <Input
                          value={l.lotCode}
                          onChange={(e) => setLine(l.key, { lotCode: e.target.value })}
                          maxLength={40}
                        />
                      </Field>
                      <Field label="Expiry date">
                        <Input
                          type="date"
                          value={l.expiryDate}
                          onChange={(e) => setLine(l.key, { expiryDate: e.target.value })}
                        />
                      </Field>
                    </>
                  )}
                  <div className={l.trackExpiry && !l.listingId ? 'sm:col-span-2' : 'sm:col-span-4'}>
                    <Field label="Inspection notes">
                      <Input
                        value={l.inspectionNotes}
                        onChange={(e) => setLine(l.key, { inspectionNotes: e.target.value })}
                        maxLength={1000}
                      />
                    </Field>
                  </div>
                </div>
              </fieldset>
            ))
          )}
          <VariantPicker
            label="Add a product that arrived"
            onPick={(v) => {
              const price = prices.data?.items.find((p) => p.variantId === v.variantId);
              setLines([
                ...lines,
                {
                  key: crypto.randomUUID(),
                  purchaseOrderLineId: null,
                  variantId: v.variantId,
                  listingId: null,
                  label: variantLabel(v),
                  sku: v.sku,
                  stockUnit: v.stockUnit,
                  trackExpiry: v.trackExpiry,
                  outstanding: null,
                  received: '',
                  rejected: '',
                  condition: 'good',
                  inspectionNotes: '',
                  unitCost: price ? moneyInput(price.unitCost) : '',
                  lotCode: '',
                  expiryDate: '',
                  deadOnArrival: '',
                  tankId: '',
                },
              ]);
            }}
          />
          {canAddLivestock && (
            <div className="max-w-md">
              <Field label="Add livestock that arrived">
                <Select
                  value=""
                  onChange={(e) => {
                    const x = listings.data?.items.find((li) => li.id === e.target.value);
                    if (!x) return;
                    setLines([
                      ...lines,
                      {
                        key: crypto.randomUUID(),
                        purchaseOrderLineId: null,
                        variantId: null,
                        listingId: x.id,
                        label: x.name,
                        sku: x.code,
                        stockUnit: 'heads',
                        trackExpiry: false,
                        outstanding: null,
                        received: '',
                        rejected: '',
                        condition: 'good',
                        inspectionNotes: '',
                        unitCost: '',
                        lotCode: '',
                        expiryDate: '',
                        deadOnArrival: '',
                        tankId: '',
                      },
                    ]);
                  }}
                >
                  <option value="">Choose a listing…</option>
                  {listings.data?.items.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.code} · {x.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
        </div>
      </Card>

      <Card
        title="Landed costs"
        description="Freight, duties and other charges are spread over the accepted goods when the receipt is posted."
        actions={
          <Button
            type="button"
            variant="secondary"
            disabled={charges.length >= 20}
            onClick={() =>
              setCharges([
                ...charges,
                {
                  key: crypto.randomUUID(),
                  kind: 'freight',
                  description: '',
                  amount: '',
                  allocation: 'value',
                },
              ])
            }
          >
            <Plus className="size-4" aria-hidden /> Add charge
          </Button>
        }
      >
        {charges.length === 0 ? (
          <p className="text-sm text-ink-muted">No charges.</p>
        ) : (
          <Table head={['Kind', 'Description', `Amount (${currency})`, 'Spread by', 'Remove']}>
            {charges.map((c) => (
              <tr key={c.key}>
                <Td>
                  <Select
                    aria-label="Charge kind"
                    value={c.kind}
                    onChange={(e) => setCharge(c.key, { kind: e.target.value as ChargeKind })}
                    className="w-36"
                  >
                    {CHARGE_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {humanize(k)}
                      </option>
                    ))}
                  </Select>
                </Td>
                <Td>
                  <Input
                    aria-label="Charge description"
                    value={c.description}
                    onChange={(e) => setCharge(c.key, { description: e.target.value })}
                    maxLength={200}
                  />
                </Td>
                <Td>
                  <Input
                    aria-label="Charge amount"
                    value={c.amount}
                    onChange={(e) => setCharge(c.key, { amount: e.target.value })}
                    inputMode="decimal"
                    className="w-32"
                    required
                  />
                </Td>
                <Td>
                  <Select
                    aria-label="Spread by"
                    value={c.allocation}
                    onChange={(e) => setCharge(c.key, { allocation: e.target.value as 'value' | 'quantity' })}
                    className="w-32"
                  >
                    <option value="value">Value</option>
                    <option value="quantity">Quantity</option>
                  </Select>
                </Td>
                <Td>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="Remove charge"
                    onClick={() => setCharges(charges.filter((x) => x.key !== c.key))}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" busy={save.isPending} onClick={() => save.mutate()}>
          Save draft
        </Button>
        <Button
          busy={post.isPending}
          onClick={() => {
            if (
              confirm(
                'Post this receipt? Accepted goods go into stock and the receipt can no longer be changed.',
              )
            )
              post.mutate();
          }}
        >
          Post receipt
        </Button>
        <Button
          variant="danger"
          busy={cancel.isPending}
          onClick={() => {
            if (confirm('Cancel this draft receipt?')) cancel.mutate();
          }}
        >
          Cancel receipt
        </Button>
      </div>
    </>
  );
}

function PostedView({
  receipt: r,
  canReturn,
  onError,
}: {
  receipt: GoodsReceipt;
  canReturn: boolean;
  onError: (e: unknown) => void;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const [returning, setReturning] = useState(false);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [idemKey] = useIdempotencyKey();
  // Live animals are refused at inspection or recorded dead on arrival, never returned later.
  const returnable = (l: GoodsReceipt['lines'][number]) =>
    l.listingId ? 0 : Math.round((l.receivedQuantity - l.returnedQuantity) * 1000) / 1000;
  const hasLivestock = r.lines.some((l) => l.listingId);

  const createReturn = useMutation({
    mutationFn: () => {
      const lines: { goodsReceiptLineId: string; quantity: number }[] = [];
      for (const l of r.lines) {
        const text = (qty[l.id] ?? '').trim();
        if (!text) continue;
        const q = parseQty(text);
        if (q === null) throw new Error(`${l.sku}: enter a quantity such as 2 or 0.5.`);
        if (q === 0) continue;
        if (q > returnable(l))
          throw new Error(`${l.sku}: at most ${formatQty(returnable(l))} can be returned.`);
        lines.push({ goodsReceiptLineId: l.id, quantity: q });
      }
      if (lines.length === 0) throw new Error('Enter a quantity to return on at least one line.');
      return api<PurchaseReturn>('/purchase-returns', {
        method: 'POST',
        body: { goodsReceiptId: r.id, reason: reason.trim(), note: note.trim() || null, lines },
        idempotencyKey: idemKey,
      });
    },
    onSuccess: (ret) => {
      void qc.invalidateQueries({ queryKey: ['stock', tenantId] });
      router.push(`/procurement/returns/${ret.id}`);
    },
    onError,
  });

  return (
    <Card
      title="Lines"
      actions={
        canReturn &&
        !returning &&
        r.lines.some((l) => returnable(l) > 0) && (
          <Button variant="secondary" onClick={() => setReturning(true)}>
            Return to supplier
          </Button>
        )
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          createReturn.mutate();
        }}
      >
        <Table
          head={[
            'Product',
            'Accepted',
            'Rejected',
            ...(hasLivestock ? ['Dead on arrival', 'Tank', 'Batch'] : []),
            'Inspection',
            'Lot',
            'Unit cost',
            'Landed cost',
            'Total cost',
            'Returned',
            ...(returning ? ['Return now'] : []),
          ]}
        >
          {r.lines.map((l) => (
            <tr key={l.id}>
              <Td>
                <div className="font-medium">
                  {variantLabel(l)} {l.listingId && <Badge tone="brand">livestock</Badge>}
                </div>
                <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
              </Td>
              <Td>{formatQty(l.receivedQuantity, l.stockUnit)}</Td>
              <Td className={l.rejectedQuantity > 0 ? 'text-danger' : undefined}>
                {formatQty(l.rejectedQuantity)}
              </Td>
              {hasLivestock && (
                <>
                  <Td className={l.deadOnArrival > 0 ? 'text-danger' : undefined}>
                    {l.listingId ? l.deadOnArrival : '—'}
                  </Td>
                  <Td className="font-mono text-xs">{l.listingId ? (l.tankCode ?? 'No tank') : '—'}</Td>
                  <Td>
                    {l.batchId ? (
                      <Link
                        href={`/livestock/batches/${l.batchId}`}
                        className="font-mono text-xs text-brand-700 hover:underline"
                      >
                        {l.batchNumber}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </Td>
                </>
              )}
              <Td className="text-xs">
                {humanize(l.condition)}
                {l.inspectionNotes && <div className="text-ink-muted">{l.inspectionNotes}</div>}
              </Td>
              <Td className="text-xs">
                {l.lotCode ? `${l.lotCode} · exp. ${formatDate(l.expiryDate)}` : '—'}
              </Td>
              <Td className="whitespace-nowrap">{formatMoney(l.unitCost, r.currency)}</Td>
              <Td className="whitespace-nowrap">{formatMoney(l.landedCost, r.currency)}</Td>
              <Td className="whitespace-nowrap">{formatMoney(l.totalCost, r.currency)}</Td>
              <Td>{formatQty(l.returnedQuantity)}</Td>
              {returning && (
                <Td>
                  {returnable(l) > 0 ? (
                    <Input
                      aria-label={`Quantity of ${l.sku} to return`}
                      value={qty[l.id] ?? ''}
                      onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })}
                      inputMode="decimal"
                      placeholder={`max ${formatQty(returnable(l))}`}
                      className="w-28"
                    />
                  ) : (
                    <span className="text-ink-faint">—</span>
                  )}
                </Td>
              )}
            </tr>
          ))}
        </Table>
        {r.charges.length > 0 && (
          <div>
            <h3 className="text-xs font-medium uppercase tracking-wide text-ink-muted">
              Landed-cost charges
            </h3>
            <ul className="mt-1 space-y-0.5 text-sm">
              {r.charges.map((c) => (
                <li key={c.id}>
                  {humanize(c.kind)}
                  {c.description && ` (${c.description})`}: {formatMoney(c.amount, r.currency)}, spread by{' '}
                  {c.allocation}
                </li>
              ))}
            </ul>
          </div>
        )}
        {returning && (
          <div className="space-y-3 rounded-md border border-line p-4">
            <p className="text-sm text-ink-muted">
              Returned goods leave stock now, at average cost; the supplier owes the receipt cost back.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Reason">
                <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required />
              </Field>
              <Field label="Note">
                <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
              </Field>
            </div>
            <div className="flex gap-2">
              <Button type="submit" busy={createReturn.isPending}>
                Record return
              </Button>
              <Button type="button" variant="secondary" onClick={() => setReturning(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </form>
    </Card>
  );
}
