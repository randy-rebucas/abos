'use client';

import type { TrialBalance } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { BranchSelect, useCurrency } from '@/components/finance-fields';
import {
  Alert,
  Button,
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
import { csvMoney, downloadCsv, formatDrCr, monthStartIso, useFinanceAccess } from '@/lib/finance';
import { formatDate, formatMoney, todayIso } from '@/lib/format';

export default function TrialBalancePage() {
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const [from, setFrom] = useState(monthStartIso());
  const [to, setTo] = useState(todayIso());
  const [branchId, setBranchId] = useState('');
  const tb = useQuery({
    queryKey: ['trial-balance', tenantId, from, to, branchId],
    queryFn: () =>
      api<TrialBalance>('/finance/trial-balance', {
        query: { from: from || undefined, to: to || undefined, branchId: branchId || undefined },
      }),
    enabled: access.read,
  });

  if (!access.read) return <Alert>Your role does not include seeing the trial balance.</Alert>;
  const t = tb.data;
  const money = (v: number) => (v === 0 ? '' : formatMoney(v, currency));
  const branchName = auth.tenant?.branches.find((b) => b.id === branchId)?.name;

  const exportCsv = () => {
    if (!t) return;
    downloadCsv(`trial-balance-${t.from ?? 'start'}-to-${t.to}${branchName ? `-${branchName}` : ''}.csv`, [
      ['Code', 'Account', 'Type', 'Opening (Dr+)', 'Debit', 'Credit', 'Closing (Dr+)'],
      ...t.rows.map((r) => [
        r.code,
        r.name,
        r.type,
        csvMoney(r.opening),
        csvMoney(r.debit),
        csvMoney(r.credit),
        csvMoney(r.closing),
      ]),
      [
        '',
        'Totals',
        '',
        csvMoney(t.totals.opening),
        csvMoney(t.totals.debit),
        csvMoney(t.totals.credit),
        csvMoney(t.totals.closing),
      ],
    ]);
  };

  return (
    <>
      <PageHeader
        title="Trial balance"
        description="Every account's opening balance, movements and closing balance for a period. Debit balances are marked Dr, credit balances Cr; in balanced books the closing total is zero."
        actions={
          t && (
            <Button variant="secondary" onClick={exportCsv}>
              <Download className="size-4" aria-hidden /> Download CSV
            </Button>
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
          <Field label="Branch" hint="Lines posted without a branch are left out of a branch's figures">
            <BranchSelect
              emptyLabel="All branches"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            />
          </Field>
        </div>
        {tb.isError ? (
          <Alert>{errorMessage(tb.error)}</Alert>
        ) : tb.isLoading || !t ? (
          <Loading />
        ) : t.rows.length === 0 ? (
          <EmptyState title="Nothing posted in this period" />
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-ink-muted">
              {t.from ? `${formatDate(t.from)} to ${formatDate(t.to)}` : `Up to ${formatDate(t.to)}`}
              {branchName ? `, ${branchName}` : ''}
            </p>
            <Table head={['Code', 'Account', 'Opening', 'Debit', 'Credit', 'Closing']}>
              {t.rows.map((r) => (
                <tr key={r.accountId} className="hover:bg-canvas">
                  <Td className="font-mono text-xs">{r.code}</Td>
                  <Td>
                    <Link
                      href={`/finance/accounts/${r.accountId}`}
                      className="text-brand-700 hover:underline"
                    >
                      {r.name}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap tabular-nums">
                    {r.opening === 0 ? '' : formatDrCr(r.opening, currency)}
                  </Td>
                  <Td className="whitespace-nowrap tabular-nums">{money(r.debit)}</Td>
                  <Td className="whitespace-nowrap tabular-nums">{money(r.credit)}</Td>
                  <Td className="whitespace-nowrap font-medium tabular-nums">
                    {formatDrCr(r.closing, currency)}
                  </Td>
                </tr>
              ))}
              <tr className="font-semibold">
                <Td>{''}</Td>
                <Td>Totals</Td>
                <Td className="whitespace-nowrap tabular-nums">{formatDrCr(t.totals.opening, currency)}</Td>
                <Td className="whitespace-nowrap tabular-nums">{formatMoney(t.totals.debit, currency)}</Td>
                <Td className="whitespace-nowrap tabular-nums">{formatMoney(t.totals.credit, currency)}</Td>
                <Td
                  className={`whitespace-nowrap tabular-nums ${t.totals.closing === 0 ? 'text-success' : 'text-danger'}`}
                >
                  {formatDrCr(t.totals.closing, currency)}
                </Td>
              </tr>
            </Table>
            {t.totals.closing !== 0 && (
              <Alert>
                The closing balances do not add up to zero
                {branchId ? '. With one branch chosen, lines posted without a branch are left out.' : '.'}
              </Alert>
            )}
          </div>
        )}
      </Card>
    </>
  );
}
