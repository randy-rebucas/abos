'use client';

import type { PayablesAgingReport } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { useCurrency } from '@/components/finance-fields';
import { PayablesNav } from '@/components/supplier-payables';
import { Alert, Card, EmptyState, Field, Input, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { PAYABLE_BUCKET_LABELS, PAYABLE_BUCKETS, useFinanceAccess } from '@/lib/finance';
import { formatDate, formatMoney, todayIso } from '@/lib/format';

export default function PayablesPage() {
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const [asOf, setAsOf] = useState(todayIso());
  const report = useQuery({
    queryKey: ['payables-aging', tenantId, asOf],
    queryFn: () => api<PayablesAgingReport>('/payables/aging', { query: { asOf: asOf || undefined } }),
    enabled: access.payablesRead,
  });
  const money = (v: number) => (v === 0 ? '—' : formatMoney(v, currency));
  const supplierLinks = auth.can('procurement.read') && auth.has('procurement');

  if (!access.payablesRead) return <Alert>Your role does not include payables.</Alert>;
  const r = report.data;
  const totalCredits = r?.suppliers.reduce((t, s) => t + s.credits, 0) ?? 0;
  return (
    <>
      <PageHeader
        title="Payables"
        description="What the business owes suppliers on recorded invoices, less credits from purchase returns, and unpaid expense bills."
      />
      <PayablesNav />
      <div className="space-y-6">
        <div className="max-w-xs">
          <Field label="As of">
            <Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </Field>
        </div>
        {report.isError ? (
          <Alert>{errorMessage(report.error)}</Alert>
        ) : report.isLoading || !r ? (
          <Loading />
        ) : (
          <>
            <Card title="Suppliers" description="Open invoices by how far past their due date they are.">
              {r.suppliers.length === 0 ? (
                <EmptyState title="Nothing owed to suppliers" />
              ) : (
                <Table
                  head={[
                    'Supplier',
                    ...PAYABLE_BUCKETS.map((b) => PAYABLE_BUCKET_LABELS[b]),
                    'Open invoices',
                    'Credits',
                    'Net owed',
                    ...(access.pay ? [''] : []),
                  ]}
                >
                  {r.suppliers.map((s) => (
                    <tr key={s.supplierId} className="hover:bg-canvas">
                      <Td>
                        {supplierLinks ? (
                          <Link
                            href={`/suppliers/${s.supplierId}`}
                            className="font-medium text-brand-700 hover:underline"
                          >
                            {s.name}
                          </Link>
                        ) : (
                          <span className="font-medium">{s.name}</span>
                        )}
                        <div className="font-mono text-xs text-ink-muted">{s.code}</div>
                      </Td>
                      {PAYABLE_BUCKETS.map((b) => (
                        <Td
                          key={b}
                          className={`whitespace-nowrap tabular-nums ${b !== 'current' && s[b] > 0 ? 'text-danger' : ''}`}
                        >
                          {money(s[b])}
                        </Td>
                      ))}
                      <Td className="whitespace-nowrap tabular-nums">{formatMoney(s.total, currency)}</Td>
                      <Td className="whitespace-nowrap tabular-nums">
                        {s.credits ? `−${formatMoney(s.credits, currency)}` : '—'}
                      </Td>
                      <Td className="whitespace-nowrap font-medium tabular-nums">
                        {formatMoney(s.total - s.credits, currency)}
                      </Td>
                      {access.pay && (
                        <Td>
                          <Link
                            href={`/finance/payables/pay?supplier=${s.supplierId}`}
                            className="whitespace-nowrap text-sm text-brand-700 hover:underline"
                          >
                            Pay
                          </Link>
                        </Td>
                      )}
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <Td>Totals</Td>
                    {PAYABLE_BUCKETS.map((b) => (
                      <Td key={b} className="whitespace-nowrap tabular-nums">
                        {money(r.totals[b])}
                      </Td>
                    ))}
                    <Td className="whitespace-nowrap tabular-nums">
                      {formatMoney(r.totals.total, currency)}
                    </Td>
                    <Td className="whitespace-nowrap tabular-nums">
                      {totalCredits ? `−${formatMoney(totalCredits, currency)}` : '—'}
                    </Td>
                    <Td className="whitespace-nowrap tabular-nums">
                      {formatMoney(r.totals.total - totalCredits, currency)}
                    </Td>
                    {access.pay && <Td>{''}</Td>}
                  </tr>
                </Table>
              )}
            </Card>
            <Card
              title="Unpaid bills"
              description={`Expenses recorded to pay later. Total ${formatMoney(r.bills.aging.total, currency)}.`}
            >
              {r.bills.items.length === 0 ? (
                <EmptyState title="No unpaid bills" />
              ) : (
                <Table head={['Number', 'Paid to', 'Due', 'Amount', 'Overdue']}>
                  {r.bills.items.map((b) => (
                    <tr key={b.expenseId} className="hover:bg-canvas">
                      <Td>
                        {access.expensesRead ? (
                          <Link
                            href={`/finance/expenses/${b.expenseId}`}
                            className="font-mono text-xs font-medium text-brand-700 hover:underline"
                          >
                            {b.number}
                          </Link>
                        ) : (
                          <span className="font-mono text-xs">{b.number}</span>
                        )}
                      </Td>
                      <Td>{b.supplierName ?? b.payee ?? '—'}</Td>
                      <Td className="whitespace-nowrap text-xs">
                        {b.dueDate ? formatDate(b.dueDate) : 'No due date'}
                      </Td>
                      <Td className="whitespace-nowrap font-medium tabular-nums">
                        {formatMoney(b.amount, currency)}
                      </Td>
                      <Td className={`text-xs ${b.daysOverdue > 0 ? 'text-danger' : 'text-ink-muted'}`}>
                        {b.daysOverdue > 0 ? `${b.daysOverdue} days` : 'not yet due'}
                      </Td>
                    </tr>
                  ))}
                </Table>
              )}
            </Card>
          </>
        )}
      </div>
    </>
  );
}
