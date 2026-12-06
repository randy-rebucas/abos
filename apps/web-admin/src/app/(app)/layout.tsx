'use client';

import { Check, ChevronsUpDown, Store } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { AppSidebar } from '@/components/app-sidebar';
import { CommandMenu } from '@/components/command-menu';
import { Loading } from '@/components/ui';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Separator } from '@/components/ui/separator';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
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
  const { tenant } = auth;
  // Modules the plan does not include are hidden; the API refuses them either way (ADR-019).
  const nav = NAV.filter(
    (item) =>
      (!item.feature || tenant.features.includes(item.feature)) &&
      (!item.anyPermission || item.anyPermission.some((p) => auth.can(p))),
  );
  const support = tenant.access === 'support';
  // The current section is the longest matching link (Reports opens /finance/reports).
  const active = nav
    .filter(
      (item) =>
        pathname === item.href ||
        pathname.startsWith(`${item.href}/`) ||
        (item.href.startsWith('/settings') && pathname.startsWith('/settings')),
    )
    .sort((a, b) => b.href.length - a.href.length)[0];
  const branch = tenant.branches.find((b) => b.id === auth.branchId);

  return (
    <SidebarProvider>
      <AppSidebar nav={nav} activeHref={active?.href} />
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 rounded-t-xl border-b bg-background/95 px-4 backdrop-blur print:hidden">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-center" />
          <Breadcrumb className="min-w-0">
            <BreadcrumbList>
              <BreadcrumbItem className="hidden md:block">{tenant.tenant.name}</BreadcrumbItem>
              {active && (
                <>
                  <BreadcrumbSeparator className="hidden md:block" />
                  <BreadcrumbItem>
                    <BreadcrumbPage>{active.label}</BreadcrumbPage>
                  </BreadcrumbItem>
                </>
              )}
            </BreadcrumbList>
          </Breadcrumb>
          <div className="ml-auto flex items-center gap-2">
            <CommandMenu nav={nav} />
            {tenant.branches.length > 0 && (
              <div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" aria-label="Branch">
                      <Store aria-hidden />
                      <span className="max-w-40 truncate">{branch?.name ?? 'Choose a branch'}</span>
                      <ChevronsUpDown className="text-muted-foreground" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-48">
                    <DropdownMenuLabel className="text-xs text-muted-foreground">Branch</DropdownMenuLabel>
                    {tenant.branches.map((b) => (
                      <DropdownMenuItem key={b.id} onSelect={() => auth.selectBranch(b.id)}>
                        <span className="truncate">{b.name}</span>
                        {b.id === auth.branchId && <Check className="ml-auto" aria-hidden />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>
        </header>
        {support && (
          <div
            role="status"
            className="border-b border-warn/20 bg-warn-soft px-4 py-2 text-sm text-warn md:px-6 print:hidden"
          >
            Support access: read-only, until {formatDateTime(tenant.supportAccessExpiresAt)}. The business can
            see this visit in its audit log.
          </div>
        )}
        {!support && tenant.features.length === 0 && (
          <div
            role="status"
            className="border-b border-destructive/20 bg-danger-soft px-4 py-2 text-sm text-destructive md:px-6 print:hidden"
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
        <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 md:px-6 print:max-w-none print:p-0">
          {children}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
