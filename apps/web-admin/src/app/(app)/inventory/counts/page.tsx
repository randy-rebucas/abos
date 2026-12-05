'use client';

import type { StockCountSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useWarehouses } from '@/lib/queries';

export default function CountsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [status, setStatus] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['counts', tenantId, warehouseId, status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: StockCountSummary[]; nextCursor: string | null }>('/inventory/counts', {
        query: {
          warehouseId: warehouseId || undefined,
          status: status || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader
        title="Stock counts"
        description="Count what is on the shelf; posting records the differences as stock movements."
        actions={
          auth.can('inventory.adjust') && (
            <Link href="/inventory/counts/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New count
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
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
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-40"
          >
            <option value="">Any status</option>
            <option value="open">Open</option>
            <option value="posted">Posted</option>
            <option value="cancelled">Cancelled</option>
          </Select>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No stock counts" />
        ) : (
          <>
            <Table head={['Number', 'Started', 'Warehouse', 'Scope', 'Counted', 'Difference', 'Status']}>
              {items.map((c) => (
                <tr key={c.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/inventory/counts/${c.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {c.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(c.createdAt)}</Td>
                  <Td className="font-mono text-xs">{c.warehouseCode}</Td>
                  <Td>{c.scope}</Td>
                  <Td>
                    {c.countedLines} of {c.lineCount}
                  </Td>
                  <Td className="whitespace-nowrap">{formatMoney(c.differenceValue, c.currency)}</Td>
                  <Td>
                    <StatusBadge status={c.status} />
                  </Td>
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
