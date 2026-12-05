'use client';

import type { SupplierInvoice } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ReasonAction } from '@/components/reason-action';
import { StatusBadge } from '@/components/status-badge';
import { Alert, BackLink, Card, EmptyState, Facts, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const key = ['supplier-invoice', tenantId, id];
  const doc = useQuery({ queryKey: key, queryFn: () => api<SupplierInvoice>(`/supplier-invoices/${id}`) });
  const [error, setError] = useState<string | null>(null);
  const voidIt = useMutation({
    mutationFn: (reason: string) =>
      api<SupplierInvoice>(`/supplier-invoices/${id}/void`, { method: 'POST', body: { reason } }),
    onSuccess: (i) => {
      qc.setQueryData(key, i);
      void qc.invalidateQueries({ queryKey: ['supplier-invoices', tenantId] });
      void qc.invalidateQueries({ queryKey: ['goods-receipts', tenantId] });
      setError(null);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const i = doc.data;

  return (
    <>
      <BackLink href="/procurement/invoices">Supplier invoices</BackLink>
      <PageHeader
        title={`Invoice ${i.number}`}
        description={i.supplierName}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={i.status} />
            {i.status === 'recorded' && auth.can('procurement.manage') && (
              <ReasonAction
                label="Void"
                confirmLabel="Void invoice"
                busy={voidIt.isPending}
                onConfirm={(reason) => voidIt.mutate(reason)}
              />
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {i.status === 'void' && <Alert kind="info">Void: {i.voidReason ?? 'no reason recorded'}.</Alert>}
        {i.status === 'recorded' && i.difference !== 0 && (
          <Alert kind="info">
            The invoice subtotal differs from the receipts by {formatMoney(i.difference, i.currency)}. Check
            prices and quantities with the supplier.
          </Alert>
        )}
        <Card>
          <Facts
            items={[
              [
                'Supplier',
                <Link key="s" href={`/suppliers/${i.supplierId}`} className="text-brand-700 hover:underline">
                  {i.supplierName}
                </Link>,
              ],
              ['Invoice date', formatDate(i.invoiceDate)],
              ['Due', formatDate(i.dueDate)],
              ['Recorded', formatDateTime(i.createdAt)],
              ['Subtotal', formatMoney(i.subtotal, i.currency)],
              ['Tax', formatMoney(i.taxAmount, i.currency)],
              ['Total', formatMoney(i.total, i.currency)],
              ['Difference', formatMoney(i.difference, i.currency)],
            ]}
          />
          {i.note && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{i.note}</p>}
        </Card>
        <Card
          title="Receipts billed"
          description={`Receipts total ${formatMoney(i.receiptsTotal, i.currency)}`}
        >
          {i.receipts.length === 0 ? (
            <EmptyState title="No receipts linked" />
          ) : (
            <Table head={['Receipt', 'Total']}>
              {i.receipts.map((r) => (
                <tr key={r.id}>
                  <Td>
                    <Link
                      href={`/procurement/receipts/${r.id}`}
                      className="font-mono text-xs text-brand-700 hover:underline"
                    >
                      {r.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap">{formatMoney(r.total, i.currency)}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
