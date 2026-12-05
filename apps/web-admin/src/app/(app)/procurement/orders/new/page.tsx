'use client';

import type { PurchaseOrder } from '@abos/contracts';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { type PoLine, PoLinesEditor, poLinesBody } from '@/components/po-lines-editor';
import { Alert, BackLink, Button, Card, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useIdempotencyKey, useSuppliers, useWarehouses } from '@/lib/queries';

export default function NewPurchaseOrderPage() {
  const auth = useAuth();
  const router = useRouter();
  const suppliers = useSuppliers();
  const warehouses = useWarehouses();
  const [supplierId, setSupplierId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<PoLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [idemKey] = useIdempotencyKey();

  const create = useMutation({
    mutationFn: () => {
      if (!supplierId || !warehouseId) throw new Error('Choose a supplier and a warehouse.');
      return api<PurchaseOrder>('/purchase-orders', {
        method: 'POST',
        body: {
          supplierId,
          warehouseId,
          expectedDate: expectedDate || null,
          note: note.trim() || null,
          lines: poLinesBody(lines),
        },
        idempotencyKey: idemKey,
      });
    },
    onSuccess: (po) => router.push(`/procurement/orders/${po.id}`),
    onError: (e) => setError(failureMessage(e)),
  });

  if (!auth.can('procurement.manage')) return <Alert>You need the procurement management permission.</Alert>;

  return (
    <>
      <BackLink href="/procurement">Purchase orders</BackLink>
      <PageHeader
        title="New purchase order"
        description="Saved as a draft. It can be changed until it is approved."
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
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Supplier">
              <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
                <option value="">Choose…</option>
                {suppliers.data?.items.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Deliver to">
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
            <Field label="Expected delivery">
              <Input type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} />
            </Field>
            <div className="sm:col-span-3">
              <Field label="Note">
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} />
              </Field>
            </div>
          </div>
        </Card>
        <Card
          title="Products"
          description="Unit costs exclude VAT. Leave a cost empty to use the supplier's price; livestock needs a cost per head."
        >
          <PoLinesEditor lines={lines} onChange={setLines} supplierId={supplierId} />
        </Card>
        <div className="flex gap-2">
          <Button type="submit" busy={create.isPending}>
            Save draft
          </Button>
          <Button type="button" variant="secondary" onClick={() => router.push('/procurement')}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
