'use client';

import type { Expense } from '@abos/contracts';
import { EXPENSE_STATUSES } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { BranchSelect, useCurrency } from '@/components/finance-fields';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useExpenseCategories, useFinanceAccess } from '@/lib/finance';
import { formatDate, formatMoney, humanize } from '@/lib/format';

type Status = (typeof EXPENSE_STATUSES)[number];

export default function ExpensesPage() {
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const categories = useExpenseCategories();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [branchId, setBranchId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);

  const filter = { from, to, branchId, categoryId, status, q };
  const list = useInfiniteQuery({
    queryKey: ['expenses', tenantId, filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: Expense[]; nextCursor: string | null }>('/expenses', {
        query: {
          from: from || undefined,
          to: to || undefined,
          branchId: branchId || undefined,
          categoryId: categoryId || undefined,
          status: status || undefined,
          q: q || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.expensesRead,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = Boolean(from || to || branchId || categoryId || status || q);

  if (!access.expensesRead) return <Alert>Your role does not include expenses.</Alert>;
  return (
    <>
      <PageHeader
        title="Expenses"
        description="Rent, utilities, wages, repairs and other running costs, paid now or recorded as bills to pay later."
        actions={
          access.expenses && (
            <Link href="/finance/expenses/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New expense
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Field label="From">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Branch">
            <BranchSelect
              emptyLabel="Any branch"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            />
          </Field>
          <Field label="Category">
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">Any category</option>
              {(categories.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.status === 'archived' ? ' (archived)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value as Status | '')}>
              <option value="">Any status</option>
              {EXPENSE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {humanize(s)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Search">
            <Input
              type="search"
              placeholder="Number, payee, description, OR no."
              value={text}
              maxLength={100}
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title={filtered ? 'No expenses match' : 'No expenses yet'} />
        ) : (
          <>
            <Table head={['Number', 'Date', 'Paid to', 'Category', 'Description', 'Amount', 'Status']}>
              {items.map((x) => (
                <tr key={x.id} className="hover:bg-canvas">
                  <Td className="whitespace-nowrap">
                    <Link
                      href={`/finance/expenses/${x.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {x.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">
                    {formatDate(x.expenseDate)}
                    {x.branchName && <div className="text-ink-muted">{x.branchName}</div>}
                  </Td>
                  <Td>
                    {x.supplierName ?? x.payee ?? '—'}
                    {x.reference && <div className="font-mono text-xs text-ink-muted">{x.reference}</div>}
                  </Td>
                  <Td>{x.categoryName}</Td>
                  <Td className="text-ink-muted">{x.description}</Td>
                  <Td className="whitespace-nowrap font-medium tabular-nums">
                    {formatMoney(x.amount, currency)}
                  </Td>
                  <Td>
                    <StatusBadge status={x.status} />
                    {x.status === 'unpaid' && x.dueDate && (
                      <div className="whitespace-nowrap text-xs text-ink-muted">
                        due {formatDate(x.dueDate)}
                      </div>
                    )}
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
