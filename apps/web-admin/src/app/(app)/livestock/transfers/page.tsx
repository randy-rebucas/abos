'use client';

import type { LivestockTransfer } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import {
  Alert,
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
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useLivestockAccess, useTanks } from '@/lib/livestock';

export default function TransfersPage() {
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const canRead = access.read || auth.can('tanks.read');
  const tanks = useTanks();
  const [tankId, setTankId] = useState('');

  const list = useInfiniteQuery({
    queryKey: ['livestock-transfers', tenantId, tankId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: LivestockTransfer[]; nextCursor: string | null }>('/livestock/transfers', {
        query: { tankId: tankId || undefined, cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: canRead,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!canRead) return <Alert>Your role does not include tank moves.</Alert>;

  return (
    <>
      <PageHeader
        title="Tank moves"
        description="Animals moved between tanks. Move animals from the batch's page."
      />
      <div className="space-y-6">
        {access.tanks && (
          <Card>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Tank">
                <Select value={tankId} onChange={(e) => setTankId(e.target.value)}>
                  <option value="">All tanks</option>
                  {tanks.data?.items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} · {t.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </Card>
        )}
        <Card>
          {list.isError ? (
            <Alert>{errorMessage(list.error)}</Alert>
          ) : list.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No tank moves yet" />
          ) : (
            <>
              <Table head={['Number', 'When', 'Listing', 'Batch', 'From', 'To', 'Heads', 'Value', 'By']}>
                {items.map((t) => (
                  <tr key={t.id} className="hover:bg-canvas">
                    <Td>
                      <Link
                        href={`/livestock/transfers/${t.id}`}
                        className="font-mono text-xs font-medium text-brand-700 hover:underline"
                      >
                        {t.number}
                      </Link>
                    </Td>
                    <Td className="whitespace-nowrap text-xs">{formatDateTime(t.createdAt)}</Td>
                    <Td>
                      {t.listingName}
                      {t.itemTag && <div className="font-mono text-xs text-ink-muted">{t.itemTag}</div>}
                    </Td>
                    <Td>
                      <Link
                        href={`/livestock/batches/${t.batchId}`}
                        className="font-mono text-xs text-brand-700 hover:underline"
                      >
                        {t.batchNumber}
                      </Link>
                    </Td>
                    <Td className="font-mono text-xs">{t.fromTankCode ?? 'No tank'}</Td>
                    <Td className="font-mono text-xs">{t.toTankCode ?? 'No tank'}</Td>
                    <Td>{t.quantity}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(t.value, currency)}</Td>
                    <Td className="text-xs">{t.createdByName ?? '—'}</Td>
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
      </div>
    </>
  );
}
