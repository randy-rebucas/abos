'use client';

import type { Supplier, SupplierPerformance, SupplierProduct } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { SupplierPayablesCard } from '@/components/supplier-payables';
import {
  SupplierForm,
  type SupplierFormValues,
  supplierBody,
  supplierFormValues,
} from '@/components/supplier-form';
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
} from '@/components/ui';
import { type PickedVariant, VariantPicker, variantLabel } from '@/components/variant-picker';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  formatDate,
  formatMoney,
  formatPercent,
  formatQty,
  moneyInput,
  parseMoney,
  parseQty,
  qtyInput,
} from '@/lib/format';

export default function SupplierPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const key = ['supplier', tenantId, id];
  const supplier = useQuery({ queryKey: key, queryFn: () => api<Supplier>(`/suppliers/${id}`) });
  const canManage = auth.can('suppliers.manage');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = (s: Supplier, message: string) => {
    qc.setQueryData(key, s);
    void qc.invalidateQueries({ queryKey: ['suppliers', tenantId] });
    setError(null);
    setNotice(message);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(failureMessage(e));
  };
  const save = useMutation({
    mutationFn: (v: SupplierFormValues) =>
      api<Supplier>(`/suppliers/${id}`, { method: 'PATCH', body: supplierBody(v, false) }),
    onSuccess: (s) => apply(s, 'Saved.'),
    onError: fail,
  });
  const archive = useMutation({
    mutationFn: (status: 'active' | 'archived') =>
      api<Supplier>(`/suppliers/${id}`, { method: 'PATCH', body: { status } }),
    onSuccess: (s) => apply(s, s.status === 'archived' ? 'Archived.' : 'Restored.'),
    onError: fail,
  });

  if (supplier.isLoading) return <Loading />;
  if (supplier.isError || !supplier.data) return <Alert>{errorMessage(supplier.error)}</Alert>;
  const s = supplier.data;

  return (
    <>
      <BackLink href="/suppliers">Suppliers</BackLink>
      <PageHeader
        title={s.name}
        description={s.code}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={s.status} />
            {canManage && (
              <Button
                variant="secondary"
                busy={archive.isPending}
                onClick={() => archive.mutate(s.status === 'active' ? 'archived' : 'active')}
              >
                {s.status === 'active' ? 'Archive' : 'Restore'}
              </Button>
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {auth.has('finance') && <SupplierPayablesCard supplierId={s.id} />}
        <PerformanceCard supplierId={s.id} />
        <PricesCard supplierId={s.id} canManage={canManage} onError={fail} onNotice={setNotice} />
        <Card title="Details">
          <SupplierForm
            key={s.updatedAt}
            initial={supplierFormValues(s)}
            withCode={false}
            disabled={!canManage}
            onSubmit={(v) => save.mutate(v)}
          >
            {canManage && (
              <Button type="submit" busy={save.isPending}>
                Save details
              </Button>
            )}
          </SupplierForm>
        </Card>
      </div>
    </>
  );
}

function PerformanceCard({ supplierId }: { supplierId: string }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const [days, setDays] = useState(90);
  const perf = useQuery({
    queryKey: ['supplier-performance', tenantId, supplierId, days],
    queryFn: () => api<SupplierPerformance>(`/suppliers/${supplierId}/performance`, { query: { days } }),
  });
  const p = perf.data;
  return (
    <Card
      title="Performance"
      actions={
        <Select
          aria-label="Period"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="w-40"
        >
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
          <option value={180}>Last 180 days</option>
          <option value={365}>Last year</option>
        </Select>
      }
    >
      {perf.isError ? (
        <Alert>{errorMessage(perf.error)}</Alert>
      ) : !p ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          <Facts
            items={[
              ['On time', formatPercent(p.onTimeRate)],
              ['Fill rate', formatPercent(p.fillRate)],
              ['Rejected at inspection', formatPercent(p.rejectRate)],
              ['Returned', formatPercent(p.returnRate)],
              ...(p.deadOnArrival > 0 || p.deadOnArrivalRate !== null
                ? ([
                    [
                      'Dead on arrival',
                      `${p.deadOnArrival} head${p.deadOnArrival === 1 ? '' : 's'} · ${formatPercent(p.deadOnArrivalRate)}`,
                    ],
                    ['Dead on arrival value', formatMoney(p.deadOnArrivalValue, p.currency)],
                  ] as [string, string][])
                : []),
              [
                'Average lead time',
                p.averageLeadTimeDays === null ? '—' : `${p.averageLeadTimeDays.toFixed(1)} days`,
              ],
              ['Purchased', formatMoney(p.purchasedValue, p.currency)],
              ['Orders · receipts', `${p.purchaseOrders} · ${p.receipts}`],
              ['Last receipt', formatDate(p.lastReceiptAt)],
            ]}
          />
          <p className="text-xs text-ink-muted">
            Rates show — until there are orders or receipts to measure them on.
          </p>
        </div>
      )}
    </Card>
  );
}

interface PriceRow {
  variant: { variantId: string; label: string; sku: string };
  supplierSku: string;
  unitCost: string;
  minOrderQuantity: string;
  leadTimeDays: string;
  preferred: boolean;
}

function rowFrom(p: SupplierProduct): PriceRow {
  return {
    variant: { variantId: p.variantId, label: variantLabel(p), sku: p.sku },
    supplierSku: p.supplierSku ?? '',
    unitCost: moneyInput(p.unitCost),
    minOrderQuantity: qtyInput(p.minOrderQuantity),
    leadTimeDays: p.leadTimeDays === null ? '' : String(p.leadTimeDays),
    preferred: p.preferred,
  };
}

function rowBody(r: PriceRow) {
  const unitCost = parseMoney(r.unitCost);
  if (unitCost === null) throw new Error(`${r.variant.sku}: enter a unit cost such as 120.50.`);
  let minOrderQuantity: number | null = null;
  if (r.minOrderQuantity.trim()) {
    minOrderQuantity = parseQty(r.minOrderQuantity);
    if (minOrderQuantity === null || minOrderQuantity <= 0)
      throw new Error(`${r.variant.sku}: enter a minimum order above zero, or leave it empty.`);
  }
  let leadTimeDays: number | null = null;
  if (r.leadTimeDays.trim()) {
    leadTimeDays = Number(r.leadTimeDays);
    if (!Number.isInteger(leadTimeDays) || leadTimeDays < 0 || leadTimeDays > 365)
      throw new Error(`${r.variant.sku}: lead time is whole days from 0 to 365.`);
  }
  return {
    variantId: r.variant.variantId,
    supplierSku: r.supplierSku.trim() || null,
    unitCost,
    minOrderQuantity,
    leadTimeDays,
    preferred: r.preferred,
  };
}

function PricesCard({
  supplierId,
  canManage,
  onError,
  onNotice,
}: {
  supplierId: string;
  canManage: boolean;
  onError: (e: unknown) => void;
  onNotice: (m: string | null) => void;
}) {
  const qc = useQueryClient();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const key = ['supplier-products', tenantId, supplierId];
  const prices = useQuery({
    queryKey: key,
    queryFn: () => api<{ items: SupplierProduct[] }>(`/suppliers/${supplierId}/products`),
  });
  const [editing, setEditing] = useState<PriceRow | null>(null);
  const [isNew, setIsNew] = useState(false);

  const refresh = async (message: string) => {
    await qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['supplier', tenantId, supplierId] });
    void qc.invalidateQueries({ queryKey: ['reorder', tenantId] });
    onNotice(message);
  };
  const save = useMutation({
    mutationFn: (r: PriceRow) =>
      api<SupplierProduct>(`/suppliers/${supplierId}/products`, { method: 'POST', body: rowBody(r) }),
    onSuccess: async () => {
      setEditing(null);
      await refresh('Price saved.');
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (variantId: string) =>
      api<void>(`/suppliers/${supplierId}/products/${variantId}`, { method: 'DELETE' }),
    onSuccess: () => refresh('Price removed.'),
    onError,
  });

  const startNew = (v: PickedVariant) => {
    setIsNew(true);
    setEditing({
      variant: { variantId: v.variantId, label: variantLabel(v), sku: v.sku },
      supplierSku: '',
      unitCost: '',
      minOrderQuantity: '',
      leadTimeDays: '',
      preferred: false,
    });
  };
  const items = prices.data?.items ?? [];

  return (
    <Card title="Prices" description="What this supplier charges for your products, excluding VAT.">
      <div className="space-y-4">
        {prices.isError ? (
          <Alert>{errorMessage(prices.error)}</Alert>
        ) : prices.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No prices recorded" />
        ) : (
          <Table
            head={[
              'Product',
              'Supplier SKU',
              'Unit cost',
              'Last received',
              'Min. order',
              'Lead time',
              'Actions',
            ]}
          >
            {items.map((p) => (
              <tr key={p.id}>
                <Td>
                  <div className="font-medium">
                    {variantLabel(p)}{' '}
                    {p.preferred && <span className="text-xs text-brand-700">(preferred)</span>}
                  </div>
                  <div className="font-mono text-xs text-ink-muted">{p.sku}</div>
                </Td>
                <Td className="font-mono text-xs">{p.supplierSku ?? '—'}</Td>
                <Td className="whitespace-nowrap">{formatMoney(p.unitCost, currency)}</Td>
                <Td className="whitespace-nowrap">
                  {formatMoney(p.lastReceivedCost, currency)}
                  {p.lastReceivedAt && (
                    <div className="text-xs text-ink-muted">{formatDate(p.lastReceivedAt)}</div>
                  )}
                </Td>
                <Td>{formatQty(p.minOrderQuantity)}</Td>
                <Td>{p.leadTimeDays === null ? '—' : `${p.leadTimeDays} d`}</Td>
                <Td className="whitespace-nowrap">
                  {canManage && (
                    <>
                      <Button
                        variant="ghost"
                        className="px-2 py-1"
                        onClick={() => {
                          setIsNew(false);
                          setEditing(rowFrom(p));
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        className="px-2 py-1"
                        aria-label={`Remove price for ${p.sku}`}
                        onClick={() => {
                          if (confirm(`Remove this supplier's price for ${p.sku}?`))
                            remove.mutate(p.variantId);
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
        {canManage &&
          (editing ? (
            <form
              className="space-y-3 rounded-md border border-line p-4"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(editing);
              }}
            >
              <p className="text-sm font-medium">
                {isNew ? 'New price for' : 'Edit price for'} {editing.variant.label}{' '}
                <span className="font-mono text-xs text-ink-muted">{editing.variant.sku}</span>
              </p>
              <div className="grid gap-3 sm:grid-cols-4">
                <Field label="Unit cost">
                  <Input
                    value={editing.unitCost}
                    onChange={(e) => setEditing({ ...editing, unitCost: e.target.value })}
                    inputMode="decimal"
                    placeholder="0.00"
                    required
                  />
                </Field>
                <Field label="Supplier SKU">
                  <Input
                    value={editing.supplierSku}
                    onChange={(e) => setEditing({ ...editing, supplierSku: e.target.value })}
                    maxLength={60}
                  />
                </Field>
                <Field label="Minimum order">
                  <Input
                    value={editing.minOrderQuantity}
                    onChange={(e) => setEditing({ ...editing, minOrderQuantity: e.target.value })}
                    inputMode="decimal"
                  />
                </Field>
                <Field label="Lead time (days)">
                  <Input
                    type="number"
                    min={0}
                    max={365}
                    value={editing.leadTimeDays}
                    onChange={(e) => setEditing({ ...editing, leadTimeDays: e.target.value })}
                  />
                </Field>
              </div>
              <Checkbox
                label="Preferred supplier for this product"
                description="Reorder suggestions order it from here. A product has one preferred supplier."
                checked={editing.preferred}
                onChange={(e) => setEditing({ ...editing, preferred: e.target.checked })}
              />
              <div className="flex gap-2">
                <Button type="submit" busy={save.isPending}>
                  Save price
                </Button>
                <Button type="button" variant="secondary" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <VariantPicker
              label="Add a price for a product"
              excludeIds={items.map((p) => p.variantId)}
              onPick={startNew}
            />
          ))}
      </div>
    </Card>
  );
}
