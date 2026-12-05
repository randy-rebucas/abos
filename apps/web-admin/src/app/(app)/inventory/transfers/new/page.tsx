'use client';

import type { Transfer } from '@abos/contracts';
import { useMutation } from '@tanstack/react-query';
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
import { parseQty } from '@/lib/format';
import { useIdempotencyKey, useWarehouses } from '@/lib/queries';

interface Line {
  key: number;
  variant: PickedVariant;
  quantity: string;
  lotId: string;
}

let nextKey = 1;

export default function NewTransferPage() {
  const auth = useAuth();
  const router = useRouter();
  const warehouses = useWarehouses();
  const [fromWarehouseId, setFrom] = useState('');
  const [toWarehouseId, setTo] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [idemKey] = useIdempotencyKey();

  const create = useMutation({
    mutationFn: () => {
      if (!fromWarehouseId || !toWarehouseId) throw new Error('Choose both warehouses.');
      if (fromWarehouseId === toWarehouseId) throw new Error('Choose two different warehouses.');
      if (lines.length === 0) throw new Error('Add at least one product.');
      const body = lines.map((l, i) => {
        const qty = parseQty(l.quantity);
        if (qty === null || qty <= 0)
          throw new Error(`Line ${i + 1} (${variantLabel(l.variant)}): enter a quantity above zero.`);
        return { variantId: l.variant.variantId, quantity: qty, lotId: l.lotId || null };
      });
      return api<Transfer>('/inventory/transfers', {
        method: 'POST',
        body: { fromWarehouseId, toWarehouseId, note: note.trim() || null, lines: body },
        idempotencyKey: idemKey,
      });
    },
    onSuccess: (t) => router.push(`/inventory/transfers/${t.id}`),
    onError: (e) => setError(failureMessage(e)),
  });

  if (!auth.can('inventory.transfer')) return <Alert>You need the stock transfer permission.</Alert>;
  const active = warehouses.data?.items.filter((w) => w.status === 'active') ?? [];
  const setLine = (key: number, patch: Partial<Line>) =>
    setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <>
      <BackLink href="/inventory/transfers">Transfers</BackLink>
      <PageHeader
        title="New transfer"
        description="Saved as a draft. Stock leaves the source warehouse when you dispatch it."
      />
      <form
        className="space-y-6"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setError(null);
          create.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Card>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="From">
              <Select value={fromWarehouseId} onChange={(e) => setFrom(e.target.value)} required>
                <option value="">Choose…</option>
                {active.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} · {w.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="To">
              <Select value={toWarehouseId} onChange={(e) => setTo(e.target.value)} required>
                <option value="">Choose…</option>
                {active
                  .filter((w) => w.id !== fromWarehouseId)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} · {w.name}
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
              onPick={(v) => setLines([...lines, { key: nextKey++, variant: v, quantity: '', lotId: '' }])}
            />
            {lines.length === 0 ? (
              <EmptyState title="No products added" />
            ) : (
              <Table head={['Product', 'On hand at source', 'Quantity', 'Lot', 'Remove']}>
                {lines.map((l) => (
                  <tr key={l.key}>
                    <Td>
                      <div className="font-medium">{variantLabel(l.variant)}</div>
                      <div className="font-mono text-xs text-ink-muted">{l.variant.sku}</div>
                    </Td>
                    <Td>
                      <OnHand
                        productId={l.variant.productId}
                        variantId={l.variant.variantId}
                        warehouseId={fromWarehouseId}
                      />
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
                      {l.variant.trackExpiry && fromWarehouseId ? (
                        <LotSelect
                          productId={l.variant.productId}
                          variantId={l.variant.variantId}
                          warehouseId={fromWarehouseId}
                          value={l.lotId}
                          onChange={(lotId) => setLine(l.key, { lotId })}
                        />
                      ) : (
                        <span className="text-ink-faint">—</span>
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
                ))}
              </Table>
            )}
          </div>
        </Card>
        <div className="flex gap-2">
          <Button type="submit" busy={create.isPending}>
            Save draft
          </Button>
          <Button type="button" variant="secondary" onClick={() => router.push('/inventory/transfers')}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
