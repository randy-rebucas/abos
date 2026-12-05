'use client';

import type { CashSession, Terminal } from '@abos/contracts';
import { useQueries } from '@tanstack/react-query';
import { Play, ShoppingCart } from 'lucide-react';
import Link from 'next/link';
import { StatusBadge } from '@/components/status-badge';
import { Alert, Badge, Button, Card, EmptyState, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { usePosAccess, useTerminals } from '@/lib/pos';

export default function PosHomePage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const access = usePosAccess();
  const terminals = useTerminals();
  const items = terminals.data?.items ?? [];
  const open = items.filter((t) => t.openSessionId);
  // Who has each open session (cash sessions need pos.read or pos.sell).
  const sessions = useQueries({
    queries: open.map((t) => ({
      queryKey: ['cash-session', tenantId, t.openSessionId],
      queryFn: () => api<CashSession>(`/cash-sessions/${t.openSessionId}`),
      enabled: access.history,
    })),
  });
  const sessionOf = (t: Terminal) => {
    const i = open.findIndex((o) => o.id === t.id);
    return i >= 0 ? sessions[i]?.data : undefined;
  };

  return (
    <>
      <PageHeader
        title="Point of sale"
        description="Choose a terminal to sell from. Each terminal sells from one warehouse of its branch and keeps its own invoice numbers."
      />
      <Card>
        {terminals.isError ? (
          <Alert>{errorMessage(terminals.error)}</Alert>
        ) : terminals.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No terminals yet">
            {access.manage ? (
              <Link href="/pos/terminals" className="text-brand-700 hover:underline">
                Add a terminal
              </Link>
            ) : (
              'Ask a manager to add a terminal for your branch.'
            )}
          </EmptyState>
        ) : (
          <Table head={['Terminal', 'Branch', 'Warehouse', 'Status', 'Cash session', '']}>
            {items.map((t) => {
              const s = sessionOf(t);
              return (
                <tr key={t.id}>
                  <Td>
                    <div className="font-medium">{t.name}</div>
                    <div className="font-mono text-xs text-ink-muted">{t.code}</div>
                  </Td>
                  <Td>{t.branchName}</Td>
                  <Td className="font-mono text-xs">{t.warehouseCode}</Td>
                  <Td>
                    <StatusBadge status={t.status} />
                  </Td>
                  <Td>
                    {t.openSessionId ? (
                      <div>
                        <Badge tone="brand">Open</Badge>
                        {s && (
                          <div className="mt-1 text-xs text-ink-muted">
                            <Link
                              href={`/pos/sessions/${s.id}`}
                              className="font-mono text-brand-700 hover:underline"
                            >
                              {s.number}
                            </Link>{' '}
                            · {s.openedByName ?? 'unknown'} · since {formatDateTime(s.openedAt)}
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="text-sm text-ink-muted">Closed</span>
                    )}
                  </Td>
                  <Td className="text-right">
                    {access.sell && t.status === 'active' && (
                      <Link href={`/pos/sell?terminal=${t.id}`}>
                        <Button variant={t.openSessionId ? 'primary' : 'secondary'}>
                          {t.openSessionId ? (
                            <>
                              <ShoppingCart className="size-4" aria-hidden /> Sell
                            </>
                          ) : (
                            <>
                              <Play className="size-4" aria-hidden /> Open session
                            </>
                          )}
                        </Button>
                      </Link>
                    )}
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </>
  );
}
