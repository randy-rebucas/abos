'use client';

import { ADJUSTMENT_REASONS, type Adjustment } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { Alert, BackLink, Card, Facts, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney, formatQty } from '@/lib/format';

export default function AdjustmentPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const doc = useQuery({
    queryKey: ['adjustment', tenantId, id],
    queryFn: () => api<Adjustment>(`/inventory/adjustments/${id}`),
  });
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const a = doc.data;
  return (
    <>
      <BackLink href="/inventory/adjustments">Adjustments</BackLink>
      <PageHeader title={`Adjustment ${a.number}`} description={ADJUSTMENT_REASONS[a.reason].label} />
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              ['Warehouse', a.warehouseCode],
              ['Posted', formatDateTime(a.createdAt)],
              ['By', a.createdByName ?? '—'],
              ['Value', formatMoney(a.totalValue, a.currency)],
            ]}
          />
          {a.note && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{a.note}</p>}
        </Card>
        <Card title="Lines">
          <Table head={['Product', 'Lot', 'Change', 'Value']}>
            {a.lines.map((l) => (
              <tr key={l.id}>
                <Td>
                  <div className="font-medium">{l.productName}</div>
                  <div className="text-xs text-ink-muted">
                    <span className="font-mono">{l.sku}</span>
                    {l.variantName && ` · ${l.variantName}`}
                  </div>
                </Td>
                <Td className="text-xs">
                  {l.lotCode ? (
                    <>
                      <span className="font-mono">{l.lotCode}</span> · exp. {formatDate(l.expiryDate)}
                    </>
                  ) : (
                    '—'
                  )}
                </Td>
                <Td
                  className={`whitespace-nowrap font-medium ${l.quantity < 0 ? 'text-danger' : 'text-success'}`}
                >
                  {l.quantity > 0 ? '+' : ''}
                  {formatQty(l.quantity, l.stockUnit)}
                </Td>
                <Td className="whitespace-nowrap">{formatMoney(l.value, a.currency)}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
