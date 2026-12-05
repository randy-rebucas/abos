'use client';

import Link from 'next/link';
import { errorMessage } from '@/lib/api';
import { formatDate, formatMoney, formatQty } from '@/lib/format';
import { useProductStock } from './lot-select';
import { Alert, Card, EmptyState, Loading, Table, Td } from './ui';

/** A product's stock by variant and warehouse, with its lots, for the product page. */
export function ProductStockCard({ productId, stockUnit }: { productId: string; stockUnit: string }) {
  const stock = useProductStock(productId);
  const items = stock.data?.items ?? [];
  const currency = stock.data?.currency ?? 'PHP';
  return (
    <Card
      title="Stock"
      description="On hand per variant and warehouse, at weighted average cost."
      actions={
        <Link href="/inventory/movements" className="text-sm text-brand-700 hover:underline">
          Stock movements
        </Link>
      }
    >
      {stock.isError ? (
        <Alert>{errorMessage(stock.error)}</Alert>
      ) : stock.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <EmptyState title="No stock recorded for this product" />
      ) : (
        <Table head={['Variant', 'Warehouse', 'On hand', 'Avg cost', 'Value', 'Reorder at', 'Lots']}>
          {items.map((i) => (
            <tr key={`${i.variantId}:${i.warehouseId}`}>
              <Td>
                <span className="font-mono text-xs">{i.sku}</span>
                {i.variantName && <div className="text-xs text-ink-muted">{i.variantName}</div>}
              </Td>
              <Td>
                <span className="font-mono text-xs">{i.warehouseCode}</span>
                <div className="text-xs text-ink-muted">{i.warehouseName}</div>
              </Td>
              <Td className="whitespace-nowrap">{formatQty(i.onHand, stockUnit)}</Td>
              <Td className="whitespace-nowrap">{formatMoney(i.averageCost, currency)}</Td>
              <Td className="whitespace-nowrap">{formatMoney(i.value, currency)}</Td>
              <Td>
                {i.reorderLevel === null ? (
                  <span className="text-ink-faint">—</span>
                ) : (
                  formatQty(i.reorderLevel)
                )}
              </Td>
              <Td className="text-xs">
                {i.lots.length === 0 ? (
                  <span className="text-ink-faint">—</span>
                ) : (
                  <ul className="space-y-0.5">
                    {i.lots.map((l) => (
                      <li key={l.lotId}>
                        <span className="font-mono">{l.code}</span> · exp. {formatDate(l.expiryDate)} ·{' '}
                        {formatQty(l.onHand)}
                      </li>
                    ))}
                  </ul>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
