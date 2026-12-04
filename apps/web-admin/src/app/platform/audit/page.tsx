'use client';

import type { AuditEntry } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

export default function PlatformAuditPage() {
  const log = useInfiniteQuery({
    queryKey: ['platform-audit'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: AuditEntry[]; nextCursor: string | null }>('/platform/audit-logs', {
        tenant: false,
        query: { limit: 50, cursor: pageParam },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every action platform staff took. Each entry is also in the affected business's own audit log."
      />
      <Card>
        {log.isLoading ? (
          <Loading />
        ) : log.isError ? (
          <Alert>{errorMessage(log.error)}</Alert>
        ) : items.length === 0 ? (
          <EmptyState title="Nothing recorded yet" />
        ) : (
          <>
            <Table head={['When', 'Who', 'Business', 'Action', 'Details']}>
              {items.map((a) => {
                const { tenantId, tenantName, ...rest } = a.metadata as Record<string, unknown>;
                return (
                  <tr key={a.id}>
                    <Td className="whitespace-nowrap text-ink-muted">{formatDateTime(a.createdAt)}</Td>
                    <Td>{a.actor ? a.actor.name : <span className="text-ink-faint">System</span>}</Td>
                    <Td>
                      {typeof tenantId === 'string' ? (
                        <Link
                          href={`/platform/tenants/${tenantId}`}
                          className="text-brand-700 hover:underline"
                        >
                          {String(tenantName ?? tenantId)}
                        </Link>
                      ) : (
                        '—'
                      )}
                    </Td>
                    <Td className="font-mono text-xs">{a.action}</Td>
                    <Td className="max-w-md break-words font-mono text-xs text-ink-muted">
                      {Object.keys(rest).length ? JSON.stringify(rest) : ''}
                    </Td>
                  </tr>
                );
              })}
            </Table>
            {log.hasNextPage && (
              <div className="mt-4">
                <Button variant="secondary" onClick={() => log.fetchNextPage()} busy={log.isFetchingNextPage}>
                  Load older entries
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
