'use client';

import type { LotStock } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatQty } from '@/lib/format';
import { useWarehouses } from '@/lib/queries';

export default function ExpiryPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [days, setDays] = useState('60');
  const withinDays = Math.min(3650, Math.max(0, Number.parseInt(days, 10) || 0));

  const lots = useQuery({
    queryKey: ['lots', tenantId, warehouseId, withinDays],
    queryFn: () =>
      api<{ items: LotStock[] }>('/inventory/lots', {
        query: { warehouseId: warehouseId || undefined, withinDays },
      }),
  });
  const items = lots.data?.items ?? [];

  return (
    <>
      <PageHeader
        title="Expiring stock"
        description="Lots of expiry-tracked products that expire soon, and lots already expired that are still on hand."
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-[240px_160px]">
          <Field label="Warehouse">
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">All warehouses</option>
              {warehouses.data?.items.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} · {w.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Within days">
            <Input type="number" min={0} max={3650} value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
        </div>
        {lots.isError ? (
          <Alert>{errorMessage(lots.error)}</Alert>
        ) : lots.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title={`Nothing expires within ${withinDays} days`} />
        ) : (
          <Table head={['Product', 'Lot', 'Warehouse', 'On hand', 'Expires', 'Status']}>
            {items.map((l) => (
              <tr
                key={`${l.lotId}:${l.warehouseId}`}
                className={l.daysToExpiry < 0 ? 'bg-danger-soft' : undefined}
              >
                <Td>
                  <div className="font-medium">{l.productName}</div>
                  <div className="text-xs text-ink-muted">
                    <span className="font-mono">{l.sku}</span>
                    {l.variantName && ` · ${l.variantName}`}
                  </div>
                </Td>
                <Td className="font-mono text-xs">{l.code}</Td>
                <Td className="font-mono text-xs">{l.warehouseCode}</Td>
                <Td>{formatQty(l.onHand)}</Td>
                <Td className="whitespace-nowrap">{formatDate(l.expiryDate)}</Td>
                <Td className="whitespace-nowrap">
                  {l.daysToExpiry < 0 ? (
                    <Badge tone="danger">expired {-l.daysToExpiry} d ago</Badge>
                  ) : l.daysToExpiry === 0 ? (
                    <Badge tone="danger">expires today</Badge>
                  ) : (
                    <Badge tone={l.daysToExpiry <= 14 ? 'warn' : 'neutral'}>in {l.daysToExpiry} d</Badge>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
