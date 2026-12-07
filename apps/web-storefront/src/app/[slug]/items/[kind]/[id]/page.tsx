'use client';

import { type StoreItemDetail, wholesaleUnitPrice } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Fish, Minus, Package, Plus, ShieldCheck, Store, Truck } from 'lucide-react';
import Link from 'next/link';
import { notFound, useParams } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { ProductGrid } from '@/components/store/product-card';
import { Alert, Breadcrumbs, Button, cx, formatMoney, Loading } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { addToCart } from '@/lib/cart';
import { useCatalog } from '@/lib/catalog';
import { useStore } from '@/lib/store';
import { branchFacts, catalogHref, KIND_LABELS } from '@/lib/store-facts';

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
  const [photo, setPhoto] = useState(0);
  const [added, setAdded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (kind !== 'product' && kind !== 'livestock') notFound();
  if (!branchId)
    return (
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
        <Alert>This store has no branch open online.</Alert>
      </div>
    );
  if (item.isPending)
    return (
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <Loading />
      </div>
    );
  if (item.isError)
    return (
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
        <Alert>{errorMessage(item.error)}</Alert>
      </div>
    );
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
  const branch = info.branches.find((b) => b.id === branchId);
  const facts = branchFacts(branch);
  const categoryId = d.kind === 'product' ? info.categories.find((c) => c.name === d.category)?.id : undefined;

  const add = () => {
    setError(null);
    setAdded(null);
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
  const step = (delta: number) => {
    const n = Math.max(1, Math.floor(qtyNow) + delta);
    setQty(String(available > 0 ? Math.min(n, Math.floor(available) || 1) : n));
  };

  const crumbs = [
    { label: 'Home', href: `/${slug}` },
    { label: KIND_LABELS[d.kind], href: catalogHref(slug, { kind: d.kind }) },
    ...(d.kind === 'product' && d.category
      ? [{ label: d.category, href: categoryId ? catalogHref(slug, { categoryId }) : undefined }]
      : []),
    { label: d.name },
  ];
  const mainPhoto = d.imageUrls[Math.min(photo, d.imageUrls.length - 1)];
  const Placeholder = d.kind === 'livestock' ? Fish : Package;

  return (
    <div className="mx-auto max-w-7xl px-4 pb-24 pt-8 sm:px-6">
      <Breadcrumbs items={crumbs} />
      <div className="mt-6 grid gap-10 lg:grid-cols-[1.1fr_1fr] lg:gap-16">
        {/* Gallery */}
        <div className="lg:sticky lg:top-36 lg:self-start">
          <div className="aspect-square overflow-hidden rounded-2xl bg-sand">
            {mainPhoto ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={mainPhoto} alt={d.name} className="size-full object-cover" />
            ) : (
              <div className="flex size-full flex-col items-center justify-center gap-3 text-sm text-ink-faint">
                <Placeholder className="size-16" strokeWidth={1} aria-hidden />
                No photo yet
              </div>
            )}
          </div>
          {d.imageUrls.length > 1 && (
            <ul className="mt-3 grid grid-cols-5 gap-3">
              {d.imageUrls.map((u, i) => (
                <li key={u}>
                  <button
                    type="button"
                    onClick={() => setPhoto(i)}
                    aria-label={`Photo ${i + 1}`}
                    aria-pressed={i === photo}
                    className={cx(
                      'block aspect-square w-full overflow-hidden rounded-lg border-2 bg-sand',
                      i === photo ? 'border-brand-600' : 'border-transparent hover:border-line',
                    )}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={u} alt="" className="size-full object-cover" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Buy box */}
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-brand-600">
            {d.kind === 'product' ? (d.category ?? KIND_LABELS.product) : KIND_LABELS.livestock}
          </p>
          <h1 className="mt-2 font-display text-3xl font-medium leading-tight sm:text-4xl">{d.name}</h1>
          {d.kind === 'livestock' && d.scientificName && (
            <p className="mt-1 italic text-ink-muted">{d.scientificName}</p>
          )}

          <div className="mt-5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className="text-3xl font-semibold tabular-nums">{money(price)}</p>
            {d.kind === 'livestock' && <span className="text-ink-muted">each</span>}
            {price < retail && <span className="text-ink-faint line-through tabular-nums">{money(retail)}</span>}
          </div>
          {trade && store.business && (
            <p className="mt-1 text-sm text-ink-muted">
              {tiers.length > 0
                ? `${store.business.business}'s price.`
                : `No trade price for ${store.business.business}; the shop price applies.`}
            </p>
          )}
          <p className="mt-3 flex items-center gap-2 text-sm">
            <span
              className={cx('size-2 rounded-full', available > 0 ? 'bg-success' : 'bg-warn')}
              aria-hidden
            />
            {available > 0 ? (
              <span>
                In stock at {branch?.name}
                <span className="text-ink-muted"> · {available} available</span>
              </span>
            ) : (
              <span className="text-warn">Out of stock at {branch?.name}</span>
            )}
          </p>
          {d.kind === 'livestock' && d.notYetForSale > 0 && (
            <p className="mt-1 text-sm text-ink-muted">
              {d.notYetForSale} more are settling in (quarantine) and not for sale yet.
            </p>
          )}

          {tiers.length > 1 && (
            <div className="mt-6 overflow-hidden rounded-xl border border-line">
              <p className="bg-sand px-4 py-2 text-sm font-medium">Trade prices</p>
              <table className="w-full text-sm">
                <tbody className="divide-y divide-line">
                  {tiers.map((t) => (
                    <tr key={t.minQuantity}>
                      <td className="px-4 py-2 text-ink-muted">From {t.minQuantity}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{money(t.price)} each</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {d.kind === 'product' && d.variants.length > 1 && (
            <fieldset className="mt-7">
              <legend className="mb-2.5 text-sm font-medium">
                Option: <span className="font-normal text-ink-muted">{variant?.name}</span>
              </legend>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Option">
                {d.variants.map((v) => (
                  <button
                    key={v.variantId}
                    type="button"
                    role="radio"
                    aria-checked={variant?.variantId === v.variantId}
                    onClick={() => setVariantId(v.variantId)}
                    className={cx(
                      'min-h-11 rounded-lg border px-4 text-sm transition-colors',
                      variant?.variantId === v.variantId
                        ? 'border-abyss bg-abyss text-white'
                        : 'border-line bg-surface hover:border-ink/30',
                      v.available <= 0 && 'text-ink-faint line-through',
                    )}
                  >
                    {v.name} · {money(v.price)}
                  </button>
                ))}
              </div>
            </fieldset>
          )}

          {available > 0 && (
            <div className="mt-7 flex flex-wrap items-stretch gap-3">
              <div className="flex min-h-12 items-center rounded-full border border-line bg-surface">
                <button
                  type="button"
                  onClick={() => step(-1)}
                  className="flex size-12 items-center justify-center rounded-full text-ink-muted hover:text-ink"
                  aria-label="One less"
                >
                  <Minus className="size-4" aria-hidden />
                </button>
                <label className="sr-only" htmlFor="qty">
                  {d.kind === 'livestock' ? 'Heads' : 'Quantity'}
                </label>
                <input
                  id="qty"
                  inputMode={d.kind === 'livestock' ? 'numeric' : 'decimal'}
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  className="w-12 bg-transparent text-center font-medium tabular-nums focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => step(1)}
                  className="flex size-12 items-center justify-center rounded-full text-ink-muted hover:text-ink"
                  aria-label="One more"
                >
                  <Plus className="size-4" aria-hidden />
                </button>
              </div>
              <Button size="lg" className="flex-1" onClick={add}>
                Add to cart · {money(Math.round(price * qtyNow))}
              </Button>
            </div>
          )}
          <div className="mt-4 space-y-3">
            {error && <Alert>{error}</Alert>}
            {added && (
              <Alert kind="success">
                {added}{' '}
                <Link href={`/${slug}/cart`} className="font-medium underline">
                  Go to cart
                </Link>
              </Alert>
            )}
            {d.onlineNote && <Alert kind="info">{d.onlineNote}</Alert>}
          </div>

          {/* How it gets to you: only what this branch really does. */}
          <ul className="mt-8 divide-y divide-line rounded-xl border border-line bg-surface text-sm">
            {facts.pickup && (
              <InfoRow icon={<Store className="size-5" aria-hidden />} title={`Pick up at ${branch?.name}`}>
                {branch?.pickupNote ?? 'Order here, collect it at the shop.'}
              </InfoRow>
            )}
            {d.kind === 'livestock' ? (
              <InfoRow icon={<Truck className="size-5" aria-hidden />} title="Live animals travel with care">
                {d.livestockMode === 'pickup_only' || !facts.livestockDelivery
                  ? 'Pickup at the shop only. Never sent by courier.'
                  : 'Pickup, or the shop’s own delivery where it takes live animals. Never sent by courier.'}
              </InfoRow>
            ) : (
              (facts.delivery || facts.courier) && (
                <InfoRow
                  icon={<Truck className="size-5" aria-hidden />}
                  title={facts.courier ? 'Delivery and courier shipping' : 'Local delivery'}
                >
                  Fees depend on your area and are shown in the cart before you pay.
                </InfoRow>
              )
            )}
            {d.kind === 'livestock' && (
              <InfoRow icon={<ShieldCheck className="size-5" aria-hidden />} title="Out of quarantine">
                Only stock that has finished quarantine and is not on hold can be ordered.
              </InfoRow>
            )}
          </ul>

          {d.kind === 'livestock' && d.species && (
            <section className="mt-8 rounded-xl bg-sand p-5">
              <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-ink-muted">About this species</h2>
              <p className="mt-2 font-display text-xl font-medium">{d.species.commonName}</p>
              <p className="text-sm italic text-ink-muted">{d.species.scientificName}</p>
              {d.species.careLevel && (
                <p className="mt-3 text-sm">
                  <span className="text-ink-muted">Care level:</span>{' '}
                  <span className="font-medium capitalize">{d.species.careLevel}</span>
                </p>
              )}
              {d.species.legalNotes && <p className="mt-2 text-sm text-ink-muted">{d.species.legalNotes}</p>}
            </section>
          )}

          {d.kind === 'product' && d.description && (
            <section className="mt-8 border-t border-line pt-8">
              <h2 className="font-display text-xl font-medium">Details</h2>
              <p className="mt-3 whitespace-pre-line leading-relaxed text-ink-muted">{d.description}</p>
            </section>
          )}
        </div>
      </div>

      <Related currentId={d.id} kind={d.kind} categoryId={categoryId} />
    </div>
  );
}

function InfoRow({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3.5 p-4">
      <span className="mt-0.5 text-brand-700">{icon}</span>
      <div>
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 text-ink-muted">{children}</p>
      </div>
    </li>
  );
}

/** More from the same category (or the same type when the item has none). */
function Related({
  currentId,
  kind,
  categoryId,
}: {
  currentId: string;
  kind: 'product' | 'livestock';
  categoryId: string | undefined;
}) {
  const { slug } = useStore();
  const filters = categoryId ? { categoryId } : { kind };
  const related = useCatalog(filters, { limit: 5 });
  const items = related.items.filter((i) => i.id !== currentId).slice(0, 4);
  if (items.length === 0) return null;
  return (
    <section className="mt-24">
      <div className="mb-6 flex items-end justify-between gap-4">
        <h2 className="font-display text-2xl font-medium sm:text-3xl">You may also like</h2>
        <Link
          href={catalogHref(slug, filters)}
          className="shrink-0 text-sm font-medium text-brand-700 hover:text-brand-900"
        >
          See more
        </Link>
      </div>
      <ProductGrid items={items} />
    </section>
  );
}
