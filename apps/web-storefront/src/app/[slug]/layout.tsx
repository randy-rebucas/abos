'use client';

import { ShoppingCart } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Alert, Loading } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { cartCount } from '@/lib/cart';
import { useSession } from '@/lib/session';
import { StoreProvider, useStore, useStoreInfo, useStoreSlug } from '@/lib/store';

export default function StoreLayout({ children }: { children: ReactNode }) {
  const slug = useStoreSlug();
  const info = useStoreInfo(slug);
  if (info.isLoading) return <Loading />;
  if (info.isError)
    return (
      <main className="mx-auto max-w-xl px-4 py-24 text-center">
        {info.error instanceof ApiError && info.error.status === 404 ? (
          <>
            <h1 className="text-xl font-semibold">This store is not open</h1>
            <p className="mt-2 text-ink-muted">Check the link with the shop.</p>
          </>
        ) : (
          <Alert>{errorMessage(info.error)}</Alert>
        )}
      </main>
    );
  return (
    <StoreProvider slug={slug} info={info.data!}>
      <Header />
      <TradeBar />
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
      <Footer />
    </StoreProvider>
  );
}

function Header() {
  const { slug, info, cart } = useStore();
  const s = useSession();
  const n = cartCount(cart);
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex max-w-6xl items-center gap-4 px-4 py-3">
        <Link href={`/${slug}`} className="min-w-0 flex-1">
          <span className="block truncate text-lg font-semibold">{info.name}</span>
          {info.tagline && <span className="block truncate text-xs text-ink-muted">{info.tagline}</span>}
        </Link>
        {s.buyer ? (
          <Link href={`/${slug}/orders`} className="text-sm text-ink-muted hover:text-ink">
            My orders
          </Link>
        ) : s.buyer === null ? (
          <Link
            href={`/sign-in?next=${encodeURIComponent(`/${slug}`)}`}
            className="text-sm text-ink-muted hover:text-ink"
          >
            Sign in
          </Link>
        ) : null}
        <Link
          href={`/${slug}/cart`}
          className="relative inline-flex min-h-11 items-center gap-2 rounded-md border border-line px-3 text-sm font-medium hover:bg-canvas"
          aria-label={`Cart, ${n} ${n === 1 ? 'item' : 'items'}`}
        >
          <ShoppingCart className="size-4" aria-hidden /> Cart
          {n > 0 && (
            <span className="rounded-full bg-brand-600 px-1.5 text-xs text-white tabular-nums">{n}</span>
          )}
        </Link>
      </div>
    </header>
  );
}

/** For a wholesale buyer (ADR-040): ordering for the business at its prices, or shopping as themselves. */
function TradeBar() {
  const { business, trade, setTrade } = useStore();
  if (!business) return null;
  return (
    <div className="border-b border-line bg-brand-50">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-2 text-sm">
        <p className="min-w-0 flex-1">
          {trade ? (
            <>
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

function Footer() {
  const { info } = useStore();
  return (
    <footer className="mx-auto max-w-6xl px-4 py-10 text-sm text-ink-muted">
      <p>
        {info.name}
        {info.contactPhone && ` · ${info.contactPhone}`}
        {info.contactEmail && ` · ${info.contactEmail}`}
      </p>
      <p className="mt-1 text-xs">Prices include VAT. Payments online go to the shop through PayMongo.</p>
    </footer>
  );
}
