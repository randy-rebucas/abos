'use client';

import type { PlatformMe } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  BookOpen,
  Bot,
  Building2,
  CreditCard,
  Fish,
  LifeBuoy,
  ScrollText,
  ShieldCheck,
  Waves,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { Alert, Loading } from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const ITEMS = [
  { label: 'Tenants', href: '/platform', icon: Building2, permission: 'platform.tenants.read' },
  { label: 'Plans', href: '/platform/plans', icon: CreditCard, permission: 'platform.tenants.read' },
  {
    label: 'Support access',
    href: '/platform/support',
    icon: LifeBuoy,
    permission: 'platform.support.access',
  },
  { label: 'Audit log', href: '/platform/audit', icon: ScrollText, permission: 'platform.audit.read' },
  {
    label: 'Species knowledge',
    href: '/platform/species',
    icon: Fish,
    permission: 'platform.knowledge.manage',
  },
  {
    label: 'Water profiles',
    href: '/platform/water-profiles',
    icon: Waves,
    permission: 'platform.knowledge.manage',
  },
  { label: 'Sources', href: '/platform/sources', icon: BookOpen, permission: 'platform.knowledge.manage' },
  { label: 'AI', href: '/platform/ai', icon: Bot, permission: 'platform.ai.manage' },
];

/**
 * The control plane (ADR-006): a separate area for platform staff, signed in with two-step
 * verification. The API enforces both; this layout only explains what is missing.
 */
export default function PlatformLayout({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const me = useQuery({
    queryKey: ['platform-me'],
    queryFn: () => api<PlatformMe>('/platform/me', { tenant: false }),
    enabled: auth.status === 'signed_in' && !!auth.me?.platformRole,
  });

  useEffect(() => {
    if (auth.status === 'signed_out') router.replace(`/sign-in?next=${encodeURIComponent(pathname)}`);
  }, [auth.status, pathname, router]);

  const perms = new Set<string>(me.data?.permissions ?? []);
  const allowed = ITEMS.filter((i) => perms.has(i.permission));
  // The landing page lists tenants; staff who cannot read tenants (knowledge curators) start at their first area.
  const landing =
    me.data && pathname === '/platform' && !perms.has('platform.tenants.read')
      ? (allowed[0]?.href ?? null)
      : null;

  useEffect(() => {
    if (landing && landing !== '/platform') router.replace(landing);
  }, [landing, router]);

  if (auth.status !== 'signed_in' || !auth.me) return <Loading />;

  let blocked: ReactNode = null;
  if (!auth.me.platformRole) blocked = <Alert>The control plane is for ABOS platform staff only.</Alert>;
  else if (me.error instanceof ApiError && me.error.code === 'mfa_required')
    blocked = (
      <Alert>
        The control plane needs two-step verification.{' '}
        {auth.me.user.mfaEnabled ? (
          'Sign out and sign in again with your authenticator code.'
        ) : (
          <Link href="/account" className="underline">
            Turn it on in your account
          </Link>
        )}
      </Alert>
    );
  else if (me.isError) blocked = <Alert>{errorMessage(me.error)}</Alert>;

  return (
    <div className="min-h-screen">
      <header className="flex flex-wrap items-center gap-4 border-b border-line bg-brand-900 px-4 py-3 text-white md:px-8">
        <span className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="size-5" aria-hidden /> ABOS control plane
        </span>
        {me.data && <span className="text-sm text-white/70">{me.data.role.replace('_', ' ')}</span>}
        <Link
          href="/dashboard"
          className="ml-auto flex items-center gap-1 text-sm text-white/80 hover:text-white"
        >
          <ArrowLeft className="size-4" aria-hidden /> Back to the business app
        </Link>
      </header>
      {blocked ? (
        <main className="mx-auto max-w-xl px-4 py-10">{blocked}</main>
      ) : !me.data || (landing && landing !== '/platform') ? (
        <Loading />
      ) : (
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-8 md:grid-cols-[180px_1fr] md:px-8">
          <nav aria-label="Control plane">
            <ul className="flex gap-1 overflow-x-auto md:flex-col">
              {allowed.map((i) => {
                const active =
                  i.href === '/platform'
                    ? pathname === '/platform' || pathname.startsWith('/platform/tenants')
                    : pathname.startsWith(i.href);
                return (
                  <li key={i.href}>
                    <Link
                      href={i.href}
                      aria-current={active ? 'page' : undefined}
                      className={`flex items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm ${
                        active
                          ? 'bg-brand-50 font-medium text-brand-700'
                          : 'text-ink-muted hover:bg-surface hover:text-ink'
                      }`}
                    >
                      <i.icon className="size-4" aria-hidden /> {i.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <main className="min-w-0">{children}</main>
        </div>
      )}
    </div>
  );
}
