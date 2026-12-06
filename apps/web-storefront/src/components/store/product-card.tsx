'use client';

import type { StoreCatalogEntry } from '@abos/contracts';
import { Fish, Package } from 'lucide-react';
import Link from 'next/link';
import { formatMoney } from '@/lib/format';
import { useStore } from '@/lib/store';
import { KIND_LABELS } from '@/lib/store-facts';

/** A catalog tile: square photo, category, name, price (the trade price for a wholesale buyer). */
export function ProductCard({ item }: { item: StoreCatalogEntry }) {
  const { slug, info, trade } = useStore();
  const money = (v: number) => formatMoney(v, info.currency);
  const tradePrice = trade && item.wholesaleFrom !== null && item.wholesaleFrom < item.priceFrom;
  const Placeholder = item.kind === 'livestock' ? Fish : Package;
  return (
    <Link href={`/${slug}/items/${item.kind}/${item.id}`} className="group block">
      <div className="relative aspect-square overflow-hidden rounded-xl bg-sand">
        {item.imageUrl ? (
          // Signed object-storage URLs: plain <img>, no image optimiser in between.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.imageUrl}
            alt=""
            loading="lazy"
            className={`size-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04] ${
              item.available ? '' : 'opacity-60 grayscale-[40%]'
            }`}
          />
        ) : (
          <div className="flex size-full items-center justify-center">
            <Placeholder className="size-12 text-ink-faint/70" strokeWidth={1.25} aria-hidden />
          </div>
        )}
        <div className="absolute left-2.5 top-2.5 flex flex-wrap gap-1.5">
          {item.featured && (
            <span className="rounded-full bg-coral px-2.5 py-1 text-[0.7rem] font-semibold uppercase tracking-wide text-white">
              Shop pick
            </span>
          )}
          {item.kind === 'livestock' && (
            <span className="rounded-full bg-white/90 px-2.5 py-1 text-[0.7rem] font-semibold uppercase tracking-wide text-brand-700 backdrop-blur">
              Live
            </span>
          )}
        </div>
        {!item.available && (
          <span className="absolute inset-x-2.5 bottom-2.5 rounded-lg bg-abyss/80 py-1.5 text-center text-xs font-medium text-white backdrop-blur">
            Sold out
          </span>
        )}
      </div>
      <div className="pt-3">
        <p className="truncate text-[0.7rem] font-medium uppercase tracking-[0.12em] text-ink-faint">
          {item.category ?? KIND_LABELS[item.kind]}
        </p>
        <h3 className="mt-1 line-clamp-2 font-medium leading-snug text-ink group-hover:text-brand-700">
          {item.name}
        </h3>
        <p className="mt-1.5 text-sm tabular-nums">
          {tradePrice ? (
            <>
              <span className="font-semibold text-brand-700">{money(item.wholesaleFrom!)}</span>{' '}
              <span className="text-xs text-ink-faint line-through">{money(item.priceFrom)}</span>
              <span className="ml-1 text-xs text-ink-muted">trade</span>
            </>
          ) : (
            <span className="font-semibold">{money(item.priceFrom)}</span>
          )}
          {item.kind === 'livestock' && <span className="text-ink-muted"> each</span>}
        </p>
      </div>
    </Link>
  );
}

export function ProductGrid({ items }: { items: StoreCatalogEntry[] }) {
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-9 sm:gap-x-6 lg:grid-cols-4">
      {items.map((i) => (
        <li key={`${i.kind}:${i.id}`}>
          <ProductCard item={i} />
        </li>
      ))}
    </ul>
  );
}
