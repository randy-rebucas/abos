'use client';

import type { Valuation } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/format';
import { useWarehouses } from '@/lib/queries';

export default function ValuationPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const valuation = useQuery({
    queryKey: ['valuation', tenantId, warehouseId],
    queryFn: () =>
      api<Valuation>('/inventory/valuation', { query: { warehouseId: warehouseId || undefined } }),
  });

  return (
    <>
      <PageHeader
        title="Stock valuation"
        description="What stock on hand is worth at weighted average cost."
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
      {valuation.isError ? (
        <Alert>{errorMessage(valuation.error)}</Alert>
      ) : valuation.isLoading || !valuation.data ? (
        <Loading />
      ) : (
        <ValuationView v={valuation.data} />
      )}
    </>
  );
}

function ValuationView({ v }: { v: Valuation }) {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-line bg-surface p-5">
          <p className="text-sm text-ink-muted">Stock on hand</p>
          <p className="mt-1 text-2xl font-semibold">{formatMoney(v.totalValue, v.currency)}</p>
        </div>
        <div className="rounded-lg border border-line bg-surface p-5">
          <p className="text-sm text-ink-muted">In transit between warehouses</p>
          <p className="mt-1 text-2xl font-semibold">{formatMoney(v.inTransitValue, v.currency)}</p>
        </div>
      </div>
      <Card title="By warehouse">
        {v.warehouses.length === 0 ? (
          <EmptyState title="No stock on hand" />
        ) : (
          <Table head={['Warehouse', 'Variants in stock', 'Value']}>
            {v.warehouses.map((w) => (
              <tr key={w.warehouseId}>
                <Td>
                  <span className="font-mono text-xs">{w.code}</span> {w.name}
                </Td>
                <Td>{w.variantsInStock}</Td>
                <Td className="whitespace-nowrap">{formatMoney(w.value, v.currency)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card title="By category">
        {v.categories.length === 0 ? (
          <EmptyState title="No stock on hand" />
        ) : (
          <Table head={['Category', 'Value']}>
            {v.categories.map((c) => (
              <tr key={c.categoryId ?? 'none'}>
                <Td>{c.name}</Td>
                <Td className="whitespace-nowrap">{formatMoney(c.value, v.currency)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
