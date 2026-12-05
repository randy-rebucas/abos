'use client';

import { PURCHASE_ORDER_STATUSES, type PurchaseOrderSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatMoney, humanize } from '@/lib/format';
import { useSuppliers } from '@/lib/queries';

export default function PurchaseOrdersPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const suppliers = useSuppliers();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['purchase-orders', tenantId, q, status, supplierId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: PurchaseOrderSummary[]; nextCursor: string | null }>('/purchase-orders', {
        query: {
          q: q || undefined,
          status: status || undefined,
          supplierId: supplierId || undefined,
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
        title="Purchase orders"
        description="Drafted, approved, sent to the supplier, then received through goods receipts."
        actions={
          auth.can('procurement.manage') && (
            <Link href="/procurement/orders/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New purchase order
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <form
          className="mb-4 grid gap-3 md:grid-cols-[1fr_200px_180px_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(text.trim());
          }}
        >
          <Input
            type="search"
            placeholder="PO number or supplier"
            aria-label="Search purchase orders"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <Select aria-label="Supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">All suppliers</option>
            {suppliers.data?.items.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any status</option>
            {PURCHASE_ORDER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No purchase orders" />
        ) : (
          <>
            <Table head={['Number', 'Supplier', 'Warehouse', 'Expected', 'Total', 'Received', 'Status']}>
              {items.map((po) => (
                <tr key={po.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/procurement/orders/${po.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {po.number}
                    </Link>
                    <div className="text-xs text-ink-muted">{formatDate(po.createdAt)}</div>
                  </Td>
                  <Td>{po.supplierName}</Td>
                  <Td className="font-mono text-xs">{po.warehouseCode}</Td>
                  <Td className="whitespace-nowrap">{formatDate(po.expectedDate)}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(po.total, po.currency)}</Td>
                  <Td>{Math.round(po.receivedShare * 100)}%</Td>
                  <Td>
                    <StatusBadge status={po.status} />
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
