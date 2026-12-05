'use client';

import type { PurchaseReturnSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useSuppliers } from '@/lib/queries';

export default function ReturnsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const suppliers = useSuppliers();
  const [supplierId, setSupplierId] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['purchase-returns', tenantId, supplierId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: PurchaseReturnSummary[]; nextCursor: string | null }>('/purchase-returns', {
        query: { supplierId: supplierId || undefined, cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader
        title="Returns to suppliers"
        description="Goods sent back from posted receipts. Start a return from the goods receipt."
      />
      <Card>
        <Select
          aria-label="Supplier"
          value={supplierId}
          onChange={(e) => setSupplierId(e.target.value)}
          className="mb-4 w-60"
        >
          <option value="">All suppliers</option>
          {suppliers.data?.items.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No returns" />
        ) : (
          <>
            <Table head={['Number', 'Date', 'Supplier', 'Receipt', 'Reason', 'Credit due']}>
              {items.map((r) => (
                <tr key={r.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/procurement/returns/${r.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {r.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(r.createdAt)}</Td>
                  <Td>{r.supplierName}</Td>
                  <Td className="font-mono text-xs">
                    <Link
                      href={`/procurement/receipts/${r.goodsReceiptId}`}
                      className="text-brand-700 hover:underline"
                    >
                      {r.goodsReceiptNumber}
                    </Link>
                  </Td>
                  <Td className="text-sm">{r.reason}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(r.creditTotal, r.currency)}</Td>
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
