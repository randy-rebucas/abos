'use client';

import type { AgingReport } from '@abos/contracts';
import { AGING_BUCKETS } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { type CollectionFilter, CollectionsTable } from '@/components/customer-payments';
import { Alert, Badge, Card, EmptyState, Input, Loading, PageHeader, Select } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AGING_LABELS, useCrmAccess } from '@/lib/crm';
import { formatDate, formatMoney } from '@/lib/format';

export default function ReceivablesPage() {
  const access = useCrmAccess();
  if (!access.wholesale) {
    return (
      <EmptyState title="Receivables are part of the wholesale feature">
        It is not in this business&apos;s plan.
      </EmptyState>
    );
  }
  return (
    <>
      <PageHeader
        title="Receivables"
        description="What customers owe on account, by how long it is overdue, and the payments received."
      />
      <div className="space-y-6">
        <AgingCard />
        <CollectionsCard />
      </div>
    </>
  );
}

function AgingCard() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const money = (v: number | null) => formatMoney(v, currency);
  const [asOf, setAsOf] = useState('');
  const report = useQuery({
    queryKey: ['receivables-aging', tenantId, asOf],
    queryFn: () => api<AgingReport>('/receivables/aging', { query: { asOf: asOf || undefined } }),
  });
  const r = report.data;
  const cell = 'px-3 py-2.5 text-right tabular-nums whitespace-nowrap';
  return (
    <Card
      title={r ? `Aging as of ${formatDate(r.asOf)}` : 'Aging'}
      actions={
        <label className="flex items-center gap-2 whitespace-nowrap text-sm text-ink-muted">
          As of
          <Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} className="w-40" />
        </label>
      }
    >
      {report.isError ? (
        <Alert>{errorMessage(report.error)}</Alert>
      ) : !r ? (
        <Loading />
      ) : r.customers.length === 0 ? (
        <EmptyState title="No customer owes anything" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-xs uppercase tracking-wide text-ink-muted">
                <th className="px-3 py-2 font-medium">Customer</th>
                <th className="px-3 py-2 text-right font-medium">Credit limit</th>
                {AGING_BUCKETS.map((b) => (
                  <th key={b} className="px-3 py-2 text-right font-medium">
                    {AGING_LABELS[b]}
                  </th>
                ))}
                <th className="px-3 py-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {r.customers.map((c) => (
                <tr key={c.customerId} className="hover:bg-canvas">
                  <td className="px-3 py-2.5">
                    <Link
                      href={`/customers/${c.customerId}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {c.name}
                    </Link>{' '}
                    <span className="font-mono text-xs text-ink-muted">{c.code}</span>{' '}
                    {c.creditHold && <Badge tone="danger">on hold</Badge>}
                  </td>
                  <td className={`${cell} text-ink-muted`}>
                    {c.creditLimit === null ? '—' : money(c.creditLimit)}
                  </td>
                  {AGING_BUCKETS.map((b) => (
                    <td key={b} className={`${cell} ${b !== 'current' && c[b] > 0 ? 'text-danger' : ''}`}>
                      {c[b] === 0 ? '—' : money(c[b])}
                    </td>
                  ))}
                  <td className={`${cell} font-medium`}>{money(c.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line font-semibold">
                <td className="px-3 py-2.5">Total ({r.customers.length})</td>
                <td />
                {AGING_BUCKETS.map((b) => (
                  <td key={b} className={cell}>
                    {money(r.totals[b])}
                  </td>
                ))}
                <td className={cell}>{money(r.totals.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Card>
  );
}

function CollectionsCard() {
  const [status, setStatus] = useState<'' | 'posted' | 'voided'>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const filter: CollectionFilter = {
    status: status || undefined,
    from: from || undefined,
    to: to || undefined,
  };
  return (
    <Card
      title="Collections"
      description="Payments received on customer accounts. Record a payment from the customer's Account section."
      actions={
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
            className="w-36"
          >
            <option value="">Any status</option>
            <option value="posted">Posted</option>
            <option value="voided">Voided</option>
          </Select>
          <label className="flex items-center gap-2">
            From
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" />
          </label>
          <label className="flex items-center gap-2">
            To
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" />
          </label>
        </div>
      }
    >
      <CollectionsTable filter={filter} showCustomer />
    </Card>
  );
}
