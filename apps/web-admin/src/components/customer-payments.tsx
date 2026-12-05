'use client';

import type { CustomerPayment } from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { ReasonAction } from './reason-action';
import { StatusBadge } from './status-badge';
import { Alert, Button, EmptyState, Loading, Table, Td } from './ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { COLLECTION_LABELS, ENTRY_KIND_LABELS, useCrmAccess } from '@/lib/crm';
import { formatDate, formatMoney } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

export interface CollectionFilter {
  customerId?: string;
  status?: 'posted' | 'voided';
  from?: string;
  to?: string;
}

/** Customer payments (collections), newest first, with void for customers.credit. */
export function CollectionsTable({
  filter,
  showCustomer,
  onVoided,
}: {
  filter: CollectionFilter;
  showCustomer: boolean;
  onVoided?: () => void;
}) {
  const auth = useAuth();
  const access = useCrmAccess();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const list = useInfiniteQuery({
    queryKey: ['customer-payments', tenantId, filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: CustomerPayment[]; nextCursor: string | null }>('/customer-payments', {
        query: { ...filter, cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const [error, setError] = useState<string | null>(null);
  const [voidKey, renewVoidKey] = useIdempotencyKey();
  const voidPayment = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api<CustomerPayment>(`/customer-payments/${id}/void`, {
        method: 'POST',
        idempotencyKey: voidKey,
        body: { reason },
      }),
    onSuccess: () => {
      renewVoidKey();
      setError(null);
      void qc.invalidateQueries({ queryKey: ['customer-payments', tenantId] });
      void qc.invalidateQueries({ queryKey: ['receivables-aging', tenantId] });
      onVoided?.();
    },
    onError: (e) => setError(failureMessage(e)),
  });

  const head = [
    'Number',
    'Received',
    ...(showCustomer ? ['Customer'] : []),
    'Method',
    'Amount',
    'Applied to',
    'Status',
  ];
  if (access.credit) head.push('');

  if (list.isError) return <Alert>{errorMessage(list.error)}</Alert>;
  if (list.isLoading) return <Loading />;
  if (items.length === 0) return <EmptyState title="No payments recorded" />;
  return (
    <div className="space-y-3">
      {error && <Alert>{error}</Alert>}
      <Table head={head}>
        {items.map((p) => (
          <tr key={p.id}>
            <Td className="font-mono text-xs">{p.number}</Td>
            <Td className="whitespace-nowrap text-xs">
              {formatDate(p.receivedOn)}
              {p.createdByName && <div className="text-ink-muted">{p.createdByName}</div>}
            </Td>
            {showCustomer && (
              <Td>
                <Link href={`/customers/${p.customerId}`} className="text-brand-700 hover:underline">
                  {p.customerName}
                </Link>
              </Td>
            )}
            <Td>
              {COLLECTION_LABELS[p.method]}
              {p.reference && <div className="font-mono text-xs text-ink-muted">{p.reference}</div>}
            </Td>
            <Td className="whitespace-nowrap font-medium tabular-nums">{formatMoney(p.amount, currency)}</Td>
            <Td className="text-xs">
              {p.allocations.length === 0
                ? '—'
                : p.allocations.map((a) => (
                    <div key={a.entryId} className="whitespace-nowrap">
                      {a.invoiceNumber ?? ENTRY_KIND_LABELS[a.kind]}: {formatMoney(a.amount, currency)}
                    </div>
                  ))}
            </Td>
            <Td>
              <StatusBadge status={p.status} />
              {p.voidReason && <div className="text-xs text-ink-muted">{p.voidReason}</div>}
            </Td>
            {access.credit && (
              <Td className="whitespace-nowrap">
                {p.status === 'posted' && (
                  <ReasonAction
                    label="Void"
                    confirmLabel="Void payment"
                    placeholder="Why is this payment voided?"
                    busy={voidPayment.isPending && voidPayment.variables?.id === p.id}
                    onConfirm={(reason) => voidPayment.mutate({ id: p.id, reason })}
                  />
                )}
              </Td>
            )}
          </tr>
        ))}
      </Table>
      {list.hasNextPage && (
        <Button variant="secondary" onClick={() => list.fetchNextPage()} busy={list.isFetchingNextPage}>
          Load more
        </Button>
      )}
    </div>
  );
}
