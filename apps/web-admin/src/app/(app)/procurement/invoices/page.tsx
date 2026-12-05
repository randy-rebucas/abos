'use client';

import type { SupplierInvoice } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatMoney } from '@/lib/format';
import { useSuppliers } from '@/lib/queries';

export default function InvoicesPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const suppliers = useSuppliers();
  const [status, setStatus] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['supplier-invoices', tenantId, status, supplierId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: SupplierInvoice[]; nextCursor: string | null }>('/supplier-invoices', {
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
        title="Supplier invoices"
        description="Invoices matched against the goods received. A difference means the bill and the delivery disagree."
        actions={
          auth.can('procurement.manage') && (
            <Link href="/procurement/invoices/new">
              <Button>
                <Plus className="size-4" aria-hidden /> Record invoice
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
            <option value="recorded">Recorded</option>
            <option value="void">Void</option>
          </Select>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No supplier invoices" />
        ) : (
          <>
            <Table head={['Invoice', 'Supplier', 'Date', 'Due', 'Total', 'Difference', 'Status']}>
              {items.map((i) => (
                <tr key={i.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/procurement/invoices/${i.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {i.number}
                    </Link>
                  </Td>
                  <Td>{i.supplierName}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(i.invoiceDate)}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(i.dueDate)}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(i.total, i.currency)}</Td>
                  <Td className={`whitespace-nowrap ${i.difference !== 0 ? 'font-medium text-warn' : ''}`}>
                    {formatMoney(i.difference, i.currency)}
                  </Td>
                  <Td>
                    <StatusBadge status={i.status} />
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
