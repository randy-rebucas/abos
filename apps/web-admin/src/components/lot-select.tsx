'use client';

import type { ProductStock } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatQty } from '@/lib/format';
import { Select } from './ui';

/** A product's stock by variant, warehouse and lot (GET /inventory/products/{id}). */
export function useProductStock(productId: string | null) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['product-stock', tenantId, productId],
    queryFn: () => api<ProductStock>(`/inventory/products/${productId}`),
    enabled: productId !== null,
  });
}

/**
 * Chooses a lot of a lot-tracked variant in a warehouse. Empty means "earliest expiry first",
 * which the API applies when stock leaves.
 */
export function LotSelect({
  productId,
  variantId,
  warehouseId,
  value,
  onChange,
  label = 'Lot',
}: {
  productId: string;
  variantId: string;
  warehouseId: string;
  value: string;
  onChange: (lotId: string) => void;
  label?: string;
}) {
  const stock = useProductStock(productId);
  const lots =
    stock.data?.items.find((i) => i.variantId === variantId && i.warehouseId === warehouseId)?.lots ?? [];
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Earliest expiry first</option>
      {lots.map((l) => (
        <option key={l.lotId} value={l.lotId}>
          {l.code} · exp. {formatDate(l.expiryDate)} · {formatQty(l.onHand)} on hand
        </option>
      ))}
    </Select>
  );
}

/** On hand of a variant in a warehouse, from the product's stock. */
export function OnHand({
  productId,
  variantId,
  warehouseId,
}: {
  productId: string;
  variantId: string;
  warehouseId: string;
}) {
  const stock = useProductStock(productId);
  if (!warehouseId || !stock.data) return <span className="text-ink-faint">—</span>;
  const row = stock.data.items.find((i) => i.variantId === variantId && i.warehouseId === warehouseId);
  return <span>{formatQty(row?.onHand ?? 0)}</span>;
}
