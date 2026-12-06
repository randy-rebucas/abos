'use client';

import { type StoreItemDetail, wholesaleUnitPrice } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Alert, Badge, Button, Field, formatMoney, Input, Loading } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { addToCart } from '@/lib/cart';
import { useStore } from '@/lib/store';

export default function ItemPage() {
  const { kind, id } = useParams<{ kind: 'product' | 'livestock'; id: string }>();
  const store = useStore();
  const { slug, info, branchId, trade } = store;
  const item = useQuery({
    queryKey: ['store-item', slug, branchId, kind, id, trade],
    queryFn: () =>
      api<StoreItemDetail>(`/store/${slug}/items/${kind}/${id}`, {
        query: { branchId, wholesale: trade ? 'true' : undefined },
      }),
    enabled: !!branchId && (kind === 'product' || kind === 'livestock'),
  });
  const [variantId, setVariantId] = useState<string | null>(null);
  const [qty, setQty] = useState('1');
  const [added, setAdded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (item.isLoading) return <Loading />;
  if (item.isError) return <Alert>{errorMessage(item.error)}</Alert>;
  const d = item.data!;
  const money = (v: number) => formatMoney(v, info.currency);
  const variant =
    d.kind === 'product' ? (d.variants.find((v) => v.variantId === variantId) ?? d.variants[0]) : null;
  const available = d.kind === 'product' ? (variant?.available ?? 0) : d.available;
  const retail = d.kind === 'product' ? (variant?.price ?? 0) : d.price;
  // A wholesale buyer's price list (ADR-040): the tier the quantity reaches. Livestock has no tiers.
  const tiers = trade && variant ? variant.tiers : [];
  const qtyNow = Number(qty) > 0 ? Number(qty) : 1;
  const price = tiers.length > 0 ? wholesaleUnitPrice(tiers, qtyNow, retail) : retail;

  const add = () => {
    setError(null);
    const n = Number(qty);
    if (!Number.isFinite(n) || n <= 0) return setError('Enter a quantity.');
    if (d.kind === 'livestock' && !Number.isInteger(n))
      return setError('Live animals are sold in whole heads.');
    if (n > available) return setError(`Only ${available} available now.`);
    if (store.cart.branchId && store.cart.branchId !== branchId && store.cart.items.length > 0) {
      const other = info.branches.find((b) => b.id === store.cart.branchId)?.name ?? 'another branch';
      if (!confirm(`Your cart is for ${other}. Start a new cart for this branch?`)) return;
    }
    const before = store.cart.items.length;
    const next = addToCart(store.cart, branchId, {
      kind: d.kind,
      id: d.kind === 'product' ? variant!.variantId : d.id,
      itemId: d.id,
      name: d.kind === 'product' && variant && d.variants.length > 1 ? `${d.name} · ${variant.name}` : d.name,
      unitPrice: price,
      quantity: n,
    });
    if (next.items.length === before && !next.items.some((i) => i.itemId === d.id))
      return setError('Your cart is full. Check out or remove something first.');
    store.setCart(next);
    setAdded(`${n} added to your cart.`);
  };

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <div className="space-y-3">
        {d.imageUrls.length > 0 ? (
          d.imageUrls.map((u) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={u} src={u} alt="" className="w-full rounded-lg border border-line object-cover" />
          ))
        ) : (
          <div className="flex aspect-[4/3] items-center justify-center rounded-lg border border-line bg-canvas text-sm text-ink-faint">
            No photo yet
          </div>
        )}
      </div>
      <div className="space-y-5">
        <div>
          <Link href={`/${slug}`} className="text-sm text-ink-muted hover:text-ink">
            ← Back to the store
          </Link>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">{d.name}</h1>
          {d.kind === 'livestock' && d.scientificName && (
            <p className="italic text-ink-muted">{d.scientificName}</p>
          )}
          <p className="mt-2 text-xl tabular-nums">
            {money(price)}
            {d.kind === 'livestock' && <span className="text-base text-ink-muted"> each</span>}
            {price < retail && (
              <span className="ml-2 text-sm text-ink-muted line-through">{money(retail)}</span>
            )}
          </p>
          {trade && store.business && (
            <p className="mt-1 text-sm text-ink-muted">
              {tiers.length > 0
                ? `${store.business.business}'s price.`
                : `No trade price for ${store.business.business}; the shop price applies.`}
            </p>
          )}
        </div>
        {tiers.length > 1 && (
          <table className="text-sm">
            <caption className="mb-1 text-left font-medium">Trade prices</caption>
            <tbody>
              {tiers.map((t) => (
                <tr key={t.minQuantity}>
                  <td className="pr-6 text-ink-muted">From {t.minQuantity}</td>
                  <td className="tabular-nums">{money(t.price)} each</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {d.kind === 'product' && d.description && (
          <p className="whitespace-pre-line text-ink-muted">{d.description}</p>
        )}
        {d.onlineNote && <Alert kind="info">{d.onlineNote}</Alert>}
        {d.kind === 'livestock' && (
          <div className="space-y-2 text-sm">
            <p>
              {d.livestockMode === 'pickup_only'
                ? 'Pickup at the shop only.'
                : 'Pickup at the shop, or the shop’s own delivery where it allows live animals.'}{' '}
              Never sent by courier.
            </p>
            {d.notYetForSale > 0 && (
              <p className="text-ink-muted">
                {d.notYetForSale} more are settling in (quarantine) and not for sale yet.
              </p>
            )}
            {d.species && (
              <div className="rounded-md border border-line p-3">
                <p className="font-medium">
                  {d.species.commonName}{' '}
                  <span className="italic text-ink-muted">({d.species.scientificName})</span>
                </p>
                {d.species.careLevel && <p>Care level: {d.species.careLevel}</p>}
                {d.species.legalNotes && <p className="text-ink-muted">{d.species.legalNotes}</p>}
              </div>
            )}
          </div>
        )}
        {d.kind === 'product' && d.variants.length > 1 && (
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Option">
            {d.variants.map((v) => (
              <button
                key={v.variantId}
                type="button"
                role="radio"
                aria-checked={variant?.variantId === v.variantId}
                onClick={() => setVariantId(v.variantId)}
                className={`min-h-11 rounded-md border px-3 text-sm ${
                  variant?.variantId === v.variantId
                    ? 'border-brand-600 bg-brand-50 text-brand-700'
                    : 'border-line'
                }`}
              >
                {v.name} · {money(v.price)}
              </button>
            ))}
          </div>
        )}
        <p className="text-sm">
          {available > 0 ? (
            <Badge tone="success">{available} available</Badge>
          ) : (
            <Badge tone="warn">Out of stock</Badge>
          )}
        </p>
        {available > 0 && (
          <div className="flex items-end gap-3">
            <div className="w-28">
              <Field label={d.kind === 'livestock' ? 'Heads' : 'Quantity'}>
                <Input
                  inputMode={d.kind === 'livestock' ? 'numeric' : 'decimal'}
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                />
              </Field>
            </div>
            <Button onClick={add}>Add to cart</Button>
          </div>
        )}
        {error && <Alert>{error}</Alert>}
        {added && (
          <Alert kind="success">
            {added}{' '}
            <Link href={`/${slug}/cart`} className="font-medium underline">
              Go to cart
            </Link>
          </Alert>
        )}
      </div>
    </div>
  );
}
