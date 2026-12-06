'use client';

import type { Order, OrderStatus } from '@abos/contracts';
import { FULFILMENTS, ORDER_STATUSES, STAFF_TRANSITIONS } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ReasonAction } from '@/components/reason-action';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney, formatQty } from '@/lib/format';
import { useOrdersAccess } from '@/lib/orders';
import { useIdempotencyKey } from '@/lib/queries';

const MOVE_LABELS: Partial<Record<OrderStatus, string>> = {
  preparing: 'Start preparing',
  ready: 'Mark ready',
  delivered: 'Mark delivered',
};

export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const access = useOrdersAccess();
  const auth = useAuth();
  const qc = useQueryClient();
  const key = ['orders', auth.tenant?.tenant.id, id];
  const order = useQuery({ queryKey: key, queryFn: () => api<Order>(`/orders/${id}`), enabled: access.read });
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [cancelKey, renewCancelKey] = useIdempotencyKey();
  const [refundKey, renewRefundKey] = useIdempotencyKey();
  const saved = (o: Order) => {
    setError(null);
    qc.setQueryData(key, o);
    void qc.invalidateQueries({ queryKey: ['orders'] });
  };
  const fail = (e: unknown) => setError(errorMessage(e));
  const move = useMutation({
    mutationFn: (status: OrderStatus) =>
      api<Order>(`/orders/${id}/status`, { method: 'POST', body: { status, note: null } }),
    onSuccess: saved,
    onError: fail,
  });
  const tracking = useMutation({
    mutationFn: () => api<Order>(`/orders/${id}/tracking`, { method: 'POST', body: { note: note.trim() } }),
    onSuccess: (o) => {
      setNote('');
      saved(o);
    },
    onError: fail,
  });
  const cancel = useMutation({
    mutationFn: (reason: string) =>
      api<Order>(`/orders/${id}/cancel`, { method: 'POST', body: { reason }, idempotencyKey: cancelKey }),
    onSuccess: (o) => {
      renewCancelKey();
      saved(o);
    },
    onError: fail,
  });
  const refund = useMutation({
    mutationFn: (paymentId: string) =>
      api<Order>(`/orders/${id}/payments/${paymentId}/refund`, { method: 'POST', idempotencyKey: refundKey }),
    onSuccess: (o) => {
      renewRefundKey();
      saved(o);
    },
    onError: fail,
  });

  if (!access.read) return <Alert>Your role does not include online orders.</Alert>;
  if (order.isLoading) return <Loading />;
  if (order.isError) return <Alert>{errorMessage(order.error)}</Alert>;
  const o = order.data!;
  const moves = (STAFF_TRANSITIONS[o.status] ?? []).filter((s) => s !== 'cancelled');
  const cancellable = (STAFF_TRANSITIONS[o.status] ?? []).includes('cancelled');
  const open = ['placed', 'preparing', 'ready'].includes(o.status);
  const money = (v: number) => formatMoney(v, o.currency);

  return (
    <>
      <BackLink href="/orders">Online orders</BackLink>
      <PageHeader
        title={`Order ${o.number}`}
        description={`${FULFILMENTS[o.fulfilment]} · ${o.branch.name}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={o.status} label={ORDER_STATUSES[o.status]} />
            {access.manage &&
              moves.map((s) => (
                <Button
                  key={s}
                  variant={s === 'ready' || s === 'delivered' ? 'primary' : 'secondary'}
                  busy={move.isPending && move.variables === s}
                  disabled={move.isPending}
                  onClick={() => move.mutate(s)}
                >
                  {MOVE_LABELS[s] ?? ORDER_STATUSES[s]}
                </Button>
              ))}
            {access.manage && cancellable && (
              <ReasonAction
                label="Cancel order"
                confirmLabel={o.paymentStatus === 'paid' ? 'Cancel and refund' : 'Cancel the order'}
                placeholder="Reason (the buyer sees it)"
                busy={cancel.isPending}
                onConfirm={(r) => cancel.mutate(r)}
              />
            )}
          </div>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {o.refundDue && (
        <div className="mb-4">
          <Alert>
            A payment arrived after this order closed. Refund it below; it goes back through the shop&apos;s
            PayMongo account.
          </Alert>
        </div>
      )}
      {open && (
        <div className="mb-4">
          <Alert kind="info">
            {o.fulfilment === 'pickup'
              ? 'When the buyer comes, hand the order over at the till of this store: choose "Online order" there.'
              : 'When the rider or courier collects it, hand the order over at the till: choose "Online order" there. It then shows as out for delivery.'}{' '}
            {o.paymentStatus === 'paid'
              ? 'It is paid online; the till records that payment.'
              : `The buyer pays ${money(o.total)} at the till.`}
          </Alert>
        </div>
      )}
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              ['Buyer', o.contactName],
              ['Phone', o.contactPhone],
              ['Email', o.contactEmail],
              [
                'Customer record',
                o.customer ? (
                  <Link href={`/customers/${o.customer.id}`} className="text-brand-700 hover:underline">
                    {o.customer.name} <span className="font-mono text-xs">{o.customer.code}</span>
                  </Link>
                ) : (
                  'Not linked'
                ),
              ],
              ['Stock from', o.warehouse.name],
              ['Placed', formatDateTime(o.createdAt)],
              ['Held until', o.holdUntil ? formatDateTime(o.holdUntil) : '—'],
              [
                'Invoice',
                o.sale ? (
                  auth.can('pos.read') || auth.can('pos.sell') ? (
                    <Link href={`/pos/sales/${o.sale.id}`} className="text-brand-700 hover:underline">
                      {o.sale.invoiceNo}
                    </Link>
                  ) : (
                    o.sale.invoiceNo
                  )
                ) : (
                  '—'
                ),
              ],
              [
                'Deliver to',
                o.address
                  ? [
                      o.address.line1,
                      o.address.line2,
                      o.address.barangay,
                      o.address.city,
                      o.address.province,
                      o.address.postalCode,
                    ]
                      .filter(Boolean)
                      .join(', ')
                  : '—',
              ],
              ['Zone', o.zone?.name ?? '—'],
              ['Buyer note', o.note ?? '—'],
              ['Cancelled because', o.cancelledReason ?? '—'],
            ]}
          />
        </Card>

        <Card title="Lines" description="Prices include VAT. Online orders carry no discounts.">
          <Table head={['SKU', 'Item', 'Quantity', 'Unit price', 'Total']}>
            {o.lines.map((l) => (
              <tr key={l.id}>
                <Td className="font-mono text-xs">{l.sku}</Td>
                <Td>{l.description}</Td>
                <Td className="tabular-nums">{formatQty(l.quantity)}</Td>
                <Td className="tabular-nums">{money(l.unitPrice)}</Td>
                <Td className="tabular-nums">{money(l.lineTotal)}</Td>
              </tr>
            ))}
          </Table>
          <dl className="mt-3 ml-auto max-w-xs space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-muted">Items</dt>
              <dd className="tabular-nums">{money(o.itemsTotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-ink-muted">{o.fulfilment === 'courier' ? 'Shipping' : 'Delivery'}</dt>
              <dd className="tabular-nums">{money(o.fee)}</dd>
            </div>
            <div className="flex justify-between font-semibold">
              <dt>Total</dt>
              <dd className="tabular-nums">{money(o.total)}</dd>
            </div>
          </dl>
        </Card>

        <Card title="Payments" description="Online payments go to the shop's own PayMongo account.">
          {o.payments.length === 0 ? (
            <p className="text-sm text-ink-muted">
              {o.paymentMode === 'at_pickup' ? 'Paid at the till on pickup.' : 'No checkout opened yet.'}
            </p>
          ) : (
            <Table head={['Status', 'Amount', 'Method', 'Reference', 'Paid', '']}>
              {o.payments.map((p) => (
                <tr key={p.id}>
                  <Td>
                    <span className="flex flex-wrap gap-1">
                      <StatusBadge status={p.status} />
                      {p.refundDue && <Badge tone="danger">Refund due</Badge>}
                    </span>
                  </Td>
                  <Td className="tabular-nums">{money(p.amount)}</Td>
                  <Td>{p.method ?? '—'}</Td>
                  <Td className="font-mono text-xs">{p.reference ?? '—'}</Td>
                  <Td className="whitespace-nowrap">{p.paidAt ? formatDateTime(p.paidAt) : '—'}</Td>
                  <Td>
                    {access.manage && p.refundDue && p.status === 'paid' && (
                      <Button
                        variant="danger"
                        busy={refund.isPending}
                        onClick={() => {
                          if (confirm(`Refund ${money(p.amount)} through PayMongo?`)) refund.mutate(p.id);
                        }}
                      >
                        Refund
                      </Button>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <Card title="Tracking" description="What the buyer sees on their order page.">
          <ol className="space-y-2 text-sm">
            {o.events.map((e, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-3">
                <span className="w-40 shrink-0 text-ink-muted tabular-nums">{formatDateTime(e.at)}</span>
                <StatusBadge status={e.status} label={ORDER_STATUSES[e.status]} />
                {e.note && <span>{e.note}</span>}
                {e.by && <span className="text-xs text-ink-muted">by {e.by}</span>}
              </li>
            ))}
          </ol>
          {o.trackingNote && (
            <p className="mt-3 text-sm">
              <span className="text-ink-muted">Latest note: </span>
              {o.trackingNote}
            </p>
          )}
          {access.manage && !['cancelled', 'expired', 'delivered', 'completed'].includes(o.status) && (
            <form
              className="mt-4 flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (note.trim()) tracking.mutate();
              }}
            >
              <div className="min-w-64 flex-1">
                <Field label="Add a note for the buyer">
                  <Input
                    value={note}
                    maxLength={300}
                    placeholder="For example: rider on the way, courier tracking number"
                    onChange={(e) => setNote(e.target.value)}
                  />
                </Field>
              </div>
              <Button type="submit" variant="secondary" busy={tracking.isPending} disabled={!note.trim()}>
                Add note
              </Button>
            </form>
          )}
        </Card>
      </div>
    </>
  );
}
