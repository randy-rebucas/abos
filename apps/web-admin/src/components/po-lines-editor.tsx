'use client';

import type { SupplierProduct } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney, moneyInput, parseMoney, parseQty } from '@/lib/format';
import { parseHeads, useListings, useLivestockAccess } from '@/lib/livestock';
import { Badge, Button, EmptyState, Field, Input, Select, Table, Td } from './ui';
import { VariantPicker, variantLabel } from './variant-picker';

export interface PoLine {
  key: string;
  /** Exactly one of a product variant or a livestock species listing. */
  variantId: string | null;
  listingId: string | null;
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
    if (l.listingId) {
      const heads = parseHeads(l.quantity);
      if (heads === null) throw new Error(`Line ${i + 1} (${l.label}): enter whole heads above zero.`);
      const cost = parseMoney(l.unitCost);
      if (cost === null) throw new Error(`Line ${i + 1} (${l.label}): enter the cost per head.`);
      return { listingId: l.listingId, quantity: heads, unitCost: cost };
    }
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
  const livestock = useLivestockAccess();
  const canLivestock = auth.has('livestock.basic') && livestock.read;
  const listings = useListings('', 'active', canLivestock);
  const priceOf = (variantId: string | null) =>
    variantId ? prices.data?.items.find((p) => p.variantId === variantId) : undefined;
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
        excludeIds={lines.flatMap((l) => (l.variantId ? [l.variantId] : []))}
        onPick={(v) => {
          const price = priceOf(v.variantId);
          onChange([
            ...lines,
            {
              key: crypto.randomUUID(),
              variantId: v.variantId,
              listingId: null,
              label: variantLabel(v),
              sku: v.sku,
              stockUnit: v.stockUnit,
              quantity: price?.minOrderQuantity ? String(price.minOrderQuantity) : '',
              unitCost: price ? moneyInput(price.unitCost) : '',
            },
          ]);
        }}
      />
      {canLivestock && (
        <div className="max-w-md">
          <Field label="Add livestock" hint="A species listing, ordered in whole heads at a cost per head.">
            <Select
              value=""
              onChange={(e) => {
                const l = listings.data?.items.find((x) => x.id === e.target.value);
                if (!l) return;
                onChange([
                  ...lines,
                  {
                    key: crypto.randomUUID(),
                    variantId: null,
                    listingId: l.id,
                    label: l.name,
                    sku: l.code,
                    stockUnit: 'heads',
                    quantity: '',
                    unitCost: '',
                  },
                ]);
              }}
            >
              <option value="">Choose a listing…</option>
              {listings.data?.items
                .filter((l) => !lines.some((x) => x.listingId === l.id))
                .map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} · {l.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
      )}
      {lines.length === 0 ? (
        <EmptyState title="No lines added" />
      ) : (
        <>
          <Table head={['Product', 'Quantity', `Unit cost (${currency})`, 'Supplier price', 'Remove']}>
            {lines.map((l) => {
              const price = priceOf(l.variantId);
              return (
                <tr key={l.key}>
                  <Td>
                    <div className="font-medium">
                      {l.label} {l.listingId && <Badge tone="brand">livestock</Badge>}
                    </div>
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
                      inputMode={l.listingId ? 'numeric' : 'decimal'}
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
                      required={l.listingId !== null}
                    />
                  </Td>
                  <Td className="whitespace-nowrap text-xs text-ink-muted">
                    {l.listingId ? (
                      'Per head'
                    ) : price ? (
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
