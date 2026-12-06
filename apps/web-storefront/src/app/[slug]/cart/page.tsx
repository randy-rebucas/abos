'use client';

import type { CartQuote, Fulfilment, PaymentMode, PlaceOrderResponse } from '@abos/contracts';
import { FULFILMENTS, ONLINE_METHODS } from '@abos/contracts';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Minus, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Card, Field, formatMoney, Input, Loading, Select, Textarea } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cartLines, emptyCart, setQuantity } from '@/lib/cart';
import { useSession } from '@/lib/session';
import { useStore } from '@/lib/store';

export default function CartPage() {
  const router = useRouter();
  const store = useStore();
  const { slug, info, cart, trade, business } = store;
  const s = useSession();
  const branch = info.branches.find((b) => b.id === cart.branchId) ?? null;
  const money = (v: number) => formatMoney(v, info.currency);

  const zones = branch?.delivery ? branch.zones : [];
  const options: Fulfilment[] = [
    ...(branch?.pickup ? (['pickup'] as const) : []),
    ...(zones.some((z) => z.method === 'delivery') ? (['delivery'] as const) : []),
    ...(zones.some((z) => z.method === 'courier') ? (['courier'] as const) : []),
  ];
  const [fulfilment, setFulfilment] = useState<Fulfilment>('pickup');
  useEffect(() => {
    if (options.length > 0 && !options.includes(fulfilment)) setFulfilment(options[0]!);
  }, [options, fulfilment]);
  const zoneChoices = zones.filter((z) => z.method === fulfilment);
  const [zoneId, setZoneId] = useState('');
  useEffect(() => {
    if (fulfilment === 'pickup') setZoneId('');
    else if (!zoneChoices.some((z) => z.id === zoneId)) setZoneId(zoneChoices[0]?.id ?? '');
  }, [fulfilment, zoneChoices, zoneId]);
  const [postalCode, setPostalCode] = useState('');
  // A wholesale buyer with credit may order on the business's account (ADR-040).
  const payOptions: PaymentMode[] = [
    ...(trade && business?.creditAvailable != null ? (['account'] as const) : []),
    ...(info.onlinePayment ? (['online'] as const) : []),
    ...(info.payAtPickup && fulfilment === 'pickup' ? (['at_pickup'] as const) : []),
  ];
  const [paymentMode, setPaymentMode] = useState<PaymentMode>(payOptions[0] ?? 'online');
  useEffect(() => {
    if (payOptions.length > 0 && !payOptions.includes(paymentMode)) setPaymentMode(payOptions[0]!);
  }, [payOptions, paymentMode]);

  const postal = /^\d{4}$/.test(postalCode.trim()) ? postalCode.trim() : null;
  const body = useMemo(
    () => ({
      branchId: cart.branchId ?? '',
      fulfilment,
      zoneId: fulfilment === 'pickup' ? null : zoneId || null,
      postalCode: fulfilment === 'pickup' ? null : postal,
      paymentMode,
      wholesale: trade,
      lines: cartLines(cart),
    }),
    [cart, fulfilment, zoneId, postal, paymentMode, trade],
  );
  const quote = useQuery({
    queryKey: ['quote', slug, body],
    queryFn: () => api<CartQuote>(`/store/${slug}/quote`, { method: 'POST', body }),
    enabled: !!branch && cart.items.length > 0,
    placeholderData: keepPreviousData,
  });

  if (cart.items.length === 0)
    return (
      <div className="py-16 text-center">
        <h1 className="text-xl font-semibold">Your cart is empty</h1>
        <Link href={`/${slug}`} className="mt-3 inline-block text-brand-700 hover:underline">
          Back to the store
        </Link>
      </div>
    );
  if (!branch)
    return (
      <Alert>
        The branch this cart was filled at no longer takes online orders.{' '}
        <button type="button" className="underline" onClick={() => store.setCart(emptyCart())}>
          Empty the cart
        </button>
      </Alert>
    );

  const q = quote.data;
  const problems = q?.problems ?? [];
  const lineProblems = (i: number) => problems.filter((p) => p.line === i);
  const zone = zoneChoices.find((z) => z.id === zoneId);

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_380px]">
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">Your cart</h1>
        <p className="text-sm text-ink-muted">
          From {branch.name}.
          {trade &&
            business &&
            ` Ordering for ${business.business}, at its prices; the shop confirms the order.`}
        </p>
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {cart.items.map((item, i) => {
            const line = q?.lines[i];
            const step = (d: number) =>
              store.setCart(setQuantity(cart, item.kind, item.id, item.quantity + d));
            return (
              <li key={`${item.kind}:${item.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/${slug}/items/${item.kind}/${item.itemId}`}
                    className="font-medium hover:underline"
                  >
                    {item.name}
                  </Link>
                  <p className="text-sm text-ink-muted tabular-nums">
                    {money(line?.unitPrice ?? item.unitPrice)} each
                  </p>
                  {lineProblems(i).map((p) => (
                    <p key={p.code} className="text-sm text-danger">
                      {p.message}
                    </p>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    variant="secondary"
                    className="size-11 px-0"
                    aria-label="One less"
                    onClick={() => step(-1)}
                  >
                    <Minus className="size-4" aria-hidden />
                  </Button>
                  <span className="w-12 text-center tabular-nums">{item.quantity}</span>
                  <Button
                    variant="secondary"
                    className="size-11 px-0"
                    aria-label="One more"
                    onClick={() => step(1)}
                  >
                    <Plus className="size-4" aria-hidden />
                  </Button>
                </div>
                <p className="w-28 text-right font-medium tabular-nums">
                  {line ? money(line.lineTotal) : '…'}
                </p>
                <Button
                  variant="ghost"
                  className="size-11 px-0"
                  aria-label={`Remove ${item.name}`}
                  onClick={() => store.setCart(setQuantity(cart, item.kind, item.id, 0))}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="space-y-4">
        <Card title="How you get it">
          <div className="space-y-3">
            {options.length === 0 ? (
              <Alert>This branch is not taking orders right now.</Alert>
            ) : (
              <div className="space-y-2" role="radiogroup" aria-label="Pickup or delivery">
                {options.map((o) => (
                  <label key={o} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="fulfilment"
                      checked={fulfilment === o}
                      onChange={() => setFulfilment(o)}
                      className="size-4 accent-brand-600"
                    />
                    {FULFILMENTS[o]}
                  </label>
                ))}
              </div>
            )}
            {fulfilment === 'pickup' && branch.pickupNote && (
              <p className="text-sm text-ink-muted">{branch.pickupNote}</p>
            )}
            {fulfilment !== 'pickup' && (
              <>
                {zoneChoices.length > 1 && (
                  <Field label="Area">
                    <Select value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
                      {zoneChoices.map((z) => (
                        <option key={z.id} value={z.id}>
                          {z.name} · {money(z.fee)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                {zone && (
                  <p className="text-sm text-ink-muted">
                    {zone.name}: {zone.fee === 0 ? 'free' : money(zone.fee)}
                    {zone.freeOver !== null && `, free from ${money(zone.freeOver)}`}
                    {zone.etaNote && ` · ${zone.etaNote}`}
                  </p>
                )}
                <Field label="Postal code">
                  <Input
                    inputMode="numeric"
                    maxLength={4}
                    value={postalCode}
                    onChange={(e) => setPostalCode(e.target.value.replace(/\D/g, ''))}
                  />
                </Field>
              </>
            )}
            {payOptions.length > 1 && (
              <Field label="Payment">
                <Select value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}>
                  {payOptions.map((p) => (
                    <option key={p} value={p}>
                      {p === 'account'
                        ? `Charge to ${business?.business ?? 'the'} account`
                        : p === 'online'
                          ? trade
                            ? 'Pay online once confirmed'
                            : 'Pay online now'
                          : 'Pay at pickup'}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {paymentMode === 'account' && business?.creditAvailable != null && (
              <p className="text-xs text-ink-muted">Credit left: {money(business.creditAvailable)}.</p>
            )}
            {paymentMode === 'online' && info.onlineMethods.length > 0 && (
              <p className="text-xs text-ink-muted">
                Online: {info.onlineMethods.map((m) => ONLINE_METHODS[m]).join(', ')}.
              </p>
            )}
          </div>
        </Card>

        <Card title="Summary">
          {quote.isLoading ? (
            <Loading label="Pricing" />
          ) : quote.isError ? (
            <Alert>{errorMessage(quote.error)}</Alert>
          ) : q ? (
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-ink-muted">Items</dt>
                <dd className="tabular-nums">{money(q.itemsTotal)}</dd>
              </div>
              {fulfilment !== 'pickup' && (
                <div className="flex justify-between">
                  <dt className="text-ink-muted">{fulfilment === 'courier' ? 'Shipping' : 'Delivery'}</dt>
                  <dd className="tabular-nums">{money(q.fee)}</dd>
                </div>
              )}
              <div className="flex justify-between text-base font-semibold">
                <dt>Total</dt>
                <dd className="tabular-nums">{money(q.total)}</dd>
              </div>
              {problems
                .filter((p) => p.line === null)
                .map((p) => (
                  <p key={p.code} className="pt-1 text-danger">
                    {p.message}
                  </p>
                ))}
            </dl>
          ) : null}
        </Card>

        {s.buyer === undefined ? (
          <Loading />
        ) : s.buyer === null ? (
          <Card>
            <p className="text-sm">Sign in to place your order.</p>
            <div className="mt-3 flex gap-2">
              <Link
                href={`/sign-in?next=${encodeURIComponent(`/${slug}/cart`)}`}
                className="inline-flex min-h-11 items-center rounded-md bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"
              >
                Sign in
              </Link>
              <Link
                href={`/sign-up?next=${encodeURIComponent(`/${slug}/cart`)}`}
                className="inline-flex min-h-11 items-center rounded-md border border-line px-4 text-sm font-medium hover:bg-canvas"
              >
                Create account
              </Link>
            </div>
          </Card>
        ) : !s.buyer.emailVerified ? (
          <VerifyFirst />
        ) : (
          <Checkout
            body={body}
            trade={trade}
            ready={!!q && problems.length === 0 && !quote.isFetching && options.length > 0}
            needsAddress={fulfilment !== 'pickup'}
            onPlaced={(res) => {
              store.setCart(emptyCart());
              if (res.checkoutUrl) window.location.assign(res.checkoutUrl);
              else router.push(`/${slug}/orders/${res.order.id}${res.paymentError ? '?payment=failed' : ''}`);
            }}
          />
        )}
      </div>
    </div>
  );
}

function VerifyFirst() {
  const s = useSession();
  const [sent, setSent] = useState(false);
  const resend = useMutation({
    mutationFn: () => api('/auth/resend-verification', { method: 'POST' }),
    onSuccess: () => setSent(true),
  });
  return (
    <Card>
      <p className="text-sm">
        Confirm your email address before ordering: open the link we sent to {s.buyer?.email}, then come back
        here.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" busy={resend.isPending} disabled={sent} onClick={() => resend.mutate()}>
          {sent ? 'Link sent' : 'Send the link again'}
        </Button>
        <Button variant="ghost" onClick={() => void s.reload()}>
          I have confirmed it
        </Button>
      </div>
      {resend.isError && (
        <div className="mt-3">
          <Alert>{errorMessage(resend.error)}</Alert>
        </div>
      )}
    </Card>
  );
}

function Checkout({
  body,
  trade,
  ready,
  needsAddress,
  onPlaced,
}: {
  body: Record<string, unknown>;
  trade: boolean;
  ready: boolean;
  needsAddress: boolean;
  onPlaced: (res: PlaceOrderResponse) => void;
}) {
  const { slug } = useStore();
  const s = useSession();
  const [contactName, setContactName] = useState(s.buyer?.name ?? '');
  const [contactPhone, setContactPhone] = useState('');
  const [address, setAddress] = useState({ line1: '', line2: '', barangay: '', city: '', province: '' });
  const [note, setNote] = useState('');
  // One id per checkout: pressing again (or a lost answer) gives back the same order.
  const [clientUuid] = useState(() => crypto.randomUUID());
  const place = useMutation({
    mutationFn: () =>
      api<PlaceOrderResponse>(`/store/${slug}/orders`, {
        method: 'POST',
        body: {
          ...body,
          contactName: contactName.trim(),
          contactPhone: contactPhone.trim(),
          address: needsAddress
            ? {
                line1: address.line1.trim(),
                line2: address.line2.trim() || null,
                barangay: address.barangay.trim() || null,
                city: address.city.trim(),
                province: address.province.trim(),
                postalCode: body.postalCode,
              }
            : null,
          note: note.trim() || null,
          clientUuid,
        },
      }),
    onSuccess: onPlaced,
  });
  const set = (patch: Partial<typeof address>) => setAddress({ ...address, ...patch });
  return (
    <Card title="Your details">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          place.mutate();
        }}
      >
        <Field label="Name">
          <Input
            value={contactName}
            required
            maxLength={120}
            onChange={(e) => setContactName(e.target.value)}
          />
        </Field>
        <Field label="Mobile number">
          <Input
            type="tel"
            value={contactPhone}
            required
            minLength={7}
            maxLength={40}
            autoComplete="tel"
            onChange={(e) => setContactPhone(e.target.value)}
          />
        </Field>
        {needsAddress && (
          <>
            <Field label="Street address">
              <Input
                value={address.line1}
                required
                maxLength={200}
                onChange={(e) => set({ line1: e.target.value })}
              />
            </Field>
            <Field label="Unit, building (optional)">
              <Input value={address.line2} maxLength={200} onChange={(e) => set({ line2: e.target.value })} />
            </Field>
            <Field label="Barangay (optional)">
              <Input
                value={address.barangay}
                maxLength={120}
                onChange={(e) => set({ barangay: e.target.value })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="City">
                <Input
                  value={address.city}
                  required
                  maxLength={120}
                  onChange={(e) => set({ city: e.target.value })}
                />
              </Field>
              <Field label="Province">
                <Input
                  value={address.province}
                  required
                  maxLength={120}
                  onChange={(e) => set({ province: e.target.value })}
                />
              </Field>
            </div>
          </>
        )}
        <Field label="Note for the shop (optional)">
          <Textarea rows={2} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {place.isError && <Alert>{errorMessage(place.error)}</Alert>}
        <Button type="submit" className="w-full" busy={place.isPending} disabled={!ready}>
          {trade ? 'Send the order' : body.paymentMode === 'online' ? 'Place order and pay' : 'Place order'}
        </Button>
        <p className="text-xs text-ink-muted">
          {trade
            ? `The shop checks what it can supply and confirms the order; we email you then${
                body.paymentMode === 'account'
                  ? '. It is charged to the account when you collect it.'
                  : body.paymentMode === 'online'
                    ? ', with a link to pay.'
                    : '.'
              }`
            : body.paymentMode === 'online'
              ? 'You pay on PayMongo’s secure page. The shop holds your items while you pay.'
              : 'You pay when you pick up your order at the shop.'}
        </p>
      </form>
    </Card>
  );
}
