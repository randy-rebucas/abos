'use client';

import type { Sale } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { usePosAccess, useTerminals } from '@/lib/pos';

type Summary = Omit<
  Sale,
  | 'warehouseId'
  | 'customerTin'
  | 'customerAddress'
  | 'scPwd'
  | 'lines'
  | 'payments'
  | 'voidedAt'
  | 'voidedByName'
  | 'voidReason'
  | 'returnIds'
  | 'pointsEarned'
  | 'pointsRedeemed'
>;

export default function SalesPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Sales />
    </Suspense>
  );
}

function Sales() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const access = usePosAccess();
  const params = useSearchParams();
  const sessionId = params.get('session') ?? '';
  const customerId = params.get('customer') ?? '';
  const customerLinks = auth.has('crm') && auth.can('customers.read');
  const terminals = useTerminals();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [terminalId, setTerminalId] = useState(params.get('terminal') ?? '');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);

  const list = useInfiniteQuery({
    queryKey: ['pos-sales', tenantId, q, terminalId, status, from, to, sessionId, customerId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: Summary[]; nextCursor: string | null }>('/sales', {
        query: {
          q: q || undefined,
          terminalId: terminalId || undefined,
          sessionId: sessionId || undefined,
          customerId: customerId || undefined,
          status: status || undefined,
          from: from || undefined,
          to: to || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.history,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!access.history) return <Alert>Your role does not include sales history (pos.read or pos.sell).</Alert>;
  return (
    <>
      <PageHeader title="Sales" description="Sales invoices from every terminal you can see, newest first." />
      <Card>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Input
            type="search"
            aria-label="Search sales"
            placeholder="Invoice number, customer or SKU"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-64"
          />
          <Select
            aria-label="Terminal"
            value={terminalId}
            onChange={(e) => setTerminalId(e.target.value)}
            className="w-52"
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
            <option value="">Any status</option>
            <option value="completed">Completed</option>
            <option value="voided">Voided</option>
          </Select>
          <label className="flex items-center gap-2 text-sm text-ink-muted">
            From
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" />
          </label>
          <label className="flex items-center gap-2 text-sm text-ink-muted">
            To
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" />
          </label>
        </div>
        {customerId && (
          <div className="mb-4">
            <Alert kind="info">
              Showing one customer’s sales only.{' '}
              <Link href="/pos/sales" className="font-medium underline">
                Show all sales
              </Link>
            </Alert>
          </div>
        )}
        {sessionId && (
          <div className="mb-4">
            <Alert kind="info">
              Showing one cash session only.{' '}
              <Link href="/pos/sales" className="font-medium underline">
                Show all sales
              </Link>
            </Alert>
          </div>
        )}
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title="No sales match" />
        ) : (
          <>
            <Table
              head={['Invoice', 'Date', 'Terminal', 'Customer', 'Cashier', 'Total', 'Returned', 'Status']}
            >
              {items.map((s) => (
                <tr key={s.id} className="hover:bg-canvas">
                  <Td>
                    <Link
                      href={`/pos/sales/${s.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {s.invoiceNumber}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(s.createdAt)}</Td>
                  <Td className="font-mono text-xs">{s.terminalCode}</Td>
                  <Td>
                    {s.customerId && customerLinks ? (
                      <Link href={`/customers/${s.customerId}`} className="text-brand-700 hover:underline">
                        {s.customerName ?? 'Customer'}
                      </Link>
                    ) : (
                      (s.customerName ?? '—')
                    )}
                  </Td>
                  <Td className="text-xs">{s.createdByName ?? '—'}</Td>
                  <Td className="whitespace-nowrap font-medium">{formatMoney(s.total, s.currency)}</Td>
                  <Td className="whitespace-nowrap text-xs">
                    {s.returnedTotal > 0 ? formatMoney(s.returnedTotal, s.currency) : '—'}
                  </Td>
                  <Td>
                    <StatusBadge status={s.status} />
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
