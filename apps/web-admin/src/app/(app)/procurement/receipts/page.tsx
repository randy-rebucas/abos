'use client';

import type { GoodsReceipt, GoodsReceiptSummary } from '@abos/contracts';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatMoney } from '@/lib/format';
import { useIdempotencyKey, useSuppliers, useWarehouses } from '@/lib/queries';

export default function ReceiptsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const suppliers = useSuppliers();
  const [status, setStatus] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['goods-receipts', tenantId, status, supplierId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: GoodsReceiptSummary[]; nextCursor: string | null }>('/goods-receipts', {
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

  return (
    <>
      <PageHeader
        title="Goods receipts"
        description="What arrived, inspected and costed. Posting puts accepted goods into stock with their landed costs."
      />
      <div className="space-y-6">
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
              <option value="draft">Draft</option>
              <option value="posted">Posted</option>
              <option value="cancelled">Cancelled</option>
            </Select>
          </div>
          {list.isError ? (
            <Alert>{errorMessage(list.error)}</Alert>
          ) : list.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No goods receipts">
              Receive goods from a purchase order, or below without one.
            </EmptyState>
          ) : (
            <>
              <Table head={['Number', 'Supplier', 'Order', 'Warehouse', 'Total', 'Status']}>
                {items.map((r) => (
                  <tr key={r.id} className="hover:bg-canvas">
                    <Td>
                      <Link
                        href={`/procurement/receipts/${r.id}`}
                        className="font-mono text-xs font-medium text-brand-700 hover:underline"
                      >
                        {r.number}
                      </Link>
                      <div className="text-xs text-ink-muted">{formatDate(r.postedAt ?? r.createdAt)}</div>
                    </Td>
                    <Td>
                      {r.supplierName}
                      {r.supplierReference && (
                        <div className="text-xs text-ink-muted">ref. {r.supplierReference}</div>
                      )}
                    </Td>
                    <Td className="font-mono text-xs">
                      {r.purchaseOrderId ? (
                        <Link
                          href={`/procurement/orders/${r.purchaseOrderId}`}
                          className="text-brand-700 hover:underline"
                        >
                          {r.purchaseOrderNumber}
                        </Link>
                      ) : (
                        '—'
                      )}
                    </Td>
                    <Td className="font-mono text-xs">{r.warehouseCode}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(r.total, r.currency)}</Td>
                    <Td>
                      <div className="flex flex-wrap gap-1">
                        <StatusBadge status={r.status} />
                        {r.status === 'posted' && (
                          <Badge tone={r.invoiceId ? 'success' : 'neutral'}>
                            {r.invoiceId ? 'invoiced' : 'not invoiced'}
                          </Badge>
                        )}
                      </div>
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
        {auth.can('procurement.receive') && <ReceiveWithoutOrder />}
      </div>
    </>
  );
}

function ReceiveWithoutOrder() {
  const router = useRouter();
  const suppliers = useSuppliers();
  const warehouses = useWarehouses();
  const [supplierId, setSupplierId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [idemKey] = useIdempotencyKey();
  const create = useMutation({
    mutationFn: () =>
      api<GoodsReceipt>('/goods-receipts', {
        method: 'POST',
        body: { supplierId, warehouseId, lines: [] },
        idempotencyKey: idemKey,
      }),
    onSuccess: (r) => router.push(`/procurement/receipts/${r.id}`),
    onError: (e) => setError(failureMessage(e)),
  });
  return (
    <Card
      title="Receive without a purchase order"
      description="For deliveries that were not ordered through ABOS. To receive against an order, open the order."
    >
      <form
        className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          create.mutate();
        }}
      >
        <Field label="Supplier">
          <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
            <option value="">Choose…</option>
            {suppliers.data?.items.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Into warehouse">
          <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} required>
            <option value="">Choose…</option>
            {warehouses.data?.items
              .filter((w) => w.status === 'active')
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} · {w.name}
                </option>
              ))}
          </Select>
        </Field>
        <Button type="submit" busy={create.isPending}>
          Start receipt
        </Button>
      </form>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}
