'use client';

import type { PlatformTenant } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { STATE_TONE } from '@/lib/platform';

export default function PlatformTenantsPage() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const tenants = useInfiniteQuery({
    queryKey: ['platform-tenants', search],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: PlatformTenant[]; nextCursor: string | null }>('/platform/tenants', {
        tenant: false,
        query: { q: search || undefined, cursor: pageParam },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = tenants.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader title="Tenants" description="Every business on ABOS, newest first." />
      <Card>
        <form
          className="mb-4 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
        >
          <Input
            type="search"
            placeholder="Name or web address"
            aria-label="Search tenants"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
        {tenants.isError ? (
          <Alert>{errorMessage(tenants.error)}</Alert>
        ) : tenants.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No tenants match" />
        ) : (
          <>
            <Table head={['Business', 'Owner', 'Plan', 'Subscription', 'Users', 'Created']}>
              {items.map((t) => (
                <tr key={t.id}>
                  <Td>
                    <Link
                      href={`/platform/tenants/${t.id}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {t.name}
                    </Link>
                    <div className="text-xs text-ink-muted">{t.slug}</div>
                    {t.status === 'suspended' && <Badge tone="danger">suspended</Badge>}
                  </Td>
                  <Td>
                    {t.owner ? (
                      <>
                        <div>{t.owner.name}</div>
                        <div className="text-xs text-ink-muted">{t.owner.email}</div>
                      </>
                    ) : (
                      '—'
                    )}
                  </Td>
                  <Td>{t.plan?.name ?? '—'}</Td>
                  <Td>
                    <Badge tone={STATE_TONE[t.subscriptionState]}>
                      {t.subscriptionState.replace('_', ' ')}
                    </Badge>
                  </Td>
                  <Td>{t.memberCount}</Td>
                  <Td className="whitespace-nowrap">{formatDate(t.createdAt)}</Td>
                </tr>
              ))}
            </Table>
            {tenants.hasNextPage && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  onClick={() => tenants.fetchNextPage()}
                  busy={tenants.isFetchingNextPage}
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
