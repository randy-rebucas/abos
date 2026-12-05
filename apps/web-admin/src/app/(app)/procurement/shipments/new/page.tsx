'use client';

import type { PurchaseOrderSummary, Shipment } from '@abos/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alert, BackLink, Button, Card, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { humanize } from '@/lib/format';
import { useSuppliers } from '@/lib/queries';

export default function NewShipmentPage() {
  const auth = useAuth();
  const router = useRouter();
  const tenantId = auth.tenant?.tenant.id;
  const suppliers = useSuppliers();
  const [form, setForm] = useState({
    supplierId: '',
    purchaseOrderId: '',
    reference: '',
    carrier: '',
    expectedArrival: '',
    note: '',
  });
  const [error, setError] = useState<string | null>(null);
  const orders = useQuery({
    queryKey: ['purchase-orders', tenantId, 'supplier', form.supplierId],
    queryFn: () =>
      api<{ items: PurchaseOrderSummary[] }>('/purchase-orders', {
        query: { supplierId: form.supplierId, limit: 100 },
      }),
    enabled: form.supplierId !== '',
  });
  const openOrders = (orders.data?.items ?? []).filter((po) =>
    ['approved', 'ordered', 'partially_received'].includes(po.status),
  );

  const create = useMutation({
    mutationFn: () =>
      api<Shipment>('/shipments', {
        method: 'POST',
        body: {
          supplierId: form.supplierId,
          purchaseOrderId: form.purchaseOrderId || null,
          reference: form.reference.trim() || null,
          carrier: form.carrier.trim() || null,
          expectedArrival: form.expectedArrival || null,
          note: form.note.trim() || null,
        },
      }),
    onSuccess: (s) => router.push(`/procurement/shipments/${s.id}`),
    onError: (e) => setError(failureMessage(e)),
  });

  if (!auth.can('procurement.manage') && !auth.can('procurement.receive'))
    return <Alert>You need the procurement management or receiving permission.</Alert>;

  return (
    <>
      <BackLink href="/procurement/shipments">Shipments</BackLink>
      <PageHeader title="New shipment" description="Attach import documents once it is saved." />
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
            <Field label="Supplier">
              <Select
                value={form.supplierId}
                onChange={(e) => setForm({ ...form, supplierId: e.target.value, purchaseOrderId: '' })}
                required
              >
                <option value="">Choose…</option>
                {suppliers.data?.items.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Purchase order" hint="Optional: the order this shipment delivers">
              <Select
                value={form.purchaseOrderId}
                onChange={(e) => setForm({ ...form, purchaseOrderId: e.target.value })}
                disabled={!form.supplierId}
              >
                <option value="">None</option>
                {openOrders.map((po) => (
                  <option key={po.id} value={po.id}>
                    {po.number} · {humanize(po.status)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Reference" hint="Airway bill, bill of lading or tracking number">
              <Input
                value={form.reference}
                onChange={(e) => setForm({ ...form, reference: e.target.value })}
                maxLength={80}
              />
            </Field>
            <Field label="Carrier">
              <Input
                value={form.carrier}
                onChange={(e) => setForm({ ...form, carrier: e.target.value })}
                maxLength={80}
              />
            </Field>
            <Field label="Expected arrival">
              <Input
                type="date"
                value={form.expectedArrival}
                onChange={(e) => setForm({ ...form, expectedArrival: e.target.value })}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Note">
                <Textarea
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                  maxLength={1000}
                  rows={2}
                />
              </Field>
            </div>
          </div>
        </Card>
        <div className="flex gap-2">
          <Button type="submit" busy={create.isPending}>
            Save shipment
          </Button>
          <Button type="button" variant="secondary" onClick={() => router.push('/procurement/shipments')}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
