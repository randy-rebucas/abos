'use client';

import type { MyOrder } from '@abos/contracts';
import { FULFILMENTS, ORDER_STATUSES } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, formatDateTime, formatMoney, Loading } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';
import { useStore } from '@/lib/store';

export default function OrderPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Order />
    </Suspense>
  );
}

function Order() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const { slug } = useStore();
  const s = useSession();
  const qc = useQueryClient();
  const key = ['my-order', id];
  const order = useQuery({
    queryKey: key,
    queryFn: () => api<MyOrder>(`/me/orders/${id}`),
    enabled: !!s.buyer,
  });
  const [error, setError] = useState<string | null>(null);
  const [payKey] = useState(() => crypto.randomUUID());
  const saved = (o: MyOrder) => {
    setError(null);
    qc.setQueryData(key, o);
    void qc.invalidateQueries({ queryKey: ['my-orders'] });
  };
  // Back from PayMongo: ask the API to read the checkout (the store never trusts this page's word).
  const refresh = useMutation({
    mutationFn: () => api<MyOrder>(`/me/orders/${id}/refresh`, { method: 'POST' }),
    onSuccess: saved,
    onError: (e) => setError(errorMessage(e)),
  });
  const asked = useRef(false);
  const backFromPayment = params.get('paid') === '1';
  useEffect(() => {
    if (backFromPayment && s.buyer && !asked.current) {
      asked.current = true;
      refresh.mutate();
    }
  }, [backFromPayment, s.buyer, refresh]);
  const pay = useMutation({
    mutationFn: () =>
      api<{ checkoutUrl: string }>(`/me/orders/${id}/pay`, { method: 'POST', idempotencyKey: payKey }),
    onSuccess: (r) => window.location.assign(r.checkoutUrl),
    onError: (e) => setError(errorMessage(e)),
  });
  const cancel = useMutation({
    mutationFn: () => api<MyOrder>(`/me/orders/${id}/cancel`, { method: 'POST' }),
    onSuccess: saved,
    onError: (e) => setError(errorMessage(e)),
  });

  if (s.buyer === undefined) return <Loading />;
  if (s.buyer === null)
    return (
      <p className="mx-auto max-w-7xl px-4 py-24 text-center sm:px-6">
        <Link
          href={`/sign-in?next=${encodeURIComponent(`/${slug}/orders/${id}`)}`}
          className="text-brand-700 hover:underline"
        >
          Sign in
        </Link>{' '}
        to see this order.
      </p>
    );
  if (order.isLoading || order.isError)
    return (
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        {order.isError ? <Alert>{errorMessage(order.error)}</Alert> : <Loading />}
      </div>
    );
  const o = order.data!;
  const money = (v: number) => formatMoney(v, o.currency);
  const waiting = o.status === 'awaiting_payment';

  return (
    <div className="mx-auto max-w-3xl space-y-5 px-4 pb-24 pt-10 sm:px-6">
      <Link href={`/${slug}/orders`} className="text-sm text-ink-muted hover:text-ink">
        ← My orders
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-display text-3xl font-medium">Order {o.number}</h1>
        <Badge tone={o.status === 'cancelled' || o.status === 'expired' ? 'danger' : 'brand'}>
          {ORDER_STATUSES[o.status]}
        </Badge>
      </div>
      {params.get('payment') === 'failed' && waiting && (
        <Alert>The payment page could not be opened just now. Try again below.</Alert>
      )}
      {refresh.isPending && <Loading label="Checking your payment" />}
      {backFromPayment && !refresh.isPending && waiting && (
        <Alert kind="info">
          We have not received your payment yet. If you paid, it can take a minute:{' '}
          <button type="button" className="font-medium underline" onClick={() => refresh.mutate()}>
            check again
          </button>
          .
        </Alert>
      )}
      {o.status === 'placed' && o.paymentStatus === 'paid' && backFromPayment && (
        <Alert kind="success">Thank you, your payment was received.</Alert>
      )}
      {error && <Alert>{error}</Alert>}
      {o.status === 'submitted' && (
        <Alert kind="info">
          {o.shop.name} checks what it can supply and confirms this order; we email you then.
          {o.holdUntil && ` Your items are held until ${formatDateTime(o.holdUntil)}.`}
        </Alert>
      )}
      {o.lines.some((l) => l.orderedQuantity !== l.quantity) && (
        <Alert kind="info">
          The shop confirmed less than you ordered of some items; the total is for what it confirmed.
        </Alert>
      )}

      {waiting && (
        <Card>
          <p className="text-sm">
            Pay {money(o.total)} to confirm this order.
            {o.holdUntil && ` Your items are held until ${formatDateTime(o.holdUntil)}.`}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button busy={pay.isPending} onClick={() => pay.mutate()}>
              Pay now
            </Button>
            <Button variant="secondary" busy={refresh.isPending} onClick={() => refresh.mutate()}>
              I have paid
            </Button>
          </div>
        </Card>
      )}

      <Card title="Tracking">
        <ol className="space-y-2 text-sm">
          {o.events.map((e, i) => (
            <li key={i} className="flex flex-wrap gap-x-3">
              <span className="w-44 shrink-0 text-ink-muted">{formatDateTime(e.at)}</span>
              <span className="font-medium">{ORDER_STATUSES[e.status]}</span>
              {e.note && <span>{e.note}</span>}
            </li>
          ))}
        </ol>
        {o.trackingNote && <p className="mt-3 text-sm">{o.trackingNote}</p>}
      </Card>

      <Card title={`${o.shop.name} · ${o.branch.name}`}>
        <p className="text-sm text-ink-muted">
          {FULFILMENTS[o.fulfilment]}
          {o.zone && ` · ${o.zone.name}`}
          {o.paymentMode === 'at_pickup' &&
            o.paymentStatus !== 'paid' &&
            ` · pay ${money(o.total)} at pickup`}
          {o.paymentMode === 'account' && ` · charged to ${o.business ?? 'the business'}'s account`}
          {o.business && o.paymentMode !== 'account' && ` · for ${o.business}`}
        </p>
        {o.address && (
          <p className="mt-1 text-sm">
            {[
              o.address.line1,
              o.address.line2,
              o.address.barangay,
              o.address.city,
              o.address.province,
              o.address.postalCode,
            ]
              .filter(Boolean)
              .join(', ')}
          </p>
        )}
        <ul className="mt-4 divide-y divide-line text-sm">
          {o.lines.map((l) => (
            <li key={l.id} className="flex justify-between gap-3 py-2">
              <span>
                {l.description} <span className="text-ink-muted">× {l.quantity}</span>
                {l.orderedQuantity !== l.quantity && (
                  <span className="text-ink-muted"> (ordered {l.orderedQuantity})</span>
                )}
              </span>
              <span className="tabular-nums">{money(l.lineTotal)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 flex justify-between border-t border-line pt-3 font-semibold">
          <span>Total</span>
          <span className="tabular-nums">{money(o.total)}</span>
        </p>
      </Card>

      {o.cancellable && (
        <Button
          variant="danger"
          busy={cancel.isPending}
          onClick={() => {
            if (confirm(`Cancel order ${o.number}?`)) cancel.mutate();
          }}
        >
          Cancel order
        </Button>
      )}
    </div>
  );
}
