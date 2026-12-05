'use client';

import type { TransferSummary } from '@abos/contracts';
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

const STATUSES = ['draft', 'in_transit', 'received', 'cancelled'] as const;

export default function TransfersPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [status, setStatus] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['transfers', tenantId, warehouseId, status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: TransferSummary[]; nextCursor: string | null }>('/inventory/transfers', {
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
        title="Stock transfers"
        description="Moving stock between warehouses: drafted, dispatched (in transit), then received."
        actions={
          auth.can('inventory.transfer') && (
            <Link href="/inventory/transfers/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New transfer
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
            className="w-44"
          >
            <option value="">Any status</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s.replace('_', ' ')}
              </option>
            ))}
          </Select>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No transfers" />
        ) : (
          <>
            <Table head={['Number', 'Created', 'From', 'To', 'Lines', 'Value', 'Status']}>
              {items.map((t) => (
                <tr key={t.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/inventory/transfers/${t.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {t.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(t.createdAt)}</Td>
                  <Td className="font-mono text-xs">{t.fromWarehouseCode}</Td>
                  <Td className="font-mono text-xs">{t.toWarehouseCode}</Td>
                  <Td>{t.lineCount}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(t.value, t.currency)}</Td>
                  <Td>
                    <StatusBadge status={t.status} />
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
