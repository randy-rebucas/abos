'use client';

import {
  IDENTIFICATION_STATUSES,
  type IdentificationStatus,
  type IdentificationSummary,
  identificationStatus,
} from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { IDENTIFICATION_TONES } from '@/lib/ai';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

type Page = { items: IdentificationSummary[]; nextCursor: string | null };

/** Identifications made so far: the caller's own, or the whole business's with ai.usage.read. */
export default function IdentificationsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const canSeeAll = auth.can('ai.usage.read');
  // Someone who may only read usage has no identifications of their own.
  const [scope, setScope] = useState<'mine' | 'all'>(canSeeAll && !auth.can('ai.identify') ? 'all' : 'mine');
  const [status, setStatus] = useState<IdentificationStatus | ''>('');
  const list = useInfiniteQuery({
    queryKey: ['identifications', tenantId, scope, status],
    queryFn: ({ pageParam }) =>
      api<Page>('/identifications', {
        query: { scope, status: status || undefined, cursor: pageParam },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader
        title="Identifications"
        description="Fish identified from photos. Each one is an estimate; open it to see the candidates and how to tell them apart."
        actions={
          <div className="flex flex-wrap gap-2">
            {canSeeAll && (
              <Select
                aria-label="Whose identifications"
                value={scope}
                onChange={(e) => setScope(e.target.value as 'mine' | 'all')}
                className="w-44"
              >
                <option value="mine">Mine</option>
                <option value="all">Everyone’s</option>
              </Select>
            )}
            <Select
              aria-label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as IdentificationStatus | '')}
              className="w-56"
            >
              <option value="">All results</option>
              {identificationStatus.options.map((s) => (
                <option key={s} value={s}>
                  {IDENTIFICATION_STATUSES[s]}
                </option>
              ))}
            </Select>
          </div>
        }
      />
      <Card>
        {list.isLoading ? (
          <Loading />
        ) : list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : items.length === 0 ? (
          <EmptyState title="No identifications yet">
            {auth.can('ai.identify') ? (
              <Link href="/ai/identify" className="text-brand-700 hover:underline">
                Identify a fish from photos
              </Link>
            ) : (
              'Identifications made by your team appear here.'
            )}
          </EmptyState>
        ) : (
          <>
            <Table head={['Date', 'Top candidate', 'Confidence', 'Result', 'Photos', 'By']}>
              {items.map((x) => (
                <tr key={x.id}>
                  <Td className="whitespace-nowrap">
                    <Link
                      href={`/ai/identifications/${x.id}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {formatDateTime(x.createdAt)}
                    </Link>
                  </Td>
                  <Td>
                    {x.topScientificName ? (
                      <>
                        {x.topCommonName && <div>{x.topCommonName}</div>}
                        <div className="italic text-ink-muted">{x.topScientificName}</div>
                      </>
                    ) : (
                      '—'
                    )}
                  </Td>
                  <Td>{x.topConfidence === null ? '—' : `${Math.round(x.topConfidence * 100)}%`}</Td>
                  <Td>
                    <Badge tone={IDENTIFICATION_TONES[x.status]}>{IDENTIFICATION_STATUSES[x.status]}</Badge>
                  </Td>
                  <Td>{x.photos}</Td>
                  <Td className="text-xs">{x.userName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
            {list.hasNextPage && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  busy={list.isFetchingNextPage}
                  onClick={() => void list.fetchNextPage()}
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
