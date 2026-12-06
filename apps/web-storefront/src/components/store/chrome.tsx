'use client';

import { ONLINE_METHODS } from '@abos/contracts';
import { Mail, MapPin, Phone, Search, ShoppingBag, User } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { cx } from '@/components/ui';
import { cartCount } from '@/lib/cart';
import { formatMoneyShort } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useStore } from '@/lib/store';
import { branchFacts, catalogHref, KIND_LABELS, readFilters } from '@/lib/store-facts';

/** The dark strip on top: where you shop, and what that branch really offers. */
function UtilityBar() {
  const { info, branchId, setBranchId } = useStore();
  const branch = info.branches.find((b) => b.id === branchId);
  const f = branchFacts(branch);
  const facts = [
    f.pickup ? 'Order online, pick up in store' : null,
    f.delivery
      ? f.freeShippingFrom !== null && f.freeShippingFrom > 0
        ? `Free local delivery from ${formatMoneyShort(f.freeShippingFrom, info.currency)}`
        : 'Local delivery'
      : null,
    f.courier ? 'Courier shipping for supplies' : null,
  ].filter(Boolean);
  return (
    <div className="bg-abyss text-[0.8rem] text-white/75">
      <div className="mx-auto flex max-w-7xl items-center gap-4 px-4 py-2 sm:px-6">
        {branch && (
        <div className="flex min-w-0 items-center gap-1.5">
          <MapPin className="size-3.5 shrink-0 text-brand-200" aria-hidden />
          {info.branches.length > 1 ? (
            <label className="flex min-w-0 items-center gap-1">
              <span className="hidden sm:inline">Shopping at</span>
              <select
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                className="min-h-8 max-w-48 cursor-pointer truncate rounded bg-transparent pr-1 font-medium text-white hover:bg-white/10 [&>option]:text-ink"
              >
                {info.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="truncate font-medium text-white">{branch.name}</span>
          )}
        </div>
        )}
        <p className="hidden min-w-0 flex-1 truncate text-center md:block">{facts.join('  ·  ')}</p>
        {info.contactPhone && (
          <a
            href={`tel:${info.contactPhone.replace(/\s+/g, '')}`}
            className="ml-auto hidden items-center gap-1.5 hover:text-white sm:flex md:ml-0"
          >
            <Phone className="size-3.5" aria-hidden /> {info.contactPhone}
          </a>
        )}
      </div>
    </div>
  );
}

export function StoreHeader() {
  const { slug, info, cart } = useStore();
  const s = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const filters = readFilters(params);
  const onCatalog = pathname === `/${slug}`;
  const [text, setText] = useState(filters.q);
  useEffect(() => setText(filters.q), [filters.q]);
  const n = cartCount(cart);

  const search = (e: FormEvent) => {
    e.preventDefault();
    router.push(catalogHref(slug, { q: text.trim(), all: true }));
  };
  const searchBox = (id: string) => (
    <form role="search" onSubmit={search} className="relative w-full">
      <label htmlFor={id} className="sr-only">
        Search the store
      </label>
      <Search
        className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-ink-faint"
        aria-hidden
      />
      <input
        id={id}
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Search fish, plants, food, filters…"
        className="min-h-11 w-full rounded-full border border-line bg-canvas pl-11 pr-4 text-sm placeholder:text-ink-faint hover:border-ink/25 focus:border-brand-500 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-brand-500/20"
      />
    </form>
  );

  const nav: { label: string; href: string; active: boolean }[] = [
    {
      label: 'Shop all',
      href: catalogHref(slug, { all: true }),
      active: onCatalog && params.get('view') === 'all' && !filters.kind && !filters.categoryId,
    },
    {
      label: KIND_LABELS.livestock,
      href: catalogHref(slug, { kind: 'livestock' }),
      active: onCatalog && filters.kind === 'livestock' && !filters.categoryId,
    },
    {
      label: KIND_LABELS.product,
      href: catalogHref(slug, { kind: 'product' }),
      active: onCatalog && filters.kind === 'product' && !filters.categoryId,
    },
    ...info.categories.map((c) => ({
      label: c.name,
      href: catalogHref(slug, { categoryId: c.id }),
      active: onCatalog && filters.categoryId === c.id,
    })),
  ];

  return (
    <>
      <UtilityBar />
      <header className="sticky top-0 z-40 border-b border-line bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85">
        <div className="mx-auto flex max-w-7xl items-center gap-4 px-4 py-3 sm:gap-8 sm:px-6">
          <Link href={`/${slug}`} className="min-w-0 shrink-0 lg:min-w-48">
            <span className="block max-w-[52vw] truncate font-display text-xl font-semibold sm:max-w-none sm:text-2xl">
              {info.name}
            </span>
          </Link>
          <div className="hidden max-w-xl flex-1 md:block">{searchBox('search-desktop')}</div>
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            {s.buyer !== undefined && (
              <Link
                href={
                  s.buyer ? `/${slug}/orders` : `/sign-in?next=${encodeURIComponent(`/${slug}`)}`
                }
                className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-sm font-medium text-ink-muted hover:bg-sand hover:text-ink"
              >
                <User className="size-[1.15rem]" aria-hidden />
                <span className="hidden sm:inline">{s.buyer ? 'My orders' : 'Sign in'}</span>
                <span className="sr-only sm:hidden">{s.buyer ? 'My orders' : 'Sign in'}</span>
              </Link>
            )}
            <Link
              href={`/${slug}/cart`}
              className="relative inline-flex min-h-11 items-center gap-2 rounded-full bg-abyss px-4 text-sm font-medium text-white hover:bg-abyss-soft"
              aria-label={`Cart, ${n} ${n === 1 ? 'item' : 'items'}`}
            >
              <ShoppingBag className="size-[1.15rem]" aria-hidden />
              <span className="hidden sm:inline">Cart</span>
              <span
                className={cx(
                  'min-w-5 rounded-full px-1.5 text-center text-xs font-semibold tabular-nums',
                  n > 0 ? 'bg-coral text-white' : 'bg-white/15 text-white/80',
                )}
              >
                {n}
              </span>
            </Link>
          </div>
        </div>
        <div className="px-4 pb-3 md:hidden">{searchBox('search-mobile')}</div>
        <nav aria-label="Shop" className="border-t border-line/70">
          <ul className="no-scrollbar mx-auto flex max-w-7xl gap-6 overflow-x-auto px-4 sm:px-6">
            {nav.map((l) => (
              <li key={l.href} className="shrink-0">
                <Link
                  href={l.href}
                  aria-current={l.active ? 'page' : undefined}
                  className={cx(
                    'block border-b-2 py-3 text-sm transition-colors',
                    l.active
                      ? 'border-brand-600 font-medium text-ink'
                      : 'border-transparent text-ink-muted hover:border-line hover:text-ink',
                  )}
                >
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>
    </>
  );
}

/** For a wholesale buyer (ADR-040): ordering for the business at its prices, or shopping as themselves. */
export function TradeBar() {
  const { business, trade, setTrade } = useStore();
  if (!business) return null;
  return (
    <div className="border-b border-brand-200 bg-brand-50">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-2 text-sm sm:px-6">
        <p className="min-w-0 flex-1 text-brand-900">
          {trade ? (
            <>
              <span className="mr-2 rounded-full bg-brand-600 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-white">
                Trade
              </span>
              Ordering for <span className="font-medium">{business.business}</span>
              {business.hasPriceList ? ', at its prices.' : '.'}
            </>
          ) : (
            'Shopping for yourself, at shop prices.'
          )}
        </p>
        <button
          type="button"
          className="min-h-11 font-medium text-brand-700 hover:underline"
          onClick={() => setTrade(!trade)}
        >
          {trade ? 'Shop for myself instead' : `Order for ${business.business}`}
        </button>
      </div>
    </div>
  );
}

export function StoreFooter() {
  const { slug, info } = useStore();
  const s = useSession();
  const shopLinks = [
    { label: 'Shop all', href: catalogHref(slug, { all: true }) },
    { label: KIND_LABELS.livestock, href: catalogHref(slug, { kind: 'livestock' }) },
    { label: KIND_LABELS.product, href: catalogHref(slug, { kind: 'product' }) },
    ...info.categories.slice(0, 5).map((c) => ({ label: c.name, href: catalogHref(slug, { categoryId: c.id }) })),
  ];
  const accountLinks = s.buyer
    ? [
        { label: 'My orders', href: `/${slug}/orders` },
        { label: 'Cart', href: `/${slug}/cart` },
      ]
    : [
        { label: 'Sign in', href: `/sign-in?next=${encodeURIComponent(`/${slug}`)}` },
        { label: 'Create an account', href: `/sign-up?next=${encodeURIComponent(`/${slug}`)}` },
        { label: 'Cart', href: `/${slug}/cart` },
      ];
  const payments = [
    ...(info.onlinePayment ? info.onlineMethods.map((m) => ONLINE_METHODS[m]) : []),
    ...(info.payAtPickup ? ['Pay at pickup'] : []),
  ];
  return (
    <footer className="bg-abyss text-sm text-white/65">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1.2fr]">
        <div>
          <p className="font-display text-2xl font-semibold text-white">{info.name}</p>
          {info.tagline && <p className="mt-2 max-w-xs leading-relaxed">{info.tagline}</p>}
          <ul className="mt-5 space-y-2">
            {info.contactPhone && (
              <li>
                <a
                  href={`tel:${info.contactPhone.replace(/\s+/g, '')}`}
                  className="inline-flex items-center gap-2 hover:text-white"
                >
                  <Phone className="size-4 text-brand-200" aria-hidden /> {info.contactPhone}
                </a>
              </li>
            )}
            {info.contactEmail && (
              <li>
                <a href={`mailto:${info.contactEmail}`} className="inline-flex items-center gap-2 hover:text-white">
                  <Mail className="size-4 text-brand-200" aria-hidden /> {info.contactEmail}
                </a>
              </li>
            )}
          </ul>
        </div>
        <FooterColumn title="Shop" links={shopLinks} />
        <FooterColumn title="Your account" links={accountLinks} />
        {info.branches.length > 0 && (
        <div>
          <h2 className="mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-white">
            {info.branches.length > 1 ? 'Our branches' : 'Visit us'}
          </h2>
          <ul className="space-y-4">
            {info.branches.map((b) => (
              <li key={b.id}>
                <p className="font-medium text-white/90">{b.name}</p>
                {b.address && <p className="mt-0.5 leading-relaxed">{b.address}</p>}
              </li>
            ))}
          </ul>
        </div>
        )}
      </div>
      <div className="border-t border-white/10">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-6 text-xs sm:px-6 md:flex-row md:items-center md:justify-between">
          <p>Prices include VAT. Online payments go straight to {info.name} through PayMongo.</p>
          {payments.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Ways to pay">
              {payments.map((p) => (
                <li key={p} className="rounded border border-white/15 px-2 py-1 text-white/80">
                  {p}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </footer>
  );
}

function FooterColumn({ title, links }: { title: string; links: { label: string; href: string }[] }) {
  return (
    <div>
      <h2 className="mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-white">{title}</h2>
      <ul className="space-y-2.5">
        {links.map((l) => (
          <li key={l.href}>
            <Link href={l.href} className="hover:text-white">
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
