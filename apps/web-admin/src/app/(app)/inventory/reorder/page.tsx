'use client';

import type { PurchaseOrder, ReorderSuggestion } from '@abos/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney, formatQty } from '@/lib/format';
import { useWarehouses } from '@/lib/queries';

interface Group {
  key: string;
  supplier: ReorderSuggestion['supplier'];
  warehouseId: string;
  warehouseCode: string;
  items: ReorderSuggestion[];
}

/** One purchase order goes to one supplier for one warehouse, so suggestions group that way. */
function groupSuggestions(items: ReorderSuggestion[]): Group[] {
  const groups = new Map<string, Group>();
  for (const s of items) {
    const key = `${s.supplier?.id ?? 'none'}:${s.warehouseId}`;
    const g = groups.get(key) ?? {
      key,
      supplier: s.supplier,
      warehouseId: s.warehouseId,
      warehouseCode: s.warehouseCode,
      items: [],
    };
    g.items.push(s);
    groups.set(key, g);
  }
  // Suggestions without a supplier last.
  return [...groups.values()].sort(
    (a, b) =>
      Number(a.supplier === null) - Number(b.supplier === null) ||
      (a.supplier?.name ?? '').localeCompare(b.supplier?.name ?? '') ||
      a.warehouseCode.localeCompare(b.warehouseCode),
  );
}

export default function ReorderPage() {
  const auth = useAuth();
  const router = useRouter();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const canOrder = auth.has('procurement') && auth.can('procurement.manage');

  const suggestions = useQuery({
    queryKey: ['reorder', tenantId, warehouseId],
    queryFn: () =>
      api<{ items: ReorderSuggestion[] }>('/inventory/reorder-suggestions', {
        query: { warehouseId: warehouseId || undefined },
      }),
  });

  const createPo = useMutation({
    mutationFn: (g: Group) => {
      if (!g.supplier) throw new Error('Choose a supplier first.');
      return api<PurchaseOrder>('/purchase-orders', {
        method: 'POST',
        body: {
          supplierId: g.supplier.id,
          warehouseId: g.warehouseId,
          lines: g.items.map((s) => ({
            variantId: s.variantId,
            quantity: s.suggestedQuantity,
            unitCost: s.supplier?.unitCost,
          })),
        },
      });
    },
    onSuccess: (po) => router.push(`/procurement/orders/${po.id}`),
    onError: (e) => setError(failureMessage(e)),
  });

  const groups = groupSuggestions(suggestions.data?.items ?? []);

  return (
    <>
      <PageHeader
        title="Reorder suggestions"
        description="Products at or below their reorder level, less what is already on order, grouped by preferred supplier."
        actions={
          <Select
            aria-label="Warehouse"
            value={warehouseId}
            onChange={(e) => setWarehouseId(e.target.value)}
            className="w-60"
          >
            <option value="">All warehouses</option>
            {warehouses.data?.items.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} · {w.name}
              </option>
            ))}
          </Select>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {suggestions.isError ? (
          <Alert>{errorMessage(suggestions.error)}</Alert>
        ) : suggestions.isLoading ? (
          <Loading />
        ) : groups.length === 0 ? (
          <EmptyState title="Nothing needs reordering">
            Set reorder levels on the Stock page to get suggestions here.
          </EmptyState>
        ) : (
          groups.map((g) => {
            const total = g.items.reduce(
              (a, s) => a + Math.round((s.supplier?.unitCost ?? 0) * s.suggestedQuantity),
              0,
            );
            return (
              <Card
                key={g.key}
                title={g.supplier ? g.supplier.name : 'No preferred supplier'}
                description={`For ${g.warehouseCode}${g.supplier ? ` · about ${formatMoney(total, currency)}` : ''}`}
                actions={
                  canOrder &&
                  g.supplier && (
                    <Button
                      busy={createPo.isPending && createPo.variables?.key === g.key}
                      onClick={() => {
                        setError(null);
                        createPo.mutate(g);
                      }}
                    >
                      Create purchase order
                    </Button>
                  )
                }
              >
                {!g.supplier && (
                  <p className="mb-3 text-sm text-ink-muted">
                    Mark a supplier as preferred for these products on the{' '}
                    <Link href="/suppliers" className="text-brand-700 hover:underline">
                      supplier&apos;s page
                    </Link>{' '}
                    to order them from here.
                  </p>
                )}
                <Table head={['Product', 'On hand', 'On order', 'Reorder at', 'Suggested', 'Unit cost']}>
                  {g.items.map((s) => (
                    <tr key={`${s.variantId}:${s.warehouseId}`}>
                      <Td>
                        <div className="font-medium">
                          {s.productName}
                          {s.variantName && ` · ${s.variantName}`}
                        </div>
                        <div className="font-mono text-xs text-ink-muted">
                          {s.sku}
                          {s.supplier?.supplierSku && ` · supplier ${s.supplier.supplierSku}`}
                        </div>
                      </Td>
                      <Td>{formatQty(s.onHand, s.stockUnit)}</Td>
                      <Td>{formatQty(s.onOrder)}</Td>
                      <Td>{formatQty(s.reorderLevel)}</Td>
                      <Td className="font-medium">{formatQty(s.suggestedQuantity)}</Td>
                      <Td className="whitespace-nowrap">{formatMoney(s.supplier?.unitCost, currency)}</Td>
                    </tr>
                  ))}
                </Table>
              </Card>
            );
          })
        )}
      </div>
    </>
  );
}
