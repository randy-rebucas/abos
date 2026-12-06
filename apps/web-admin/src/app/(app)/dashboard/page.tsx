'use client';

import type { Member, ProductSummary, Valuation } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { NeedsAttention } from '@/components/dashboard/attention';
import {
  KpiCard,
  SalesBreakdowns,
  SalesKpis,
  SalesTrendChart,
  useSalesOverview,
} from '@/components/dashboard/sales-overview';
import { useCurrency } from '@/components/finance-fields';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/format';
import { useReportsAccess } from '@/lib/reports';
import plantedTank from '../../../../public/images/planted-tank.jpg';

function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

/** The photo banner (public/images/CREDITS.md: CC BY 2.0, credited on the banner). */
function Banner({ name, subtitle }: { name: string; subtitle: string }) {
  return (
    <div className="relative mb-6 overflow-hidden rounded-xl bg-muted">
      <Image
        src={plantedTank}
        alt=""
        fill
        priority
        sizes="(min-width: 1280px) 1100px, 100vw"
        placeholder="blur"
        className="object-cover object-[50%_35%]"
      />
      <div className="absolute inset-0 bg-linear-to-r from-black/70 via-black/40 to-black/5" />
      <div className="relative flex min-h-36 flex-col justify-end gap-1 p-6 text-white md:min-h-40">
        <p className="text-sm text-white/80">
          {new Date().toLocaleDateString('en-PH', { weekday: 'long', month: 'long', day: 'numeric' })}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">
          {greeting()}, {name}
        </h1>
        <p className="text-sm text-white/80">{subtitle}</p>
      </div>
      <a
        href="https://commons.wikimedia.org/wiki/File:Planted_Tank_03_-_Flickr_-_The_Wandering_Angel.jpg"
        target="_blank"
        rel="noreferrer"
        className="absolute right-3 bottom-2 text-[10px] text-white/60 hover:text-white"
      >
        Photo: The Wandering Angel, CC BY 2.0
      </a>
    </div>
  );
}

function StockValueCard() {
  const { tenant } = useAuth();
  const currency = useCurrency();
  const valuation = useQuery({
    queryKey: ['inventory-valuation', tenant?.tenant.id, 'all'],
    queryFn: () => api<Valuation>('/inventory/valuation'),
  });
  const v = valuation.data;
  return (
    <KpiCard
      label="Stock value"
      value={v ? formatMoney(v.totalValue, v.currency || currency) : '—'}
      loading={valuation.isPending}
      footer={
        v
          ? `At average cost in ${v.warehouses.length} ${v.warehouses.length === 1 ? 'warehouse' : 'warehouses'}${
              v.inTransitValue ? `, plus ${formatMoney(v.inTransitValue, v.currency)} in transit` : ''
            }`
          : 'Products at weighted average cost'
      }
    />
  );
}

function SalesDashboard({ stock }: { stock: boolean }) {
  const data = useSalesOverview();
  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SalesKpis data={data} />
        {stock && <StockValueCard />}
      </div>
      <SalesTrendChart data={data} />
      <div className="grid gap-4 lg:grid-cols-3">
        <SalesBreakdowns data={data} />
        <NeedsAttention />
      </div>
    </>
  );
}

function GetStarted() {
  const { tenant, me, can, has } = useAuth();
  const members = useQuery({
    queryKey: ['members', tenant?.tenant.id],
    queryFn: () => api<{ items: Member[] }>('/members'),
    enabled: can('members.read') || can('members.manage'),
  });
  const products = useQuery({
    queryKey: ['products', tenant?.tenant.id, 'any'],
    queryFn: () => api<{ items: ProductSummary[] }>('/products', { query: { limit: 1 } }),
    enabled: has('inventory'),
  });
  if (!me) return null;
  const steps = [
    { done: me.user.emailVerified, label: 'Confirm your email address', href: '/account' },
    { done: true, label: 'Create your business', href: '/settings/business' },
    { done: me.user.mfaEnabled, label: 'Turn on two-step verification', href: '/account' },
    ...(can('members.read') || can('members.manage')
      ? [
          {
            done: (members.data?.items.length ?? 0) > 1,
            label: 'Invite your team',
            href: '/settings/members',
          },
        ]
      : []),
    ...(has('inventory') && can('catalog.manage')
      ? [{ done: (products.data?.items.length ?? 0) > 0, label: 'Add your products', href: '/products/new' }]
      : []),
  ];
  // Shown until every step is done (and not while the counts are still loading).
  if (members.isLoading || products.isLoading || steps.every((s) => s.done)) return null;
  const done = steps.filter((s) => s.done).length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Get started</CardTitle>
        <CardDescription>
          {done} of {steps.length} done. These steps secure your account and bring in your team.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${(done / steps.length) * 100}%` }}
          />
        </div>
        <ul className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {steps.map((s) => (
            <li key={s.label} className="flex items-center gap-3 text-sm">
              {s.done ? (
                <CheckCircle2 className="size-5 text-success" aria-label="Done" />
              ) : (
                <Circle className="size-5 text-ink-faint" aria-label="To do" />
              )}
              <Link
                href={s.href}
                className={s.done ? 'text-muted-foreground' : 'font-medium text-primary hover:underline'}
              >
                {s.label}
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

export default function DashboardPage() {
  const { tenant, me, can, has } = useAuth();
  const reports = useReportsAccess();
  if (!tenant || !me) return null;
  const stock = has('inventory') && can('inventory.read');
  const role =
    tenant.access === 'support'
      ? 'Support access (read-only)'
      : tenant.membership?.isOwner
        ? 'Owner'
        : 'Member';

  return (
    <div className="space-y-4">
      <Banner
        name={me.user.name.split(' ')[0] ?? me.user.name}
        subtitle={`${tenant.tenant.name} · ${role}`}
      />
      <GetStarted />
      {reports.sales ? (
        <SalesDashboard stock={stock} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          {stock && <StockValueCard />}
          <div className="lg:col-span-2">
            <NeedsAttention />
          </div>
        </div>
      )}
    </div>
  );
}
