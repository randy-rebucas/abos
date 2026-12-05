'use client';

import { ADJUSTMENT_REASONS, type AdjustmentSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useWarehouses } from '@/lib/queries';

export default function AdjustmentsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['adjustments', tenantId, warehouseId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: AdjustmentSummary[]; nextCursor: string | null }>('/inventory/adjustments', {
        query: { warehouseId: warehouseId || undefined, cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader
        title="Stock adjustments"
        description="Opening stock, damage, loss and corrections. A posted adjustment is final; correct it with another."
        actions={
          auth.can('inventory.adjust') && (
            <Link href="/inventory/adjustments/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New adjustment
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <Select
          aria-label="Warehouse"
          value={warehouseId}
          onChange={(e) => setWarehouseId(e.target.value)}
          className="mb-4 w-60"
        >
          <option value="">All warehouses</option>
          {warehouses.data?.items.map((w) => (
            <option key={w.id} value={w.id}>
              {w.code} · {w.name}
            </option>
          ))}
        </Select>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No adjustments yet" />
        ) : (
          <>
            <Table head={['Number', 'Date', 'Warehouse', 'Reason', 'Lines', 'Value', 'By']}>
              {items.map((a) => (
                <tr key={a.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/inventory/adjustments/${a.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {a.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(a.createdAt)}</Td>
                  <Td className="font-mono text-xs">{a.warehouseCode}</Td>
                  <Td>{ADJUSTMENT_REASONS[a.reason].label}</Td>
                  <Td>{a.lineCount}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(a.totalValue, a.currency)}</Td>
                  <Td className="text-xs">{a.createdByName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
            {list.hasNextPage && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  onClick={() => list.fetchNextPage()}
                  busy={list.isFetchingNextPage}
                >
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
