import {
  type CartQuote,
  type Fulfilment,
  FULFILMENTS,
  type PaymentMode,
  type PlaceOrderResponse,
  type StoreInfo,
} from '@abos/contracts';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Choice,
  Empty,
  Field,
  Loading,
  Muted,
  Notice,
  Row,
  Screen,
} from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { useAuth } from '../../../src/lib/auth';
import { openCheckout, useBusiness, useCarts } from '../../../src/lib/cart';
import { errorText } from '../../../src/lib/client';
import { useAction } from '../../../src/lib/hooks';
import { formatMoney } from '../../../src/lib/shop';
import {
  cartLines,
  emptyCart,
  fulfilmentOptions,
  newId,
  paymentOptions,
  paymentText,
  setQuantity,
} from '../../../src/lib/store';
import { formatQuantity } from '../../../src/lib/services';

/**
 * The cart for one shop and checkout (Milestone 11c): the API prices it, names any problem, and
 * places the order. Paying online opens PayMongo in the in-app browser; a wholesale order waits for
 * the shop to confirm it first (ADR-040).
 */
export default function StoreCart() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const auth = useAuth();
  const carts = useCarts();
  const cart = carts.cart(slug);
  const { business, trade } = useBusiness(slug);
  const info = useQuery({ queryKey: ['store', slug], queryFn: () => api<StoreInfo>(`/store/${slug}`) });
  const branch = info.data?.branches.find((b) => b.id === cart.branchId);
  const options = fulfilmentOptions(branch);
  const [fulfilment, setFulfilment] = useState<Fulfilment>('pickup');
  useEffect(() => {
    if (options.length > 0 && !options.includes(fulfilment)) setFulfilment(options[0]!);
  }, [options, fulfilment]);
  const zones = (branch?.delivery ? branch.zones : []).filter((z) => z.method === fulfilment);
  const [zoneId, setZoneId] = useState<string | null>(null);
  useEffect(() => {
    if (fulfilment === 'pickup') setZoneId(null);
    else if (!zones.some((z) => z.id === zoneId)) setZoneId(zones[0]?.id ?? null);
  }, [fulfilment, zones, zoneId]);
  const pays = info.data ? paymentOptions(info.data, fulfilment, trade ? business : null) : [];
  const [paymentMode, setPaymentMode] = useState<PaymentMode | null>(null);
  const mode = paymentMode && pays.includes(paymentMode) ? paymentMode : (pays[0] ?? 'online');

  const [postalCode, setPostalCode] = useState('');
  const postal = /^\d{4}$/.test(postalCode.trim()) ? postalCode.trim() : null;
  const body = useMemo(
    () => ({
      branchId: cart.branchId ?? '',
      fulfilment,
      zoneId: fulfilment === 'pickup' ? null : zoneId,
      postalCode: fulfilment === 'pickup' ? null : postal,
      paymentMode: mode,
      wholesale: trade,
      lines: cartLines(cart),
    }),
    [cart, fulfilment, zoneId, postal, mode, trade],
  );
  const quote = useQuery({
    queryKey: ['store', slug, 'quote', body],
    queryFn: () => api<CartQuote>(`/store/${slug}/quote`, { method: 'POST', body }),
    enabled: !!branch && cart.items.length > 0,
    placeholderData: keepPreviousData,
  });

  const [contactName, setContactName] = useState(auth.me?.user.name ?? '');
  const [contactPhone, setContactPhone] = useState('');
  const [address, setAddress] = useState({ line1: '', line2: '', city: '', province: '' });
  const [note, setNote] = useState('');
  // One id per checkout: pressing again (or a lost answer) gives back the same order.
  const [clientUuid, setClientUuid] = useState(newId);
  const [formError, setFormError] = useState<string | null>(null);
  const place = useAction((b: unknown) =>
    api<PlaceOrderResponse>(`/store/${slug}/orders`, { method: 'POST', body: b }),
  );

  if (info.isPending) return <Loading />;
  if (info.error) return <Notice text={errorText(info.error)} />;
  const money = (v: number) => formatMoney(v, info.data.currency);
  if (cart.items.length === 0)
    return (
      <Screen>
        <Empty title="Your cart is empty">Add something from the store.</Empty>
        <Button
          title="Back to the store"
          variant="secondary"
          onPress={() => router.replace(`/store/${slug}`)}
        />
      </Screen>
    );
  if (!branch)
    return (
      <Screen>
        <Notice text="The branch this cart was filled at no longer takes online orders." />
        <Button title="Empty the cart" variant="secondary" onPress={() => carts.setCart(slug, emptyCart())} />
      </Screen>
    );

  const q = quote.data;
  const problems = q?.problems ?? [];
  const ready = !!q && problems.length === 0 && !quote.isFetching && options.length > 0;

  async function submit() {
    setFormError(null);
    if (!contactName.trim()) return setFormError('Enter your name.');
    if (contactPhone.trim().length < 7) return setFormError('Enter your mobile number.');
    if (
      fulfilment !== 'pickup' &&
      (!address.line1.trim() || !address.city.trim() || !address.province.trim() || !postal)
    )
      return setFormError('Enter the street, city, province and 4-digit postal code.');
    const r = await place.run({
      ...body,
      contactName: contactName.trim(),
      contactPhone: contactPhone.trim(),
      address:
        fulfilment === 'pickup'
          ? null
          : {
              line1: address.line1.trim(),
              line2: address.line2.trim() || null,
              barangay: null,
              city: address.city.trim(),
              province: address.province.trim(),
              postalCode: postal,
            },
      note: note.trim() || null,
      clientUuid,
      channel: 'app',
    });
    if (!r) return;
    const placed = r.value;
    carts.setCart(slug, emptyCart());
    setClientUuid(newId());
    void qc.invalidateQueries({ queryKey: ['my-orders'] });
    let paid = false;
    if (placed.checkoutUrl) paid = (await openCheckout(placed.checkoutUrl, placed.order.id)).paid;
    router.replace(`/shop-order/${placed.order.id}${paid ? '?paid=1' : ''}`);
  }

  return (
    <Screen>
      <Muted>
        From {branch.name}.
        {trade && business ? ` Ordering for ${business.business}; the shop confirms the order.` : ''}
      </Muted>
      <Card title="Items">
        {cart.items.map((item, i) => {
          const line = q?.lines[i];
          const lineProblems = problems.filter((p) => p.line === i);
          return (
            <Row
              key={`${item.kind}:${item.id}`}
              title={`${item.name} × ${formatQuantity(item.quantity)}`}
              subtitle={[
                `${money(line?.unitPrice ?? item.unitPrice)} each`,
                line ? money(line.lineTotal) : null,
                ...lineProblems.map((p) => p.message),
              ]
                .filter(Boolean)
                .join(' · ')}
              right={lineProblems.length > 0 ? <Badge tone="danger" text="Check" /> : undefined}
              onPress={() =>
                carts.setCart(
                  slug,
                  setQuantity(cart, item.kind, item.id, item.quantity > 1 ? item.quantity - 1 : 0),
                )
              }
            />
          );
        })}
        <Muted>Tap an item to take one off.</Muted>
      </Card>

      {options.length === 0 ? (
        <Notice text="This branch is not taking orders right now." />
      ) : (
        <Choice
          label="How you get it"
          options={Object.fromEntries(options.map((o) => [o, FULFILMENTS[o]])) as Record<Fulfilment, string>}
          value={fulfilment}
          onChange={setFulfilment}
        />
      )}
      {fulfilment === 'pickup' && branch.pickupNote ? <Muted>{branch.pickupNote}</Muted> : null}
      {fulfilment !== 'pickup' ? (
        <>
          {zones.length > 1 ? (
            <Card title="Area">
              {zones.map((z) => (
                <Row
                  key={z.id}
                  title={z.name}
                  subtitle={z.fee === 0 ? 'Free' : money(z.fee)}
                  onPress={() => setZoneId(z.id)}
                  right={zoneId === z.id ? <Badge tone="brand" text="Chosen" /> : undefined}
                />
              ))}
            </Card>
          ) : null}
          <Field
            label="Street address"
            value={address.line1}
            maxLength={200}
            onChangeText={(v) => setAddress({ ...address, line1: v })}
          />
          <Field
            label="Unit, building (optional)"
            value={address.line2}
            maxLength={200}
            onChangeText={(v) => setAddress({ ...address, line2: v })}
          />
          <Field
            label="City"
            value={address.city}
            maxLength={120}
            onChangeText={(v) => setAddress({ ...address, city: v })}
          />
          <Field
            label="Province"
            value={address.province}
            maxLength={120}
            onChangeText={(v) => setAddress({ ...address, province: v })}
          />
          <Field
            label="Postal code"
            keyboardType="number-pad"
            maxLength={4}
            value={postalCode}
            onChangeText={(v) => setPostalCode(v.replace(/\D/g, ''))}
          />
        </>
      ) : null}
      {pays.length > 1 ? (
        <Choice
          label="Payment"
          options={
            Object.fromEntries(
              pays.map((p) => [p, paymentText(p, business?.business ?? null, trade)]),
            ) as Record<PaymentMode, string>
          }
          value={mode}
          onChange={setPaymentMode}
        />
      ) : pays.length === 1 ? (
        <Muted>{paymentText(mode, business?.business ?? null, trade)}</Muted>
      ) : null}
      {mode === 'account' && business?.creditAvailable != null ? (
        <Muted>Credit left: {money(business.creditAvailable)}</Muted>
      ) : null}

      <Card title="Summary">
        {quote.isPending ? (
          <Loading label="Pricing" />
        ) : quote.error ? (
          <Notice text={errorText(quote.error)} />
        ) : q ? (
          <>
            <Row title="Items" right={<Muted>{money(q.itemsTotal)}</Muted>} />
            {fulfilment !== 'pickup' ? (
              <Row
                title={fulfilment === 'courier' ? 'Shipping' : 'Delivery'}
                right={<Muted>{money(q.fee)}</Muted>}
              />
            ) : null}
            <Row title="Total" right={<Muted>{money(q.total)}</Muted>} />
            {problems
              .filter((p) => p.line === null)
              .map((p) => (
                <Notice key={p.code} text={p.message} />
              ))}
          </>
        ) : null}
      </Card>

      {!auth.me?.user.emailVerified ? (
        <Notice
          kind="info"
          text="Confirm your email address before ordering: open the link we sent you, then come back."
        />
      ) : (
        <>
          <Field label="Name" value={contactName} maxLength={120} onChangeText={setContactName} />
          <Field
            label="Mobile number"
            keyboardType="phone-pad"
            value={contactPhone}
            maxLength={40}
            onChangeText={setContactPhone}
          />
          <Field
            label="Note for the shop (optional)"
            multiline
            maxLength={500}
            value={note}
            onChangeText={setNote}
          />
          {formError || place.error ? <Notice text={(formError ?? place.error)!} /> : null}
          <Button
            title={trade ? 'Send the order' : mode === 'online' ? 'Place order and pay' : 'Place order'}
            busy={place.busy}
            disabled={!ready}
            onPress={() => void submit()}
          />
          <Muted>
            {trade
              ? 'The shop checks what it can supply and confirms the order; you get a notification then.'
              : mode === 'online'
                ? 'You pay on PayMongo’s secure page. The shop holds your items while you pay.'
                : 'You pay when you pick up your order at the shop.'}
          </Muted>
        </>
      )}
    </Screen>
  );
}
