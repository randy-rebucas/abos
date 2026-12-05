'use client';

import { ADJUSTMENT_REASONS, type Adjustment, type AdjustmentReason } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { LotSelect, OnHand } from '@/components/lot-select';
import {
  Alert,
  BackLink,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { type PickedVariant, VariantPicker, variantLabel } from '@/components/variant-picker';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { parseMoney, parseQty } from '@/lib/format';
import { useIdempotencyKey, useWarehouses } from '@/lib/queries';

interface Line {
  key: number;
  variant: PickedVariant;
  direction: 'in' | 'out';
  quantity: string;
  unitCost: string;
  lotId: string;
  lotCode: string;
  expiryDate: string;
}

const REASONS = Object.entries(ADJUSTMENT_REASONS) as [
  AdjustmentReason,
  (typeof ADJUSTMENT_REASONS)[AdjustmentReason],
][];

let nextKey = 1;

export default function NewAdjustmentPage() {
  const auth = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [reason, setReason] = useState<AdjustmentReason>('correction');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [idemKey] = useIdempotencyKey();
  const fixed = ADJUSTMENT_REASONS[reason].direction;

  const directionOf = (l: Line) => (fixed === 'both' ? l.direction : fixed);

  const post = useMutation({
    mutationFn: () => {
      if (!warehouseId) throw new Error('Choose a warehouse.');
      if (lines.length === 0) throw new Error('Add at least one product.');
      const body = lines.map((l, i) => {
        const name = variantLabel(l.variant);
        const qty = parseQty(l.quantity);
        if (qty === null || qty <= 0)
          throw new Error(`Line ${i + 1} (${name}): enter a quantity above zero.`);
        const dir = directionOf(l);
        const line: Record<string, unknown> = {
          variantId: l.variant.variantId,
          quantity: dir === 'in' ? qty : -qty,
        };
        if (dir === 'in') {
          if (l.unitCost.trim()) {
            const cost = parseMoney(l.unitCost);
            if (cost === null) throw new Error(`Line ${i + 1} (${name}): enter a cost such as 120.50.`);
            line.unitCost = cost;
          } else if (reason === 'opening') {
            throw new Error(`Line ${i + 1} (${name}): opening stock needs a cost per unit.`);
          }
          if (l.variant.trackExpiry) {
            if (!l.lotCode.trim() || !l.expiryDate)
              throw new Error(`Line ${i + 1} (${name}): enter the lot code and expiry date.`);
            line.lot = { code: l.lotCode.trim(), expiryDate: l.expiryDate };
          }
        } else if (l.variant.trackExpiry && l.lotId) {
          line.lotId = l.lotId;
        }
        return line;
      });
      return api<Adjustment>('/inventory/adjustments', {
        method: 'POST',
        body: { warehouseId, reason, note: note.trim() || null, lines: body },
        idempotencyKey: idemKey,
      });
    },
    onSuccess: async (a) => {
      await qc.invalidateQueries({ queryKey: ['stock', tenantId] });
      await qc.invalidateQueries({ queryKey: ['product-stock', tenantId] });
      router.push(`/inventory/adjustments/${a.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!auth.can('inventory.adjust')) return <Alert>You need the stock adjustment permission.</Alert>;

  const setLine = (key: number, patch: Partial<Line>) =>
    setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <>
      <BackLink href="/inventory/adjustments">Adjustments</BackLink>
      <PageHeader
        title="New stock adjustment"
        description="Posting changes stock immediately and cannot be undone; correct mistakes with another adjustment."
      />
      <form
        className="space-y-6"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setError(null);
          post.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Card>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Warehouse">
              <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} required>
                <option value="">Choose…</option>
                {warehouses.data?.items
                  .filter((w) => w.status === 'active')
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} · {w.name}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field
              label="Reason"
              hint={
                fixed === 'in'
                  ? 'This reason adds stock.'
                  : fixed === 'out'
                    ? 'This reason removes stock.'
                    : 'Choose per line whether stock is added or removed.'
              }
            >
              <Select value={reason} onChange={(e) => setReason(e.target.value as AdjustmentReason)}>
                {REASONS.map(([value, r]) => (
                  <option key={value} value={value}>
                    {r.label}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Note">
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} />
              </Field>
            </div>
          </div>
        </Card>

        <Card title="Products">
          <div className="space-y-4">
            <VariantPicker
              excludeIds={lines.map((l) => l.variant.variantId)}
              onPick={(v) =>
                setLines([
                  ...lines,
                  {
                    key: nextKey++,
                    variant: v,
                    direction: 'in',
                    quantity: '',
                    unitCost: '',
                    lotId: '',
                    lotCode: '',
                    expiryDate: '',
                  },
                ])
              }
            />
            {lines.length === 0 ? (
              <EmptyState title="No products added">Search above to add the products to adjust.</EmptyState>
            ) : (
              <Table head={['Product', 'On hand', 'Change', 'Quantity', 'Cost and lot', 'Remove']}>
                {lines.map((l) => {
                  const dir = directionOf(l);
                  return (
                    <tr key={l.key}>
                      <Td>
                        <div className="font-medium">{variantLabel(l.variant)}</div>
                        <div className="font-mono text-xs text-ink-muted">{l.variant.sku}</div>
                      </Td>
                      <Td>
                        <OnHand
                          productId={l.variant.productId}
                          variantId={l.variant.variantId}
                          warehouseId={warehouseId}
                        />
                      </Td>
                      <Td>
                        {fixed === 'both' ? (
                          <Select
                            aria-label="Add or remove"
                            value={l.direction}
                            onChange={(e) => setLine(l.key, { direction: e.target.value as 'in' | 'out' })}
                            className="w-28"
                          >
                            <option value="in">Add</option>
                            <option value="out">Remove</option>
                          </Select>
                        ) : fixed === 'in' ? (
                          'Add'
                        ) : (
                          'Remove'
                        )}
                      </Td>
                      <Td>
                        <Input
                          aria-label={`Quantity of ${l.variant.sku}`}
                          value={l.quantity}
                          onChange={(e) => setLine(l.key, { quantity: e.target.value })}
                          inputMode="decimal"
                          placeholder={l.variant.stockUnit}
                          className="w-28"
                          required
                        />
                      </Td>
                      <Td>
                        {dir === 'in' ? (
                          <div className="space-y-2">
                            <Input
                              aria-label={`Cost per unit of ${l.variant.sku}`}
                              value={l.unitCost}
                              onChange={(e) => setLine(l.key, { unitCost: e.target.value })}
                              inputMode="decimal"
                              placeholder={
                                reason === 'opening'
                                  ? `Cost per unit (${currency})`
                                  : 'Cost: average if empty'
                              }
                              required={reason === 'opening'}
                              className="w-48"
                            />
                            {l.variant.trackExpiry && (
                              <div className="flex gap-2">
                                <Input
                                  aria-label="Lot code"
                                  placeholder="Lot code"
                                  value={l.lotCode}
                                  onChange={(e) => setLine(l.key, { lotCode: e.target.value })}
                                  maxLength={40}
                                  required
                                  className="w-32"
                                />
                                <Input
                                  aria-label="Expiry date"
                                  type="date"
                                  value={l.expiryDate}
                                  onChange={(e) => setLine(l.key, { expiryDate: e.target.value })}
                                  required
                                  className="w-40"
                                />
                              </div>
                            )}
                          </div>
                        ) : l.variant.trackExpiry ? (
                          warehouseId ? (
                            <LotSelect
                              productId={l.variant.productId}
                              variantId={l.variant.variantId}
                              warehouseId={warehouseId}
                              value={l.lotId}
                              onChange={(lotId) => setLine(l.key, { lotId })}
                            />
                          ) : (
                            <span className="text-xs text-ink-muted">Choose a warehouse to pick a lot</span>
                          )
                        ) : (
                          <span className="text-xs text-ink-muted">Removed at average cost</span>
                        )}
                      </Td>
                      <Td>
                        <Button
                          type="button"
                          variant="ghost"
                          aria-label={`Remove ${l.variant.sku}`}
                          onClick={() => setLines(lines.filter((x) => x.key !== l.key))}
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </Button>
                      </Td>
                    </tr>
                  );
                })}
              </Table>
            )}
          </div>
        </Card>
        <div className="flex gap-2">
          <Button type="submit" busy={post.isPending}>
            Post adjustment
          </Button>
          <Button type="button" variant="secondary" onClick={() => router.push('/inventory/adjustments')}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
