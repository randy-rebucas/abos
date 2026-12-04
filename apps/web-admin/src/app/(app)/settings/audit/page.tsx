'use client';

import type { AuditEntry } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

export default function AuditPage() {
  const auth = useAuth();
  const log = useInfiniteQuery({
    queryKey: ['audit', auth.tenant?.tenant.id],
    queryFn: ({ pageParam }) =>
      api<{ items: AuditEntry[]; nextCursor: string | null }>('/audit-logs', {
        query: { limit: 50, cursor: pageParam },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: auth.can('audit.read'),
  });

  if (!auth.can('audit.read')) {
    return (
      <>
        <PageHeader title="Audit log" />
        <Alert>Reading the audit log needs the audit permission.</Alert>
      </>
    );
  }
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every change to this business, who made it and when. Entries cannot be edited or deleted."
      />
      <Card>
        {log.isLoading ? (
          <Loading />
        ) : log.error ? (
          <Alert>{errorMessage(log.error)}</Alert>
        ) : items.length === 0 ? (
          <EmptyState title="Nothing recorded yet" />
        ) : (
          <>
            <Table head={['When', 'Who', 'Action', 'Details']}>
              {items.map((a) => (
                <tr key={a.id}>
                  <Td className="whitespace-nowrap text-ink-muted">
                    {new Date(a.createdAt).toLocaleString()}
                  </Td>
                  <Td>{a.actor ? a.actor.name : <span className="text-ink-faint">System</span>}</Td>
                  <Td className="font-mono text-xs">{a.action}</Td>
                  <Td className="max-w-md break-words font-mono text-xs text-ink-muted">
                    {Object.keys(a.metadata).length ? JSON.stringify(a.metadata) : ''}
                  </Td>
                </tr>
              ))}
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
