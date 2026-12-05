'use client';

import { ChevronsUpDown, Fish, LogOut, ShieldCheck, UserRound } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { Loading } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { NAV } from '@/lib/nav';

export default function AppLayout({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (auth.status === 'signed_out') router.replace(`/sign-in?next=${encodeURIComponent(pathname)}`);
    if (auth.status === 'signed_in' && !auth.tenant) router.replace('/onboarding');
  }, [auth.status, auth.tenant, pathname, router]);

  if (auth.status !== 'signed_in' || !auth.tenant || !auth.me) {
    return (
      <main className="mx-auto max-w-sm px-6">
        <Loading />
      </main>
    );
  }
  const { tenant, me } = auth;
  // Modules the plan does not include are hidden; the API refuses them either way (ADR-019).
  const nav = NAV.filter(
    (item) =>
      (!item.feature || tenant.features.includes(item.feature)) &&
      (!item.anyPermission || item.anyPermission.some((p) => auth.can(p))),
  );
  const support = tenant.access === 'support';
  // The current section is the longest matching link (Reports opens /finance/reports).
  const activeHref = nav
    .filter(
      (item) =>
        pathname === item.href ||
        pathname.startsWith(`${item.href}/`) ||
        (item.href.startsWith('/settings') && pathname.startsWith('/settings')),
    )
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-line bg-surface md:flex print:hidden!">
        <div className="flex items-center gap-2 px-5 py-4 text-brand-700">
          <Fish className="size-6" aria-hidden />
          <span className="text-lg font-semibold tracking-tight">ABOS</span>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 pb-4" aria-label="Main">
          <ul className="space-y-0.5">
            {nav.map((item) => {
              const active = item.href === activeHref;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm ${
                      active
                        ? 'bg-brand-50 font-medium text-brand-700'
                        : 'text-ink-muted hover:bg-canvas hover:text-ink'
                    }`}
                  >
                    <item.icon className="size-4" aria-hidden />
                    <span className="flex-1">{item.label}</span>
                    {item.milestone && (
                      <span className="text-[10px] uppercase tracking-wide text-ink-faint">Soon</span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-line bg-surface/95 px-4 py-2.5 backdrop-blur md:px-8 print:hidden">
          <label className="relative flex items-center">
            <span className="sr-only">Business</span>
            <select
              value={tenant.tenant.id}
              onChange={(e) => auth.selectTenant(e.target.value)}
              className="appearance-none rounded-md border border-line bg-surface py-1.5 pl-3 pr-8 text-sm font-medium"
            >
              {support && <option value={tenant.tenant.id}>{tenant.tenant.name} (support)</option>}
              {me.memberships.map((m) => (
                <option key={m.tenantId} value={m.tenantId}>
                  {m.tenantName}
                </option>
              ))}
            </select>
            <ChevronsUpDown
              className="pointer-events-none absolute right-2 size-4 text-ink-faint"
              aria-hidden
            />
          </label>
          {tenant.branches.length > 0 && (
            <label className="relative flex items-center">
              <span className="sr-only">Branch</span>
              <select
                value={auth.branchId ?? ''}
                onChange={(e) => auth.selectBranch(e.target.value || null)}
                className="appearance-none rounded-md border border-line bg-surface py-1.5 pl-3 pr-8 text-sm"
              >
                {tenant.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <ChevronsUpDown
                className="pointer-events-none absolute right-2 size-4 text-ink-faint"
                aria-hidden
              />
            </label>
          )}
          {!support && (
            <Link href="/onboarding" className="text-sm text-brand-700 hover:underline">
              New business
            </Link>
          )}
          {me.platformRole && (
            <Link
              href="/platform"
              className="flex items-center gap-1.5 text-sm text-brand-700 hover:underline"
            >
              <ShieldCheck className="size-4" aria-hidden /> Control plane
            </Link>
          )}
          <div className="ml-auto flex items-center gap-1">
            <Link
              href="/account"
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-ink-muted hover:bg-canvas hover:text-ink"
            >
              <UserRound className="size-4" aria-hidden />
              <span className="hidden sm:inline">{me.user.name}</span>
            </Link>
            <button
              type="button"
              onClick={async () => {
                await auth.signOut();
                router.replace('/sign-in');
              }}
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-ink-muted hover:bg-canvas hover:text-ink"
            >
              <LogOut className="size-4" aria-hidden />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>
        {/* Small screens: the navigation as a horizontal list. */}
        <nav
          className="flex gap-1 overflow-x-auto border-b border-line bg-surface px-3 py-2 md:hidden print:hidden"
          aria-label="Main"
        >
          {nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="whitespace-nowrap rounded-md px-2.5 py-1 text-sm text-ink-muted hover:bg-canvas"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        {support && (
          <div
            role="status"
            className="border-b border-warn/20 bg-warn-soft px-4 py-2 text-sm text-warn md:px-8 print:hidden"
          >
            Support access: read-only, until {formatDateTime(tenant.supportAccessExpiresAt)}. The business can
            see this visit in its audit log.
          </div>
        )}
        {!support && tenant.features.length === 0 && (
          <div
            role="status"
            className="border-b border-danger/20 bg-danger-soft px-4 py-2 text-sm text-danger md:px-8 print:hidden"
          >
            This business&apos;s subscription is not active, so its modules are switched off. Settings and
            people still work.{' '}
            {tenant.permissions.includes('billing.read') && (
              <Link href="/settings/plan" className="font-medium underline">
                See the plan
              </Link>
            )}
          </div>
        )}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 md:px-8 print:max-w-none print:p-0">
          {children}
        </main>
      </div>
    </div>
  );
}
