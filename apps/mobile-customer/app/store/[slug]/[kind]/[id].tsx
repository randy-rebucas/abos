import { type StoreInfo, type StoreItemDetail, wholesaleUnitPrice } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert } from 'react-native';
import {
  Badge,
  Button,
  Card,
  Field,
  Loading,
  Muted,
  Notice,
  Row,
  Screen,
} from '../../../../src/components/ui';
import { api } from '../../../../src/lib/api';
import { useBusiness, useCarts } from '../../../../src/lib/cart';
import { errorText } from '../../../../src/lib/client';
import { formatMoney } from '../../../../src/lib/shop';
import { addToCart, parseQuantity } from '../../../../src/lib/store';

/** One product or livestock listing in a shop's online store, added to the cart from here. */
export default function StoreItem() {
  const { slug, kind, id, branchId } = useLocalSearchParams<{
    slug: string;
    kind: 'product' | 'livestock';
    id: string;
    branchId: string;
  }>();
  const router = useRouter();
  const carts = useCarts();
  const { business, trade } = useBusiness(slug);
  const info = useQuery({ queryKey: ['store', slug], queryFn: () => api<StoreInfo>(`/store/${slug}`) });
  const item = useQuery({
    queryKey: ['store', slug, 'item', branchId, kind, id, trade],
    queryFn: () =>
      api<StoreItemDetail>(`/store/${slug}/items/${kind}/${id}`, {
        query: { branchId, wholesale: trade ? 'true' : undefined },
      }),
    enabled: kind === 'product' || kind === 'livestock',
  });
  const [variantId, setVariantId] = useState<string | null>(null);
  const [qty, setQty] = useState('1');
  const [notice, setNotice] = useState<{ text: string; kind: 'error' | 'success' } | null>(null);

  if (item.isPending || info.isPending) return <Loading />;
  if (item.error || info.error) return <Notice text={errorText(item.error ?? info.error)} />;
  const d = item.data;
  const money = (v: number) => formatMoney(v, info.data.currency);
  const variant =
    d.kind === 'product' ? (d.variants.find((v) => v.variantId === variantId) ?? d.variants[0]) : null;
  const available = d.kind === 'product' ? (variant?.available ?? 0) : d.available;
  const retail = d.kind === 'product' ? (variant?.price ?? 0) : d.price;
  const tiers = trade && variant ? variant.tiers : [];
  const n = parseQuantity(d.kind, qty);
  const price = tiers.length > 0 ? wholesaleUnitPrice(tiers, n ?? 1, retail) : retail;

  const add = () => {
    if (n === null)
      return setNotice({
        kind: 'error',
        text: d.kind === 'livestock' ? 'Enter whole heads.' : 'Enter a quantity.',
      });
    if (n > available) return setNotice({ kind: 'error', text: `Only ${available} available now.` });
    const cart = carts.cart(slug);
    const put = () => {
      const before = cart.branchId === branchId ? cart.items.length : 0;
      const next = addToCart(cart, branchId, {
        kind: d.kind,
        id: d.kind === 'product' ? variant!.variantId : d.id,
        itemId: d.id,
        name:
          d.kind === 'product' && variant && d.variants.length > 1 ? `${d.name} · ${variant.name}` : d.name,
        unitPrice: price,
        quantity: n,
      });
      if (next.items.length === before && !next.items.some((i) => i.itemId === d.id))
        return setNotice({ kind: 'error', text: 'Your cart is full. Check out or remove something first.' });
      carts.setCart(slug, next);
      setNotice({ kind: 'success', text: `${n} added to your cart.` });
    };
    if (cart.branchId && cart.branchId !== branchId && cart.items.length > 0)
      Alert.alert('Start a new cart?', 'Your cart is for another branch of this shop.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'New cart', onPress: put },
      ]);
    else put();
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: d.name }} />
      <Card
        title={d.name}
        right={
          available > 0 ? (
            <Badge tone="success" text={`${available} available`} />
          ) : (
            <Badge tone="warn" text="Out of stock" />
          )
        }
      >
        {d.kind === 'livestock' && d.scientificName ? <Muted>{d.scientificName}</Muted> : null}
        <Muted>
          {money(price)}
          {d.kind === 'livestock' ? ' each' : ''}
          {price < retail ? ` (shop price ${money(retail)})` : ''}
        </Muted>
        {trade && business ? (
          <Muted>
            {tiers.length > 0
              ? `${business.business}'s price.`
              : `No trade price for ${business.business}; the shop price applies.`}
          </Muted>
        ) : null}
        {d.kind === 'product' && d.description ? <Muted>{d.description}</Muted> : null}
        {d.onlineNote ? <Muted>{d.onlineNote}</Muted> : null}
        {d.kind === 'livestock' ? (
          <Muted>
            {d.livestockMode === 'pickup_only'
              ? 'Pickup at the shop only. Never sent by courier.'
              : 'Pickup at the shop, or the shop’s own delivery where it allows live animals. Never sent by courier.'}
          </Muted>
        ) : null}
      </Card>
      {tiers.length > 1 ? (
        <Card title="Trade prices">
          {tiers.map((t) => (
            <Row
              key={t.minQuantity}
              title={`From ${t.minQuantity}`}
              right={<Muted>{money(t.price)} each</Muted>}
            />
          ))}
        </Card>
      ) : null}
      {d.kind === 'product' && d.variants.length > 1 ? (
        <Card title="Option">
          {d.variants.map((v) => (
            <Row
              key={v.variantId}
              title={v.name}
              subtitle={`${money(v.price)} · ${v.available} available`}
              onPress={() => setVariantId(v.variantId)}
              right={variant?.variantId === v.variantId ? <Badge tone="brand" text="Chosen" /> : undefined}
            />
          ))}
        </Card>
      ) : null}
      {notice ? <Notice kind={notice.kind} text={notice.text} /> : null}
      {available > 0 ? (
        <>
          <Field
            label={d.kind === 'livestock' ? 'Heads' : 'Quantity'}
            keyboardType={d.kind === 'livestock' ? 'number-pad' : 'decimal-pad'}
            value={qty}
            onChangeText={setQty}
          />
          <Button title="Add to cart" onPress={add} />
        </>
      ) : null}
      {carts.cart(slug).items.length > 0 ? (
        <Button title="Go to cart" variant="secondary" onPress={() => router.push(`/store/${slug}/cart`)} />
      ) : null}
    </Screen>
  );
}
