'use client';

import type { SupplierProduct } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney, moneyInput, parseMoney, parseQty } from '@/lib/format';
import { EmptyState, Input, Table, Td, Button } from './ui';
import { VariantPicker, variantLabel } from './variant-picker';

export interface PoLine {
  key: string;
  variantId: string;
  label: string;
  sku: string;
  stockUnit: string;
  quantity: string;
  /** Empty: the supplier's price. */
  unitCost: string;
}

/** Purchase order lines for the API. Throws a plain Error naming the line on bad input. */
export function poLinesBody(lines: PoLine[]) {
  if (lines.length === 0) throw new Error('Add at least one product.');
  return lines.map((l, i) => {
    const quantity = parseQty(l.quantity);
    if (quantity === null || quantity <= 0)
      throw new Error(`Line ${i + 1} (${l.label}): enter a quantity above zero.`);
    if (!l.unitCost.trim()) return { variantId: l.variantId, quantity };
    const unitCost = parseMoney(l.unitCost);
    if (unitCost === null) throw new Error(`Line ${i + 1} (${l.label}): enter a unit cost such as 120.50.`);
    return { variantId: l.variantId, quantity, unitCost };
  });
}

/** The supplier's prices, to prefill and hint unit costs. */
export function useSupplierPrices(supplierId: string) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['supplier-products', tenantId, supplierId],
    queryFn: () => api<{ items: SupplierProduct[] }>(`/suppliers/${supplierId}/products`),
    enabled: supplierId !== '',
  });
}

export function PoLinesEditor({
  lines,
  onChange,
  supplierId,
}: {
  lines: PoLine[];
  onChange: (lines: PoLine[]) => void;
  supplierId: string;
}) {
  const auth = useAuth();
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const prices = useSupplierPrices(supplierId);
  const priceOf = (variantId: string) => prices.data?.items.find((p) => p.variantId === variantId);
  const set = (key: string, patch: Partial<PoLine>) =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const total = lines.reduce((sum, l) => {
    const q = parseQty(l.quantity);
    const c = l.unitCost.trim() ? parseMoney(l.unitCost) : (priceOf(l.variantId)?.unitCost ?? null);
    return q === null || c === null ? sum : sum + Math.round(q * c);
  }, 0);

  return (
    <div className="space-y-4">
      <VariantPicker
        excludeIds={lines.map((l) => l.variantId)}
        onPick={(v) => {
          const price = priceOf(v.variantId);
          onChange([
            ...lines,
            {
              key: crypto.randomUUID(),
              variantId: v.variantId,
              label: variantLabel(v),
              sku: v.sku,
              stockUnit: v.stockUnit,
              quantity: price?.minOrderQuantity ? String(price.minOrderQuantity) : '',
              unitCost: price ? moneyInput(price.unitCost) : '',
            },
          ]);
        }}
      />
      {lines.length === 0 ? (
        <EmptyState title="No products added" />
      ) : (
        <>
          <Table head={['Product', 'Quantity', `Unit cost (${currency})`, 'Supplier price', 'Remove']}>
            {lines.map((l) => {
              const price = priceOf(l.variantId);
              return (
                <tr key={l.key}>
                  <Td>
                    <div className="font-medium">{l.label}</div>
                    <div className="font-mono text-xs text-ink-muted">
                      {l.sku}
                      {price?.supplierSku && ` · supplier ${price.supplierSku}`}
                    </div>
                  </Td>
                  <Td>
                    <Input
                      aria-label={`Quantity of ${l.sku}`}
                      value={l.quantity}
                      onChange={(e) => set(l.key, { quantity: e.target.value })}
                      inputMode="decimal"
                      placeholder={l.stockUnit}
                      className="w-28"
                      required
                    />
                  </Td>
                  <Td>
                    <Input
                      aria-label={`Unit cost of ${l.sku}`}
                      value={l.unitCost}
                      onChange={(e) => set(l.key, { unitCost: e.target.value })}
                      inputMode="decimal"
                      placeholder={price ? 'Supplier price' : '0.00'}
                      className="w-32"
                    />
                  </Td>
                  <Td className="whitespace-nowrap text-xs text-ink-muted">
                    {price ? (
                      <>
                        {formatMoney(price.unitCost, currency)}
                        {price.minOrderQuantity !== null && <div>min. {price.minOrderQuantity}</div>}
                      </>
                    ) : (
                      'None recorded'
                    )}
                  </Td>
                  <Td>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Remove ${l.sku}`}
                      onClick={() => onChange(lines.filter((x) => x.key !== l.key))}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  </Td>
                </tr>
              );
            })}
          </Table>
          <p className="text-right text-sm">
            Estimated total <span className="font-semibold">{formatMoney(total, currency)}</span>
          </p>
        </>
      )}
    </div>
  );
}
