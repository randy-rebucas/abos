'use client';

import { CheckCircle2, Circle } from 'lucide-react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type { Member, ProductSummary } from '@abos/contracts';
import { Card, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { NAV } from '@/lib/nav';

export default function DashboardPage() {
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
  if (!tenant || !me) return null;

  const steps = [
    { done: me.user.emailVerified, label: 'Confirm your email address', href: '/account' },
    { done: true, label: 'Create your business', href: '/settings/business' },
    { done: me.user.mfaEnabled, label: 'Turn on two-step verification', href: '/account' },
    { done: (members.data?.items.length ?? 0) > 1, label: 'Invite your team', href: '/settings/members' },
    ...(has('inventory') && can('catalog.manage')
      ? [{ done: (products.data?.items.length ?? 0) > 0, label: 'Add your products', href: '/products/new' }]
      : []),
  ];
  const upcoming = NAV.filter((n) => n.milestone).sort((a, b) => a.milestone! - b.milestone!);

  return (
    <>
      <PageHeader
        title={`Welcome, ${me.user.name.split(' ')[0]}`}
        description={`${tenant.tenant.name} · ${
          tenant.access === 'support'
            ? 'Support access (read-only)'
            : tenant.membership?.isOwner
              ? 'Owner'
              : 'Member'
        }`}
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title="Get started"
          description="The platform foundation is ready. These steps secure your account and bring in your team."
        >
          <ul className="space-y-3">
            {steps.map((s) => (
              <li key={s.label} className="flex items-center gap-3 text-sm">
                {s.done ? (
                  <CheckCircle2 className="size-5 text-success" aria-label="Done" />
                ) : (
                  <Circle className="size-5 text-ink-faint" aria-label="To do" />
                )}
                <Link
                  href={s.href}
                  className={s.done ? 'text-ink-muted' : 'font-medium text-brand-700 hover:underline'}
                >
                  {s.label}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Coming next" description="Modules arrive milestone by milestone.">
          <ul className="divide-y divide-line text-sm">
            {upcoming.map((n) => (
              <li key={n.href} className="flex items-center justify-between py-2">
                <Link href={n.href} className="flex items-center gap-2 hover:text-brand-700">
                  <n.icon className="size-4 text-ink-faint" aria-hidden /> {n.label}
                </Link>
                <span className="text-xs text-ink-faint">Milestone {n.milestone}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
