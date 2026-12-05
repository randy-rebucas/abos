'use client';

import type { AccountLedger } from '@abos/contracts';
import { DEBIT_NORMAL } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { BranchSelect, useCurrency } from '@/components/finance-fields';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Badge,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { monthStartIso, SOURCE_LABELS, subtypeLabel, useFinanceAccess } from '@/lib/finance';
import { formatDate, formatMoney, todayIso } from '@/lib/format';

export default function AccountLedgerPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Ledger />
    </Suspense>
  );
}

/** ?from, ?to and ?branchId set the starting filters (the reports link here with their period). */
function Ledger() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const [from, setFrom] = useState(params.get('from') ?? monthStartIso());
  const [to, setTo] = useState(params.get('to') || todayIso());
  const [branchId, setBranchId] = useState(params.get('branchId') ?? '');
  const ledger = useQuery({
    queryKey: ['account-ledger', tenantId, id, from, to, branchId],
    queryFn: () =>
      api<AccountLedger>(`/gl-accounts/${id}/ledger`, {
        query: { from: from || undefined, to: to || undefined, branchId: branchId || undefined },
      }),
    enabled: access.read,
  });

  if (!access.read) return <Alert>Your role does not include seeing account ledgers.</Alert>;
  const l = ledger.data;
  const money = (v: number) => (v === 0 ? '' : formatMoney(v, currency));

  return (
    <>
      <BackLink href="/finance/accounts">Chart of accounts</BackLink>
      <PageHeader
        title={l ? `${l.account.code} ${l.account.name}` : 'Account ledger'}
        description={
          l
            ? `${subtypeLabel(l.account.subtype)}. Balances are shown as ${
                DEBIT_NORMAL.includes(l.account.type) ? 'debits less credits' : 'credits less debits'
              }.`
            : undefined
        }
        actions={
          l && (
            <div className="flex items-center gap-2">
              {l.account.systemKey && <Badge tone="brand">System</Badge>}
              <StatusBadge status={l.account.status} />
            </div>
          )
        }
      />
      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <Field label="From" hint="Empty: from the first entry">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Branch">
            <BranchSelect
              emptyLabel="All branches"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            />
          </Field>
        </div>
        {ledger.isError ? (
          <Alert>{errorMessage(ledger.error)}</Alert>
        ) : ledger.isLoading || !l ? (
          <Loading />
        ) : (
          <div className="space-y-4">
            {l.truncated && (
              <Alert kind="info">
                More than 1,000 lines fall in this period; only the first 1,000 are listed. Choose a shorter
                period to see the rest. The closing balance covers the whole period.
              </Alert>
            )}
            <Table head={['Date', 'Entry', 'Source', 'Memo', 'Branch', 'Debit', 'Credit', 'Balance']}>
              <tr className="font-medium">
                <Td>{l.from ? formatDate(l.from) : ''}</Td>
                <Td>Opening balance</Td>
                <Td>{''}</Td>
                <Td>{''}</Td>
                <Td>{''}</Td>
                <Td>{''}</Td>
                <Td>{''}</Td>
                <Td className="whitespace-nowrap tabular-nums">{formatMoney(l.opening, currency)}</Td>
              </tr>
              {l.lines.map((x, i) => (
                <tr key={`${x.entryId}-${i}`} className="hover:bg-canvas">
                  <Td className="whitespace-nowrap text-xs">{formatDate(x.entryDate)}</Td>
                  <Td className="whitespace-nowrap">
                    <Link
                      href={`/finance/journals/${x.entryId}`}
                      className="font-mono text-xs text-brand-700 hover:underline"
                    >
                      {x.number}
                    </Link>
                  </Td>
                  <Td className="text-xs">
                    {SOURCE_LABELS[x.sourceType]}
                    {x.sourceNumber && <div className="font-mono text-ink-muted">{x.sourceNumber}</div>}
                  </Td>
                  <Td className="text-xs text-ink-muted">{x.memo ?? ''}</Td>
                  <Td className="text-xs text-ink-muted">{x.branchName ?? ''}</Td>
                  <Td className="whitespace-nowrap tabular-nums">{money(x.debit)}</Td>
                  <Td className="whitespace-nowrap tabular-nums">{money(x.credit)}</Td>
                  <Td className="whitespace-nowrap tabular-nums">{formatMoney(x.balance, currency)}</Td>
                </tr>
              ))}
              <tr className="font-medium">
                <Td>{formatDate(l.to)}</Td>
                <Td>Closing balance</Td>
                <Td>{''}</Td>
                <Td>{''}</Td>
                <Td>{''}</Td>
                <Td>{''}</Td>
                <Td>{''}</Td>
                <Td className="whitespace-nowrap tabular-nums">{formatMoney(l.closing, currency)}</Td>
              </tr>
            </Table>
            {l.lines.length === 0 && <EmptyState title="Nothing posted to this account in the period" />}
          </div>
        )}
      </Card>
    </>
  );
}
