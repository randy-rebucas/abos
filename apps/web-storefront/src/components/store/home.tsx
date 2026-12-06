'use client';

import { ONLINE_METHODS } from '@abos/contracts';
import { ArrowRight, ArrowUpRight, CreditCard, Fish, Mail, MapPin, Phone, Store, Truck } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Alert, ButtonLink, CardSkeletons, Eyebrow, excerpt, SectionHeading } from '@/components/ui';
import { useCatalog } from '@/lib/catalog';
import { formatMoney, formatMoneyShort } from '@/lib/format';
import { useStore } from '@/lib/store';
import { branchFacts, catalogHref, KIND_LABELS } from '@/lib/store-facts';
import { ProductGrid } from './product-card';

/** The store's front page: hero, ways in, the shop's picks, the range, and where to find the shop. */
export function StoreHome() {
  const { info } = useStore();
  if (info.branches.length === 0) return <Closed />;
  return (
    <>
      <Hero />
      <ServiceStrip />
      <div className="mx-auto max-w-7xl space-y-20 px-4 pt-16 sm:space-y-24 sm:px-6">
        <ShopByKind />
        <Featured />
        <Categories />
        <TheRange />
      </div>
      <VisitUs />
    </>
  );
}

/** No branch takes online orders: say so plainly, and how to reach the shop. */
function Closed() {
  const { info } = useStore();
  return (
    <section className="relative isolate overflow-hidden bg-abyss">
      <Image src="/images/aquascape.jpg" alt="" fill preload sizes="100vw" className="-z-10 object-cover object-[70%_center] opacity-80" />
      <div className="absolute inset-0 -z-10 bg-gradient-to-r from-abyss via-abyss/80 to-abyss/20" />
      <div className="mx-auto max-w-7xl px-4 py-24 sm:px-6 sm:py-32">
        <div className="max-w-xl">
          <Eyebrow className="text-brand-100/90">{info.name}</Eyebrow>
          <h1 className="mt-4 font-display text-4xl font-medium leading-[1.05] text-white sm:text-5xl">
            Online ordering is closed for now
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-white/75">
            {info.tagline ?? 'The shop is not taking online orders at the moment. Check back soon.'}
          </p>
          {(info.contactPhone || info.contactEmail) && (
            <div className="mt-9 flex flex-wrap gap-3">
              {info.contactPhone && (
                <a href={`tel:${info.contactPhone.replace(/\s+/g, '')}`} className="inline-flex min-h-12 items-center gap-2 rounded-full bg-white px-7 font-medium text-abyss hover:bg-brand-50">
                  <Phone className="size-4" aria-hidden /> Call {info.contactPhone}
                </a>
              )}
              {info.contactEmail && (
                <a href={`mailto:${info.contactEmail}`} className="inline-flex min-h-12 items-center gap-2 rounded-full border border-white/40 px-7 font-medium text-white hover:bg-white/10">
                  <Mail className="size-4" aria-hidden /> Email the shop
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Hero() {
  const { slug, info, branchId } = useStore();
  const branch = info.branches.find((b) => b.id === branchId);
  const headline = info.tagline ?? info.name;
  return (
    <section className="relative isolate overflow-hidden bg-abyss">
      <Image
        src="/images/aquascape.jpg"
        alt=""
        fill
        preload
        sizes="100vw"
        className="-z-10 object-cover object-[70%_center] opacity-90"
      />
      <div className="absolute inset-0 -z-10 bg-gradient-to-r from-abyss via-abyss/75 to-abyss/10" />
      <div className="absolute inset-x-0 bottom-0 -z-10 h-32 bg-gradient-to-t from-abyss/60 to-transparent" />
      <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28 lg:py-36">
        <div className="max-w-xl">
          <Eyebrow className="text-brand-100/90">
            {info.tagline ? info.name : branch ? `Online at ${branch.name}` : 'Online store'}
          </Eyebrow>
          <h1 className="mt-4 font-display text-4xl font-medium leading-[1.05] text-white sm:text-5xl lg:text-6xl">
            {headline}
          </h1>
          {info.about && (
            <p className="mt-5 max-w-lg text-base leading-relaxed text-white/75 sm:text-lg">
              {excerpt(info.about, 200)}
            </p>
          )}
          <div className="mt-9 flex flex-wrap gap-3">
            <ButtonLink href={catalogHref(slug, { kind: 'livestock' })} variant="inverse" size="lg">
              Shop live fish <ArrowRight className="size-4" aria-hidden />
            </ButtonLink>
            <ButtonLink href={catalogHref(slug, { kind: 'product' })} variant="outline-inverse" size="lg">
              Browse supplies
            </ButtonLink>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Four plain facts about ordering here, each read from the branch and store settings. */
function ServiceStrip() {
  const { info, branchId } = useStore();
  const branch = info.branches.find((b) => b.id === branchId);
  const f = branchFacts(branch);
  const items: { icon: ReactNode; title: string; text: string }[] = [];
  if (f.pickup)
    items.push({
      icon: <Store className="size-5" aria-hidden />,
      title: 'Pick up in store',
      text: branch?.pickupNote ? excerpt(branch.pickupNote, 70) : `Order online, collect at ${branch?.name}.`,
    });
  if (f.delivery)
    items.push({
      icon: <Truck className="size-5" aria-hidden />,
      title: 'Local delivery',
      text:
        f.freeShippingFrom === 0
          ? 'Free to some areas.'
          : f.freeShippingFrom !== null
            ? `Free from ${formatMoneyShort(f.freeShippingFrom, info.currency)} in some areas.`
            : 'Fees by area, shown before you pay.',
    });
  items.push({
    icon: <Fish className="size-5" aria-hidden />,
    title: 'Only settled fish',
    text: 'Fish in quarantine or on hold are never sold.',
  });
  if (info.onlinePayment && info.onlineMethods.length > 0)
    items.push({
      icon: <CreditCard className="size-5" aria-hidden />,
      title: 'Pay securely online',
      text: `${info.onlineMethods.map((m) => ONLINE_METHODS[m]).join(', ')} through PayMongo.`,
    });
  else if (info.payAtPickup)
    items.push({
      icon: <CreditCard className="size-5" aria-hidden />,
      title: 'Pay at pickup',
      text: 'Reserve online, pay when you collect.',
    });
  return (
    <section aria-label="Ordering here" className="border-b border-line bg-surface">
      <ul className="mx-auto grid max-w-7xl grid-cols-1 divide-y divide-line px-4 sm:grid-cols-2 sm:divide-y-0 sm:px-6 lg:grid-cols-4 lg:divide-x">
        {items.map((i) => (
          <li key={i.title} className="flex gap-3.5 py-5 lg:px-6 lg:first:pl-0">
            <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700">
              {i.icon}
            </span>
            <div>
              <p className="font-medium">{i.title}</p>
              <p className="mt-0.5 text-sm text-ink-muted">{i.text}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ShopByKind() {
  const { slug, info, branchId } = useStore();
  const f = branchFacts(info.branches.find((b) => b.id === branchId));
  const tiles = [
    {
      kind: 'livestock' as const,
      image: '/images/live-fish.jpg',
      title: KIND_LABELS.livestock,
      text: f.livestockDelivery
        ? 'Pick up at the shop, or local delivery where the shop takes live animals.'
        : 'Picked up at the shop, so they travel the shortest way home.',
    },
    {
      kind: 'product' as const,
      image: '/images/supplies.jpg',
      title: KIND_LABELS.product,
      text: f.courier
        ? 'Food, filtration, lighting and water care. Courier shipping available.'
        : 'Food, filtration, lighting and water care for your tank.',
    },
  ];
  return (
    <section aria-labelledby="shop-by">
      <h2 id="shop-by" className="sr-only">
        Shop by type
      </h2>
      <div className="grid gap-4 sm:gap-6 md:grid-cols-2">
        {tiles.map((t) => (
          <Link
            key={t.kind}
            href={catalogHref(slug, { kind: t.kind })}
            className="group relative isolate flex aspect-[4/3] items-end overflow-hidden rounded-2xl bg-abyss sm:aspect-[16/11]"
          >
            <Image
              src={t.image}
              alt=""
              fill
              sizes="(min-width: 768px) 50vw, 100vw"
              className="-z-10 object-cover transition-transform duration-700 ease-out group-hover:scale-[1.03]"
            />
            <div className="absolute inset-0 -z-10 bg-gradient-to-t from-abyss/90 via-abyss/30 to-transparent" />
            <div className="flex w-full items-end justify-between gap-4 p-6 sm:p-8">
              <div className="max-w-sm">
                <h3 className="font-display text-2xl font-medium text-white sm:text-3xl">{t.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-white/75">{t.text}</p>
              </div>
              <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-white text-abyss transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5">
                <ArrowUpRight className="size-5" aria-hidden />
              </span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Featured() {
  const { slug } = useStore();
  const featured = useCatalog({ featured: true }, { limit: 8 });
  if (featured.isLoading)
    return (
      <section>
        <SectionHeading eyebrow="Chosen by the shop" title="Shop picks" />
        <CardSkeletons />
      </section>
    );
  if (featured.items.length === 0) return null;
  return (
    <section>
      <SectionHeading
        eyebrow="Chosen by the shop"
        title="Shop picks"
        action={{ href: catalogHref(slug, { all: true }), label: 'Shop all' }}
      />
      <ProductGrid items={featured.items} />
    </section>
  );
}

function Categories() {
  const { slug, info } = useStore();
  if (info.categories.length === 0) return null;
  return (
    <section>
      <SectionHeading eyebrow="Find it faster" title="Browse by category" />
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {info.categories.map((c) => (
          <li key={c.id}>
            <Link
              href={catalogHref(slug, { categoryId: c.id })}
              className="group flex min-h-16 items-center justify-between gap-3 rounded-xl border border-line bg-surface px-5 py-4 transition-colors hover:border-brand-500 hover:bg-brand-50"
            >
              <span className="font-medium">{c.name}</span>
              <ArrowRight
                className="size-4 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5 group-hover:text-brand-700"
                aria-hidden
              />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TheRange() {
  const { slug } = useStore();
  const range = useCatalog({}, { limit: 8 });
  return (
    <section>
      <SectionHeading
        eyebrow="In the shop now"
        title="The range"
        action={{ href: catalogHref(slug, { all: true }), label: 'View everything' }}
      />
      {range.isError ? (
        <Alert>Could not load the catalog. Try again in a moment.</Alert>
      ) : range.isLoading ? (
        <CardSkeletons count={8} />
      ) : range.items.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-line px-6 py-16 text-center text-ink-muted">
          Nothing is listed online at this branch yet.
        </p>
      ) : (
        <>
          <ProductGrid items={range.items} />
          {range.hasNextPage && (
            <div className="mt-10 flex justify-center">
              <ButtonLink href={catalogHref(slug, { all: true })} variant="secondary" size="lg">
                View the full catalog <ArrowRight className="size-4" aria-hidden />
              </ButtonLink>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Where the shop is: branches, pickup notes, delivery zones and contact, from the store settings. */
function VisitUs() {
  const { info } = useStore();
  return (
    <section className="mt-24 bg-sand">
      <div className="mx-auto grid max-w-7xl items-center gap-10 px-4 py-16 sm:px-6 lg:grid-cols-2 lg:gap-16 lg:py-20">
        <div className="relative aspect-[4/3] overflow-hidden rounded-2xl">
          <Image src="/images/shop-tanks.jpg" alt="" fill sizes="(min-width: 1024px) 50vw, 100vw" className="object-cover" />
        </div>
        <div>
          <Eyebrow>{info.branches.length > 1 ? 'Our branches' : 'Visit the shop'}</Eyebrow>
          <h2 className="mt-2 font-display text-3xl font-medium sm:text-4xl">
            See them in person at {info.name}
          </h2>
          <ul className="mt-8 space-y-6">
            {info.branches.map((b) => {
              const zones = b.delivery ? b.zones : [];
              return (
                <li key={b.id} className="flex gap-4">
                  <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full bg-surface text-brand-700">
                    <MapPin className="size-5" aria-hidden />
                  </span>
                  <div className="text-sm">
                    <p className="text-base font-medium">{b.name}</p>
                    {b.address && <p className="mt-0.5 text-ink-muted">{b.address}</p>}
                    {b.pickup && b.pickupNote && <p className="mt-1.5">{b.pickupNote}</p>}
                    {zones.length > 0 && (
                      <p className="mt-1.5 text-ink-muted">
                        Delivers to{' '}
                        {zones
                          .map(
                            (z) =>
                              `${z.name} (${z.fee === 0 ? 'free' : formatMoney(z.fee, info.currency)}${
                                z.freeOver !== null ? `, free from ${formatMoneyShort(z.freeOver, info.currency)}` : ''
                              })`,
                          )
                          .join(', ')}
                        .
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {(info.contactPhone || info.contactEmail) && (
            <div className="mt-8 flex flex-wrap gap-3">
              {info.contactPhone && (
                <a
                  href={`tel:${info.contactPhone.replace(/\s+/g, '')}`}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full bg-surface px-5 text-sm font-medium hover:bg-white/70"
                >
                  <Phone className="size-4" aria-hidden /> {info.contactPhone}
                </a>
              )}
              {info.contactEmail && (
                <a
                  href={`mailto:${info.contactEmail}`}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full bg-surface px-5 text-sm font-medium hover:bg-white/70"
                >
                  <Mail className="size-4" aria-hidden /> {info.contactEmail}
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
