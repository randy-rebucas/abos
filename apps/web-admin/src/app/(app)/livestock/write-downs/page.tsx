'use client';

import type { LivestockWriteDown } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useLivestockAccess } from '@/lib/livestock';

export default function WriteDownsPage() {
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;

  const list = useInfiniteQuery({
    queryKey: ['livestock-write-downs', tenantId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: LivestockWriteDown[]; nextCursor: string | null }>('/livestock/write-downs', {
        query: { cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.read,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!access.read) return <Alert>Your role does not include livestock write-downs.</Alert>;

  return (
    <>
      <PageHeader
        title="Write-downs"
        description="Batch values lowered without removing animals. Write a batch down from its page."
      />
      <Card>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No write-downs yet" />
        ) : (
          <>
            <Table head={['Number', 'When', 'Listing', 'Batch', 'Amount', 'Value after', 'Reason', 'By']}>
              {items.map((w) => (
                <tr key={w.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/livestock/write-downs/${w.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {w.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(w.createdAt)}</Td>
                  <Td>{w.listingName}</Td>
                  <Td>
                    <Link
                      href={`/livestock/batches/${w.batchId}`}
                      className="font-mono text-xs text-brand-700 hover:underline"
                    >
                      {w.batchNumber}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap">{formatMoney(w.amount, w.currency)}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(w.valueAfter, w.currency)}</Td>
                  <Td className="text-xs">{w.reason}</Td>
                  <Td className="text-xs">{w.createdByName ?? '—'}</Td>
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
