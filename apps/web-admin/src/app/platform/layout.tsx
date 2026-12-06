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
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Separator } from '@/components/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from '@/components/ui/sidebar';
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

  const isActive = (href: string) =>
    href === '/platform'
      ? pathname === '/platform' || pathname.startsWith('/platform/tenants')
      : pathname.startsWith(href);
  const current = allowed.find((i) => isActive(i.href));

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon" variant="inset">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="lg" asChild>
                <Link href="/platform">
                  <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-foreground text-background">
                    <ShieldCheck className="size-4" aria-hidden />
                  </div>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-medium">ABOS control plane</span>
                    <span className="truncate text-xs text-muted-foreground capitalize">
                      {me.data ? me.data.role.replace('_', ' ') : 'Platform staff'}
                    </span>
                  </div>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Platform</SidebarGroupLabel>
            <SidebarMenu>
              {allowed.map((i) => (
                <SidebarMenuItem key={i.href}>
                  <SidebarMenuButton asChild isActive={isActive(i.href)} tooltip={i.label}>
                    <Link href={i.href} aria-current={isActive(i.href) ? 'page' : undefined}>
                      <i.icon aria-hidden />
                      <span>{i.label}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="Back to the business app">
                <Link href="/dashboard">
                  <ArrowLeft aria-hidden />
                  <span>Back to the business app</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 rounded-t-xl border-b bg-background/95 px-4 backdrop-blur print:hidden">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-center" />
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem className="hidden md:block">Control plane</BreadcrumbItem>
              {current && (
                <>
                  <BreadcrumbSeparator className="hidden md:block" />
                  <BreadcrumbItem>
                    <BreadcrumbPage>{current.label}</BreadcrumbPage>
                  </BreadcrumbItem>
                </>
              )}
            </BreadcrumbList>
          </Breadcrumb>
        </header>
        <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 md:px-6">
          {blocked ? (
            <div className="mx-auto max-w-xl py-4">{blocked}</div>
          ) : !me.data || (landing && landing !== '/platform') ? (
            <Loading />
          ) : (
            children
          )}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
