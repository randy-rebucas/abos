'use client';

import type { CustomerSummary } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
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
import { type Classification, CLASSIFICATION_LABELS, formatPoints, useCrmAccess } from '@/lib/crm';
import { formatMoney } from '@/lib/format';

export default function CustomersPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Customers />
    </Suspense>
  );
}

function Customers() {
  const priceListId = useSearchParams().get('priceList') ?? '';
  const auth = useAuth();
  const access = useCrmAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [classification, setClassification] = useState<Classification | ''>('');
  const [status, setStatus] = useState<'active' | 'archived' | ''>('active');
  const [credit, setCredit] = useState<'' | 'true' | 'false'>('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);

  const list = useInfiniteQuery({
    queryKey: ['customers', tenantId, q, classification, status, credit, priceListId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: CustomerSummary[]; nextCursor: string | null }>('/customers', {
        query: {
          q: q || undefined,
          classification: classification || undefined,
          status: status || undefined,
          credit: credit || undefined,
          priceListId: priceListId || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const head = ['Code', 'Name', 'Classification', 'Phone', 'Points'];
  if (access.wholesale) head.push('Balance owed', 'Credit limit');
  head.push('Status');

  return (
    <>
      <PageHeader
        title="Customers"
        description="The people and businesses you sell to, their purchases, loyalty points and accounts."
        actions={
          access.manage && (
            <Link href="/customers/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New customer
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Input
            type="search"
            aria-label="Search customers"
            placeholder="Name, code, phone, email or TIN"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-72"
          />
          <Select
            aria-label="Classification"
            value={classification}
            onChange={(e) => setClassification(e.target.value as Classification | '')}
            className="w-44"
          >
            <option value="">Any classification</option>
            {Object.entries(CLASSIFICATION_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
            className="w-36"
          >
            <option value="active">Active</option>
            <option value="archived">Archived</option>
            <option value="">All</option>
          </Select>
          {access.wholesale && (
            <Select
              aria-label="Credit"
              value={credit}
              onChange={(e) => setCredit(e.target.value as typeof credit)}
              className="w-48"
            >
              <option value="">With or without credit</option>
              <option value="true">With a credit limit</option>
              <option value="false">Without credit</option>
            </Select>
          )}
        </div>
        {priceListId && (
          <div className="mb-4">
            <Alert kind="info">
              Showing the customers on one price list.{' '}
              <Link href="/customers" className="font-medium underline">
                Show all customers
              </Link>
            </Alert>
          </div>
        )}
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title={q || classification || credit ? 'No customers match' : 'No customers yet'}>
            {!q &&
              access.manage &&
              'Add customers here, at the till, or import them under Settings → Import.'}
          </EmptyState>
        ) : (
          <>
            <Table head={head}>
              {items.map((c) => (
                <tr key={c.id} className="hover:bg-canvas">
                  <Td className="font-mono text-xs">{c.code}</Td>
                  <Td>
                    <Link href={`/customers/${c.id}`} className="font-medium text-brand-700 hover:underline">
                      {c.name}
                    </Link>
                    {c.email && <div className="text-xs text-ink-muted">{c.email}</div>}
                  </Td>
                  <Td>
                    {CLASSIFICATION_LABELS[c.classification]}
                    {c.priceListName && <div className="text-xs text-ink-muted">{c.priceListName}</div>}
                  </Td>
                  <Td className="whitespace-nowrap">{c.phone ?? '—'}</Td>
                  <Td className="tabular-nums">{formatPoints(c.points)}</Td>
                  {access.wholesale && (
                    <>
                      <Td className="whitespace-nowrap tabular-nums">
                        {c.accountBalance !== 0 ? formatMoney(c.accountBalance, currency) : '—'}
                      </Td>
                      <Td className="whitespace-nowrap tabular-nums">
                        {c.creditLimit === null ? 'No credit' : formatMoney(c.creditLimit, currency)}
                      </Td>
                    </>
                  )}
                  <Td>
                    <StatusBadge status={c.status} />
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
