'use client';

import type { CartQuote, Fulfilment, PaymentMode, PlaceOrderResponse } from '@abos/contracts';
import { FULFILMENTS, ONLINE_METHODS } from '@abos/contracts';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Fish, Lock, Minus, Package, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Breadcrumbs,
  Button,
  ButtonLink,
  Card,
  Field,
  formatMoney,
  Input,
  Loading,
  Select,
  Textarea,
} from '@/components/ui';
import { catalogHref } from '@/lib/store-facts';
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
      <Page>
        <div className="flex flex-col items-center py-16 text-center">
          <span className="flex size-16 items-center justify-center rounded-full bg-sand">
            <ShoppingBag className="size-7 text-ink-muted" strokeWidth={1.5} aria-hidden />
          </span>
          <h1 className="mt-6 font-display text-3xl font-medium">Your cart is empty</h1>
          <p className="mt-2 text-ink-muted">Find something for your tank and it will wait for you here.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <ButtonLink href={catalogHref(slug, { kind: 'livestock' })} size="lg">
              Shop live fish
            </ButtonLink>
            <ButtonLink href={catalogHref(slug, { kind: 'product' })} variant="secondary" size="lg">
              Browse supplies
            </ButtonLink>
          </div>
        </div>
      </Page>
    );
  if (!branch)
    return (
      <Page>
        <Alert>
          The branch this cart was filled at no longer takes online orders.{' '}
          <button type="button" className="underline" onClick={() => store.setCart(emptyCart())}>
            Empty the cart
          </button>
        </Alert>
      </Page>
    );

  const q = quote.data;
  const problems = q?.problems ?? [];
  const lineProblems = (i: number) => problems.filter((p) => p.line === i);
  const zone = zoneChoices.find((z) => z.id === zoneId);

  return (
    <Page>
      <Breadcrumbs items={[{ label: 'Home', href: `/${slug}` }, { label: 'Cart' }]} />
      <div className="mt-4 border-b border-line pb-6">
        <h1 className="font-display text-3xl font-medium sm:text-4xl">Your cart</h1>
        <p className="mt-2 text-sm text-ink-muted">
          {cart.items.length} {cart.items.length === 1 ? 'item' : 'items'} from {branch.name}.
          {trade &&
            business &&
            ` Ordering for ${business.business}, at its prices; the shop confirms the order.`}
        </p>
      </div>
      <div className="mt-8 grid gap-10 lg:grid-cols-[1fr_400px] lg:gap-12">
      <div>
        <ul className="divide-y divide-line border-b border-line">
          {cart.items.map((item, i) => {
            const line = q?.lines[i];
            const step = (d: number) =>
              store.setCart(setQuantity(cart, item.kind, item.id, item.quantity + d));
            const Icon = item.kind === 'livestock' ? Fish : Package;
            return (
              <li key={`${item.kind}:${item.id}`} className="flex gap-4 py-5 first:pt-0">
                <Link
                  href={`/${slug}/items/${item.kind}/${item.itemId}`}
                  className="flex size-20 shrink-0 items-center justify-center rounded-xl bg-sand sm:size-24"
                  aria-hidden
                  tabIndex={-1}
                >
                  <Icon className="size-8 text-ink-faint" strokeWidth={1.25} />
                </Link>
                <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-4 gap-y-3">
                  <div className="min-w-0 flex-1 basis-48">
                    <Link
                      href={`/${slug}/items/${item.kind}/${item.itemId}`}
                      className="font-medium hover:text-brand-700"
                    >
                      {item.name}
                    </Link>
                    <p className="mt-0.5 text-sm text-ink-muted tabular-nums">
                      {money(line?.unitPrice ?? item.unitPrice)} each
                    </p>
                    {lineProblems(i).map((p) => (
                      <p key={p.code} className="mt-1 text-sm text-danger">
                        {p.message}
                      </p>
                    ))}
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="flex items-center rounded-full border border-line bg-surface">
                      <button
                        type="button"
                        className="flex size-10 items-center justify-center rounded-full text-ink-muted hover:text-ink"
                        aria-label="One less"
                        onClick={() => step(-1)}
                      >
                        <Minus className="size-4" aria-hidden />
                      </button>
                      <span className="w-8 text-center text-sm font-medium tabular-nums">{item.quantity}</span>
                      <button
                        type="button"
                        className="flex size-10 items-center justify-center rounded-full text-ink-muted hover:text-ink"
                        aria-label="One more"
                        onClick={() => step(1)}
                      >
                        <Plus className="size-4" aria-hidden />
                      </button>
                    </div>
                    <p className="w-24 text-right font-semibold tabular-nums">
                      {line ? money(line.lineTotal) : '…'}
                    </p>
                    <Button
                      variant="ghost"
                      className="size-10 px-0"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => store.setCart(setQuantity(cart, item.kind, item.id, 0))}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        <Link href={`/${slug}`} className="mt-6 inline-block text-sm font-medium text-brand-700 hover:underline">
          ← Continue shopping
        </Link>
      </div>

      <div className="space-y-4 lg:sticky lg:top-36 lg:self-start">
        <Card title="How you get it">
          <div className="space-y-3">
            {options.length === 0 ? (
              <Alert>This branch is not taking orders right now.</Alert>
            ) : (
              <div className="space-y-2" role="radiogroup" aria-label="Pickup or delivery">
                {options.map((o) => (
                  <label
                    key={o}
                    className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-4 text-sm transition-colors ${
                      fulfilment === o
                        ? 'border-brand-600 bg-brand-50 font-medium'
                        : 'border-line hover:border-ink/30'
                    }`}
                  >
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
              <div className="mt-3 flex items-baseline justify-between border-t border-line pt-3">
                <dt className="font-semibold">Total</dt>
                <dd className="text-xl font-semibold tabular-nums">{money(q.total)}</dd>
              </div>
              <p className="text-xs text-ink-muted">VAT included.</p>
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
            <p className="font-medium">Sign in to place your order</p>
            <p className="mt-1 text-sm text-ink-muted">Your cart stays here while you do.</p>
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <ButtonLink href={`/sign-in?next=${encodeURIComponent(`/${slug}/cart`)}`}>Sign in</ButtonLink>
              <ButtonLink href={`/sign-up?next=${encodeURIComponent(`/${slug}/cart`)}`} variant="secondary">
                Create account
              </ButtonLink>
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
        <p className="flex items-center justify-center gap-1.5 text-xs text-ink-muted">
          <Lock className="size-3.5" aria-hidden /> The shop checks prices and stock again when you order.
        </p>
      </div>
      </div>
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
  return <div className="mx-auto max-w-7xl px-4 pb-24 pt-8 sm:px-6">{children}</div>;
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
        <Button type="submit" size="lg" className="w-full" busy={place.isPending} disabled={!ready}>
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
