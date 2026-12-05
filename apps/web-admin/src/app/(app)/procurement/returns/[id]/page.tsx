'use client';

import type { PurchaseReturn } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Alert, BackLink, Card, Facts, Loading, PageHeader, Table, Td } from '@/components/ui';
import { variantLabel } from '@/components/variant-picker';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney, formatQty } from '@/lib/format';

export default function ReturnPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const doc = useQuery({
    queryKey: ['purchase-return', tenantId, id],
    queryFn: () => api<PurchaseReturn>(`/purchase-returns/${id}`),
  });
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const r = doc.data;
  return (
    <>
      <BackLink href="/procurement/returns">Returns</BackLink>
      <PageHeader title={`Return ${r.number}`} description={`${r.supplierName} · from ${r.warehouseCode}`} />
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              [
                'Goods receipt',
                <Link
                  key="gr"
                  href={`/procurement/receipts/${r.goodsReceiptId}`}
                  className="font-mono text-brand-700 hover:underline"
                >
                  {r.goodsReceiptNumber}
                </Link>,
              ],
              ['Recorded', formatDateTime(r.createdAt)],
              ['Credit due from supplier', formatMoney(r.creditTotal, r.currency)],
              ['Stock value removed', formatMoney(r.stockValue, r.currency)],
              ['Reason', r.reason],
            ]}
          />
          {r.note && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{r.note}</p>}
        </Card>
        <Card title="Lines">
          <Table head={['Product', 'Lot', 'Quantity', 'Credit', 'Stock value']}>
            {r.lines.map((l) => (
              <tr key={l.id}>
                <Td>
                  <div className="font-medium">{variantLabel(l)}</div>
                  <div className="font-mono text-xs text-ink-muted">{l.sku}</div>
                </Td>
                <Td className="font-mono text-xs">{l.lotCode ?? '—'}</Td>
                <Td>{formatQty(l.quantity)}</Td>
                <Td className="whitespace-nowrap">{formatMoney(l.creditValue, r.currency)}</Td>
                <Td className="whitespace-nowrap">{formatMoney(l.stockValue, r.currency)}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
