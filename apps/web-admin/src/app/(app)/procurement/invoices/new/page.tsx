'use client';

import type { GoodsReceiptSummary, SupplierInvoice } from '@abos/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import {
  Alert,
  BackLink,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatMoney, parseMoney, todayIso } from '@/lib/format';
import { useIdempotencyKey, useSuppliers } from '@/lib/queries';

export default function NewInvoicePage() {
  const auth = useAuth();
  const router = useRouter();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const suppliers = useSuppliers();
  const [form, setForm] = useState({
    supplierId: '',
    number: '',
    invoiceDate: todayIso(),
    dueDate: '',
    subtotal: '',
    taxAmount: '',
    note: '',
  });
  const [receiptIds, setReceiptIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [idemKey] = useIdempotencyKey();

  const receipts = useQuery({
    queryKey: ['goods-receipts', tenantId, 'uninvoiced', form.supplierId],
    queryFn: () =>
      api<{ items: GoodsReceiptSummary[] }>('/goods-receipts', {
        query: { supplierId: form.supplierId, uninvoiced: 'true', limit: 100 },
      }),
    enabled: form.supplierId !== '',
  });
  const available = receipts.data?.items ?? [];
  const receiptsTotal = available.filter((r) => receiptIds.includes(r.id)).reduce((a, r) => a + r.total, 0);
  const subtotal = parseMoney(form.subtotal);

  const create = useMutation({
    mutationFn: () => {
      if (subtotal === null) throw new Error('Enter the subtotal before tax, such as 12500.00.');
      const taxAmount = form.taxAmount.trim() ? parseMoney(form.taxAmount) : 0;
      if (taxAmount === null) throw new Error('Enter the tax amount, such as 1500.00, or leave it empty.');
      return api<SupplierInvoice>('/supplier-invoices', {
        method: 'POST',
        body: {
          supplierId: form.supplierId,
          number: form.number.trim(),
          invoiceDate: form.invoiceDate,
          dueDate: form.dueDate || null,
          subtotal,
          taxAmount,
          receiptIds,
          note: form.note.trim() || null,
        },
        idempotencyKey: idemKey,
      });
    },
    onSuccess: (i) => router.push(`/procurement/invoices/${i.id}`),
    onError: (e) => setError(failureMessage(e)),
  });

  if (!auth.can('procurement.manage')) return <Alert>You need the procurement management permission.</Alert>;

  return (
    <>
      <BackLink href="/procurement/invoices">Supplier invoices</BackLink>
      <PageHeader
        title="Record a supplier invoice"
        description="Match it to the posted receipts it bills for. Payment is handled with finance later."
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
              <Select
                value={form.supplierId}
                onChange={(e) => {
                  setForm({ ...form, supplierId: e.target.value });
                  setReceiptIds([]);
                }}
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
            <Field label="Invoice number">
              <Input
                value={form.number}
                onChange={(e) => setForm({ ...form, number: e.target.value })}
                maxLength={60}
                required
              />
            </Field>
            <Field label="Invoice date">
              <Input
                type="date"
                value={form.invoiceDate}
                onChange={(e) => setForm({ ...form, invoiceDate: e.target.value })}
                required
              />
            </Field>
            <Field label="Due date" hint="Empty: the invoice date plus the supplier's payment terms">
              <Input
                type="date"
                value={form.dueDate}
                onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
              />
            </Field>
            <Field label={`Subtotal before tax (${currency})`}>
              <Input
                value={form.subtotal}
                onChange={(e) => setForm({ ...form, subtotal: e.target.value })}
                inputMode="decimal"
                required
              />
            </Field>
            <Field label={`Tax (${currency})`}>
              <Input
                value={form.taxAmount}
                onChange={(e) => setForm({ ...form, taxAmount: e.target.value })}
                inputMode="decimal"
                placeholder="0.00"
              />
            </Field>
            <div className="sm:col-span-3">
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
        <Card title="Receipts billed" description="Posted receipts from this supplier not yet on an invoice.">
          {!form.supplierId ? (
            <p className="text-sm text-ink-muted">Choose a supplier first.</p>
          ) : receipts.isError ? (
            <Alert>{errorMessage(receipts.error)}</Alert>
          ) : receipts.isLoading ? (
            <Loading />
          ) : available.length === 0 ? (
            <EmptyState title="No uninvoiced receipts for this supplier" />
          ) : (
            <div className="space-y-3">
              <Table head={['Include', 'Receipt', 'Posted', 'Order', 'Total']}>
                {available.map((r) => (
                  <tr key={r.id}>
                    <Td>
                      <input
                        type="checkbox"
                        aria-label={`Include ${r.number}`}
                        className="size-4 accent-brand-600"
                        checked={receiptIds.includes(r.id)}
                        onChange={(e) =>
                          setReceiptIds(
                            e.target.checked ? [...receiptIds, r.id] : receiptIds.filter((x) => x !== r.id),
                          )
                        }
                      />
                    </Td>
                    <Td className="font-mono text-xs">{r.number}</Td>
                    <Td className="text-xs">{formatDate(r.postedAt)}</Td>
                    <Td className="font-mono text-xs">{r.purchaseOrderNumber ?? '—'}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(r.total, r.currency)}</Td>
                  </tr>
                ))}
              </Table>
              <p className="text-right text-sm">
                Receipts {formatMoney(receiptsTotal, currency)}
                {subtotal !== null && (
                  <>
                    {' · '}difference{' '}
                    <span
                      className={subtotal - receiptsTotal !== 0 ? 'font-semibold text-warn' : 'font-semibold'}
                    >
                      {formatMoney(subtotal - receiptsTotal, currency)}
                    </span>
                  </>
                )}
              </p>
            </div>
          )}
        </Card>
        <div className="flex gap-2">
          <Button type="submit" busy={create.isPending}>
            Record invoice
          </Button>
          <Button type="button" variant="secondary" onClick={() => router.push('/procurement/invoices')}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
