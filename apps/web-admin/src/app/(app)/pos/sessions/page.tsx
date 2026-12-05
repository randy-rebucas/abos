'use client';

import type { CashSession } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import { Alert, Button, Card, EmptyState, Loading, PageHeader, Select, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { usePosAccess, useTerminals } from '@/lib/pos';

type Summary = Omit<CashSession, 'movements' | 'expectedCashNow'>;

export default function CashSessionsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const access = usePosAccess();
  const terminals = useTerminals();
  const [terminalId, setTerminalId] = useState('');
  const [status, setStatus] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['cash-sessions', tenantId, terminalId, status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: Summary[]; nextCursor: string | null }>('/cash-sessions', {
        query: {
          terminalId: terminalId || undefined,
          status: status || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.history,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!access.history) return <Alert>Your role does not include cash sessions (pos.read or pos.sell).</Alert>;
  return (
    <>
      <PageHeader
        title="Cash sessions"
        description="A cashier's shift on a terminal: opening float, pay-ins and pay-outs, and the cash counted at the close."
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
          <Select
            aria-label="Terminal"
            value={terminalId}
            onChange={(e) => setTerminalId(e.target.value)}
            className="w-60"
          >
            <option value="">All terminals</option>
            {terminals.data?.items.map((t) => (
              <option key={t.id} value={t.id}>
                {t.code} · {t.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-40"
          >
            <option value="">Open and closed</option>
            <option value="open">Open</option>
            <option value="closed">Closed</option>
          </Select>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No cash sessions" />
        ) : (
          <>
            <Table
              head={['Number', 'Terminal', 'Opened', 'Closed', 'Float', 'Expected', 'Counted', 'Status']}
            >
              {items.map((s) => {
                const diff =
                  s.countedCash !== null && s.expectedCash !== null ? s.countedCash - s.expectedCash : 0;
                return (
                  <tr key={s.id} className="hover:bg-canvas">
                    <Td>
                      <Link
                        href={`/pos/sessions/${s.id}`}
                        className="font-mono text-xs font-medium text-brand-700 hover:underline"
                      >
                        {s.number}
                      </Link>
                    </Td>
                    <Td className="font-mono text-xs">{s.terminalCode}</Td>
                    <Td className="whitespace-nowrap text-xs">
                      {formatDateTime(s.openedAt)}
                      <span className="block text-ink-muted">{s.openedByName}</span>
                    </Td>
                    <Td className="whitespace-nowrap text-xs">
                      {formatDateTime(s.closedAt)}
                      <span className="block text-ink-muted">{s.closedByName}</span>
                    </Td>
                    <Td className="whitespace-nowrap">{formatMoney(s.openingFloat, s.currency)}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(s.expectedCash, s.currency)}</Td>
                    <Td className={`whitespace-nowrap ${diff < 0 ? 'text-danger' : ''}`}>
                      {formatMoney(s.countedCash, s.currency)}
                    </Td>
                    <Td>
                      <StatusBadge status={s.status} />
                    </Td>
                  </tr>
                );
              })}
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
