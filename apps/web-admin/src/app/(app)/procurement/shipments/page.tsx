'use client';

import type { ShipmentSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';
import { useSuppliers } from '@/lib/queries';

export default function ShipmentsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const suppliers = useSuppliers();
  const [status, setStatus] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['shipments', tenantId, status, supplierId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: ShipmentSummary[]; nextCursor: string | null }>('/shipments', {
        query: {
          status: status || undefined,
          supplierId: supplierId || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const canEdit = auth.can('procurement.manage') || auth.can('procurement.receive');

  return (
    <>
      <PageHeader
        title="Inbound shipments"
        description="Deliveries on their way, with tracking references and import documents."
        actions={
          canEdit && (
            <Link href="/procurement/shipments/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New shipment
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
          <Select
            aria-label="Supplier"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
            className="w-60"
          >
            <option value="">All suppliers</option>
            {suppliers.data?.items.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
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
            <option value="expected">Expected</option>
            <option value="arrived">Arrived</option>
            <option value="cancelled">Cancelled</option>
          </Select>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No shipments" />
        ) : (
          <>
            <Table
              head={[
                'Number',
                'Supplier',
                'Order',
                'Reference',
                'Expected',
                'Arrived',
                'Documents',
                'Status',
              ]}
            >
              {items.map((s) => (
                <tr key={s.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/procurement/shipments/${s.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {s.number}
                    </Link>
                  </Td>
                  <Td>{s.supplierName}</Td>
                  <Td className="font-mono text-xs">
                    {s.purchaseOrderId ? (
                      <Link
                        href={`/procurement/orders/${s.purchaseOrderId}`}
                        className="text-brand-700 hover:underline"
                      >
                        {s.purchaseOrderNumber}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </Td>
                  <Td className="text-xs">
                    {s.reference ?? '—'}
                    {s.carrier && <div className="text-ink-muted">{s.carrier}</div>}
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(s.expectedArrival)}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(s.arrivedAt)}</Td>
                  <Td>{s.documentCount}</Td>
                  <Td>
                    <StatusBadge status={s.status} />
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
