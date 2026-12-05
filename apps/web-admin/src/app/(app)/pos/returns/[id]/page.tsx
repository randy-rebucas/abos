'use client';

import type { SaleReturn } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useReceiptPrinter } from '@/components/receipt';
import { Alert, BackLink, Badge, Button, Card, Facts, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney, formatQty } from '@/lib/format';
import { refundSplit } from '@/lib/pos';

export default function SaleReturnPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const doc = useQuery({
    queryKey: ['sale-return', tenantId, id],
    queryFn: () => api<SaleReturn>(`/sale-returns/${id}`),
  });
  const printer = useReceiptPrinter();

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const r = doc.data;
  const money = (v: number) => formatMoney(v, r.currency);

  return (
    <>
      <BackLink href={`/pos/sales/${r.saleId}`}>Invoice {r.saleInvoiceNumber}</BackLink>
      <PageHeader
        title={`Return ${r.returnNumber}`}
        description={`Terminal ${r.terminalCode} · ${formatDateTime(r.createdAt)} · ${r.createdByName ?? 'unknown'}`}
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              busy={printer.printing}
              onClick={() => void printer.print('return', r.id)}
            >
              <Printer className="size-4" aria-hidden /> Print
            </Button>
            <Link
              href={`/pos/print/return/${r.id}`}
              target="_blank"
              className="text-sm text-brand-700 hover:underline"
            >
              Receipt page
            </Link>
          </div>
        }
      />
      <div className="space-y-6">
        {printer.error && <Alert>{printer.error}</Alert>}
        <Card>
          <Facts
            items={[
              ['Refund', <span className="font-semibold">{money(r.refundTotal)}</span>],
              ['Paid back', refundSplit(r, money)],
              ...(r.pointsReversed > 0
                ? ([['Points earned taken back', String(r.pointsReversed)]] as [string, string][])
                : []),
              ['Reference', r.refundReference ?? '—'],
              [
                'Original invoice',
                <Link href={`/pos/sales/${r.saleId}`} className="font-mono text-brand-700 hover:underline">
                  {r.saleInvoiceNumber}
                </Link>,
              ],
              ['VATable sales', money(r.vatableSales)],
              ['VAT', money(r.vatAmount)],
              ['VAT-exempt sales', money(r.vatExemptSales)],
              ['Zero-rated sales', money(r.zeroRatedSales)],
            ]}
          />
          <p className="mt-4 text-sm">
            <span className="text-ink-muted">Reason:</span> {r.reason}
          </p>
        </Card>
        <Card title="Returned items">
          <Table head={['Item', 'Quantity', 'Refund', 'Stock']}>
            {r.lines.map((l) => (
              <tr key={l.id}>
                <Td>
                  <div className="font-medium">{l.description}</div>
                  <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
                </Td>
                <Td>{formatQty(l.quantity)}</Td>
                <Td className="whitespace-nowrap">{money(l.amount)}</Td>
                <Td>
                  {l.requarantineBatchId ? (
                    <span className="space-y-0.5">
                      <Badge tone="warn">back in quarantine</Badge>
                      <Link
                        href={`/livestock/batches/${l.requarantineBatchId}`}
                        className="block text-xs text-brand-700 hover:underline"
                      >
                        Open batch
                      </Link>
                    </span>
                  ) : l.restock ? (
                    <Badge tone="success">restocked</Badge>
                  ) : (
                    <Badge tone="warn">written off</Badge>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
      {printer.area}
    </>
  );
}
