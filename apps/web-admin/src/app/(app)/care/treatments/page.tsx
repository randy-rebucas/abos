'use client';

import { TREATMENT_OUTCOMES } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { type TreatmentSummary, useCareAccess } from '@/lib/care';
import { formatDate, formatMoney } from '@/lib/format';

export default function TreatmentsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const access = useCareAccess();
  const [status, setStatus] = useState<'active' | 'closed' | ''>('');

  const list = useInfiniteQuery({
    queryKey: ['treatments', tenantId, status || 'all'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: TreatmentSummary[]; nextCursor: string | null }>('/health/treatments', {
        query: { status: status || undefined, cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.health,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!access.health) return <Alert>Your role does not include health records.</Alert>;

  return (
    <>
      <PageHeader
        title="Treatments"
        description="Batches under treatment, what was given and what it cost. Treated batches are marked sick and cannot be sold."
        actions={
          access.treat && (
            <Link href="/care/treatments/new">
              <Button>
                <Plus className="size-4" aria-hidden /> Start treatment
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4">
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
            className="w-40"
          >
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="closed">Closed</option>
          </Select>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No treatments match" />
        ) : (
          <>
            <Table
              head={[
                'Treatment',
                'Reason',
                'Batches',
                'Tank',
                'Started',
                'Closed',
                'Doses',
                'Cost',
                'Status',
              ]}
            >
              {items.map((t) => (
                <tr key={t.id}>
                  <Td>
                    <Link
                      href={`/care/treatments/${t.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {t.number}
                    </Link>
                  </Td>
                  <Td>{t.reason}</Td>
                  <Td className="font-mono text-xs">
                    {[...t.batchNumbers, ...t.fryBatchNumbers].join(', ')}
                  </Td>
                  <Td className="font-mono text-xs">{t.tankCode ?? '—'}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(t.startedAt)}</Td>
                  <Td className="whitespace-nowrap text-xs">
                    {formatDate(t.closedAt)}
                    {t.outcome && <div className="text-ink-muted">{TREATMENT_OUTCOMES[t.outcome]}</div>}
                  </Td>
                  <Td>{t.doseCount}</Td>
                  <Td className="whitespace-nowrap">{formatMoney(t.totalCost, currency)}</Td>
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
