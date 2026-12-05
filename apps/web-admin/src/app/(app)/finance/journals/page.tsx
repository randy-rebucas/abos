'use client';

import type { JournalEntry, JournalSourceType } from '@abos/contracts';
import { JOURNAL_SOURCE_TYPES } from '@abos/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { AccountSelect, BranchSelect, useCurrency } from '@/components/finance-fields';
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
import { SOURCE_LABELS, useFinanceAccess, useGlAccounts } from '@/lib/finance';
import { formatDate, formatMoney } from '@/lib/format';

export default function JournalsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Journals />
    </Suspense>
  );
}

function Journals() {
  const params = useSearchParams();
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const accounts = useGlAccounts('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sourceType, setSourceType] = useState<JournalSourceType | ''>(
    (params.get('sourceType') as JournalSourceType | null) ?? '',
  );
  const [accountId, setAccountId] = useState(params.get('accountId') ?? '');
  const [branchId, setBranchId] = useState('');
  const [text, setText] = useState(params.get('q') ?? '');
  const [q, setQ] = useState(params.get('q') ?? '');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);

  const filter = { from, to, sourceType, accountId, branchId, q };
  const list = useInfiniteQuery({
    queryKey: ['journals', tenantId, filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: JournalEntry[]; nextCursor: string | null }>('/journals', {
        query: {
          from: from || undefined,
          to: to || undefined,
          sourceType: sourceType || undefined,
          accountId: accountId || undefined,
          branchId: branchId || undefined,
          q: q || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.read,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = Boolean(from || to || sourceType || accountId || branchId || q);

  if (!access.read) return <Alert>Your role does not include seeing the journals.</Alert>;
  return (
    <>
      <PageHeader
        title="Journals"
        description="Every entry in the books, newest first. Sales, receipts, payments and stock documents post their own entries; manual entries are for everything else."
        actions={
          access.journals && (
            <Link href="/finance/journals/new">
              <Button>
                <Plus className="size-4" aria-hidden /> New journal entry
              </Button>
            </Link>
          )
        }
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <Field label="From">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Source">
            <Select
              value={sourceType}
              onChange={(e) => setSourceType(e.target.value as JournalSourceType | '')}
            >
              <option value="">Any source</option>
              {JOURNAL_SOURCE_TYPES.map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABELS[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Account">
            <AccountSelect
              accounts={accounts.data?.items ?? []}
              emptyLabel="Any account"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            />
          </Field>
          <Field label="Branch">
            <BranchSelect
              emptyLabel="Any branch"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            />
          </Field>
          <Field label="Search">
            <Input
              type="search"
              placeholder="Number, memo or document no."
              value={text}
              maxLength={40}
              onChange={(e) => setText(e.target.value)}
            />
          </Field>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : list.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <EmptyState title={filtered ? 'No entries match' : 'No journal entries yet'}>
            {!filtered && 'Entries appear here as sales, receipts, payments and expenses are recorded.'}
          </EmptyState>
        ) : (
          <>
            <Table head={['Number', 'Date', 'Source', 'Memo', 'Total']}>
              {items.map((e) => (
                <tr key={e.id} className="hover:bg-canvas">
                  <Td className="whitespace-nowrap">
                    <Link
                      href={`/finance/journals/${e.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {e.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap text-xs">
                    {formatDate(e.entryDate)}
                    {e.originalDate && (
                      <div className="text-warn">moved from {formatDate(e.originalDate)}</div>
                    )}
                  </Td>
                  <Td>
                    {SOURCE_LABELS[e.sourceType]}
                    {e.sourceNumber && (
                      <div className="font-mono text-xs text-ink-muted">{e.sourceNumber}</div>
                    )}
                    {e.reversesEntryId && <div className="text-xs text-ink-muted">Reversal</div>}
                    {e.reversedByEntryId && <div className="text-xs text-ink-muted">Reversed</div>}
                  </Td>
                  <Td className="text-ink-muted">{e.memo ?? '—'}</Td>
                  <Td className="whitespace-nowrap font-medium tabular-nums">
                    {formatMoney(e.total, currency)}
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
