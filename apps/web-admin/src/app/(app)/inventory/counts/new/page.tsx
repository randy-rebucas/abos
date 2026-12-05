'use client';

import type { StockCount } from '@abos/contracts';
import { useMutation } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Field,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { type PickedVariant, VariantPicker, variantLabel } from '@/components/variant-picker';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useIdempotencyKey, useWarehouses } from '@/lib/queries';

export default function NewCountPage() {
  const auth = useAuth();
  const router = useRouter();
  const warehouses = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [scope, setScope] = useState<'full' | 'partial'>('full');
  const [note, setNote] = useState('');
  const [variants, setVariants] = useState<PickedVariant[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [idemKey] = useIdempotencyKey();

  const create = useMutation({
    mutationFn: () => {
      if (!warehouseId) throw new Error('Choose a warehouse.');
      return api<StockCount>('/inventory/counts', {
        method: 'POST',
        body: {
          warehouseId,
          scope,
          note: note.trim() || null,
          variantIds: scope === 'partial' ? variants.map((v) => v.variantId) : [],
        },
        idempotencyKey: idemKey,
      });
    },
    onSuccess: (c) => router.push(`/inventory/counts/${c.id}`),
    onError: (e) => setError(failureMessage(e)),
  });

  if (!auth.can('inventory.adjust'))
    return <Alert>You need the stock adjustment permission to count stock.</Alert>;

  return (
    <>
      <BackLink href="/inventory/counts">Counts</BackLink>
      <PageHeader
        title="New stock count"
        description="Expected quantities follow live stock while the count is open, so sales during the count are accounted for."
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
              label="Scope"
              hint={
                scope === 'full'
                  ? 'Every product with stock in the warehouse is listed.'
                  : 'Only the products you add are counted (a cycle count).'
              }
            >
              <Select value={scope} onChange={(e) => setScope(e.target.value as 'full' | 'partial')}>
                <option value="full">Full count</option>
                <option value="partial">Partial count</option>
              </Select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Note">
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} />
              </Field>
            </div>
          </div>
        </Card>
        {scope === 'partial' && (
          <Card title="Products to count" description="You can add more once the count is started.">
            <div className="space-y-4">
              <VariantPicker
                excludeIds={variants.map((v) => v.variantId)}
                onPick={(v) => setVariants([...variants, v])}
              />
              {variants.length > 0 && (
                <Table head={['Product', 'SKU', 'Remove']}>
                  {variants.map((v) => (
                    <tr key={v.variantId}>
                      <Td>{variantLabel(v)}</Td>
                      <Td className="font-mono text-xs">{v.sku}</Td>
                      <Td>
                        <Button
                          type="button"
                          variant="ghost"
                          aria-label={`Remove ${v.sku}`}
                          onClick={() => setVariants(variants.filter((x) => x.variantId !== v.variantId))}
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
        )}
        <div className="flex gap-2">
          <Button type="submit" busy={create.isPending}>
            Start count
          </Button>
          <Button type="button" variant="secondary" onClick={() => router.push('/inventory/counts')}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
