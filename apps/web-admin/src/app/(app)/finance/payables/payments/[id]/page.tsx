'use client';

import type { SupplierPayment } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useCurrency } from '@/components/finance-fields';
import { ReasonAction } from '@/components/reason-action';
import { StatusBadge } from '@/components/status-badge';
import { Alert, BackLink, Card, Facts, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { SUPPLIER_METHOD_LABELS, useFinanceAccess } from '@/lib/finance';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/queries';

export default function SupplierPaymentPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const access = useFinanceAccess();
  const tenantId = auth.tenant?.tenant.id;
  const currency = useCurrency();
  const qc = useQueryClient();
  const key = ['supplier-payment', tenantId, id];
  const doc = useQuery({
    queryKey: key,
    queryFn: () => api<SupplierPayment>(`/supplier-payments/${id}`),
    enabled: access.payablesRead,
  });
  const [error, setError] = useState<string | null>(null);
  const [voidKey, renewVoidKey] = useIdempotencyKey();
  const voidIt = useMutation({
    mutationFn: (reason: string) =>
      api<SupplierPayment>(`/supplier-payments/${id}/void`, {
        method: 'POST',
        idempotencyKey: voidKey,
        body: { reason },
      }),
    onSuccess: (p) => {
      renewVoidKey();
      qc.setQueryData(key, p);
      for (const k of ['supplier-payments', 'supplier-payables', 'payables-aging', 'gl-accounts'])
        void qc.invalidateQueries({ queryKey: [k, tenantId] });
      setError(null);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.payablesRead) return <Alert>Your role does not include payables.</Alert>;
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const p = doc.data;
  const money = (v: number) => formatMoney(v, currency);
  const supplierLink = auth.can('procurement.read') && auth.has('procurement');

  return (
    <>
      <BackLink href="/finance/payables/payments">Supplier payments</BackLink>
      <PageHeader
        title={`Payment ${p.number}`}
        description={p.supplierName}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={p.status} />
            {access.pay && p.status === 'posted' && (
              <ReasonAction
                label="Void"
                confirmLabel="Void payment"
                placeholder="Why is this payment voided?"
                busy={voidIt.isPending}
                onConfirm={(reason) => voidIt.mutate(reason)}
              />
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {p.status === 'voided' && (
          <Alert>
            Voided {formatDateTime(p.voidedAt)}
            {p.voidReason ? `: ${p.voidReason}` : '.'} Its invoices are open again.
          </Alert>
        )}
        <Card>
          <Facts
            items={[
              [
                'Supplier',
                supplierLink ? (
                  <Link href={`/suppliers/${p.supplierId}`} className="text-brand-700 hover:underline">
                    {p.supplierName}
                  </Link>
                ) : (
                  p.supplierName
                ),
              ],
              ['Paid on', formatDate(p.paidOn)],
              ['Method', SUPPLIER_METHOD_LABELS[p.method]],
              ['Paid from', p.paidFromAccountName ?? '—'],
              ['Amount paid', money(p.amount)],
              ['Credits used', money(p.creditsUsed)],
              ['Reference', p.reference ?? '—'],
              [
                'Recorded',
                <>
                  {formatDateTime(p.createdAt)}
                  {p.createdByName && <div className="text-xs text-ink-muted">{p.createdByName}</div>}
                </>,
              ],
            ]}
          />
          {p.note && <p className="mt-4 text-sm text-ink-muted">{p.note}</p>}
          {access.read && (
            <Link
              href={`/finance/journals?sourceType=supplier_payment&q=${encodeURIComponent(p.number)}`}
              className="mt-4 inline-block text-sm text-brand-700 hover:underline"
            >
              See the journal entries
            </Link>
          )}
        </Card>
        <Card title="Invoices settled">
          <Table head={['Invoice', 'Amount']}>
            {p.allocations.map((a) => (
              <tr key={a.invoiceId}>
                <Td>
                  <Link
                    href={`/procurement/invoices/${a.invoiceId}`}
                    className="font-mono text-xs text-brand-700 hover:underline"
                  >
                    {a.invoiceNumber}
                  </Link>
                </Td>
                <Td className="whitespace-nowrap tabular-nums">{money(a.amount)}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        {p.credits.length > 0 && (
          <Card title="Credits used">
            <Table head={['Purchase return', 'Amount']}>
              {p.credits.map((c) => (
                <tr key={c.returnId}>
                  <Td>
                    <Link
                      href={`/procurement/returns/${c.returnId}`}
                      className="font-mono text-xs text-brand-700 hover:underline"
                    >
                      {c.returnNumber}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap tabular-nums">{money(c.amount)}</Td>
                </tr>
              ))}
            </Table>
          </Card>
        )}
      </div>
    </>
  );
}
