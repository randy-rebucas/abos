'use client';

import type { CareOverview, DeviceAlert, OrderSummary, ReorderSuggestion } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Cpu,
  Droplets,
  HeartPulse,
  type LucideIcon,
  PackageMinus,
  Store,
  Wrench,
} from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';

interface Item {
  key: string;
  icon: LucideIcon;
  label: string;
  count: number;
  /** Shown as "100+" when the list was cut at the page size. */
  more?: boolean;
  href: string;
  severity: 'critical' | 'warning';
}

/**
 * What needs someone today, from the modules this member can read. Each count is the module's own
 * list (the same rows its page shows); nothing is estimated here.
 */
export function NeedsAttention() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const any = (...p: Parameters<typeof auth.can>[0][]) => p.some((x) => auth.can(x));

  const careOn =
    auth.has('tanks') &&
    any('tanks.read', 'tanks.manage', 'tanks.maintain', 'health.read', 'health.record', 'health.treat');
  const stockOn = auth.has('inventory') && auth.can('inventory.read');
  const ordersOn = auth.has('ecommerce') && any('orders.read', 'orders.manage');
  const iotOn = auth.has('iot') && any('iot.read', 'iot.manage', 'iot.calibrate', 'iot.alerts.manage');

  const care = useQuery({
    queryKey: ['dashboard', 'care', tenantId],
    queryFn: () => api<CareOverview>('/care/overview'),
    enabled: careOn,
  });
  const reorder = useQuery({
    queryKey: ['dashboard', 'reorder', tenantId],
    queryFn: () => api<{ items: ReorderSuggestion[] }>('/inventory/reorder-suggestions'),
    enabled: stockOn,
  });
  const orders = useQuery({
    queryKey: ['dashboard', 'orders', tenantId],
    queryFn: () =>
      api<{ items: OrderSummary[]; nextCursor: string | null }>('/orders', {
        query: { status: 'open', limit: '100' },
      }),
    enabled: ordersOn,
  });
  const alerts = useQuery({
    queryKey: ['dashboard', 'device-alerts', tenantId],
    queryFn: () =>
      api<{ items: DeviceAlert[]; nextCursor: string | null }>('/device-alerts', {
        query: { status: 'active', limit: '100' },
      }),
    enabled: iotOn,
  });

  if (!careOn && !stockOn && !ordersOn && !iotOn) return null;
  const loading = [
    careOn && care.isPending,
    stockOn && reorder.isPending,
    ordersOn && orders.isPending,
    iotOn && alerts.isPending,
  ].some(Boolean);

  const items: Item[] = [];
  const c = care.data?.counts;
  if (c) {
    items.push(
      {
        key: 'water',
        icon: Droplets,
        label: 'Tanks with water out of range',
        count: c.tanksOutOfRange,
        href: '/care',
        severity: 'critical',
      },
      {
        key: 'sick',
        icon: HeartPulse,
        label: 'Sick batches',
        count: c.sickBatches,
        href: '/care',
        severity: 'critical',
      },
      {
        key: 'tasks',
        icon: Wrench,
        label: 'Maintenance overdue',
        count: c.overdueTasks,
        href: '/care',
        severity: 'warning',
      },
      {
        key: 'treat',
        icon: HeartPulse,
        label: 'Treatments in progress',
        count: c.activeTreatments,
        href: '/care/treatments',
        severity: 'warning',
      },
    );
  }
  if (alerts.data)
    items.push({
      key: 'alerts',
      icon: Cpu,
      label: 'Device alerts open',
      count: alerts.data.items.length,
      more: !!alerts.data.nextCursor,
      href: '/devices/alerts',
      severity: 'critical',
    });
  if (reorder.data)
    items.push({
      key: 'reorder',
      icon: PackageMinus,
      label: 'Products at or below reorder level',
      count: reorder.data.items.length,
      href: '/inventory/reorder',
      severity: 'warning',
    });
  if (orders.data)
    items.push({
      key: 'orders',
      icon: Store,
      label: 'Online orders to handle',
      count: orders.data.items.length,
      more: !!orders.data.nextCursor,
      href: '/orders',
      severity: 'warning',
    });

  const open = items
    .filter((i) => i.count > 0)
    .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Needs attention</CardTitle>
        <CardDescription>From care, devices, stock and online orders</CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        {loading ? (
          <div className="space-y-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : open.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <CheckCircle2 className="size-8 text-success" aria-hidden />
            <p className="text-sm font-medium">All clear</p>
            <p className="text-sm text-muted-foreground">Nothing is out of range, overdue or waiting.</p>
          </div>
        ) : (
          <ul className="-mx-2 divide-y">
            {open.map((i) => (
              <li key={i.key}>
                <Link
                  href={i.href}
                  className="flex items-center gap-3 rounded-md px-2 py-2.5 text-sm transition-colors hover:bg-muted/60"
                >
                  <span
                    className={
                      i.severity === 'critical'
                        ? 'flex size-8 items-center justify-center rounded-md bg-danger-soft text-destructive'
                        : 'flex size-8 items-center justify-center rounded-md bg-warn-soft text-warn'
                    }
                  >
                    <i.icon className="size-4" aria-hidden />
                  </span>
                  <span className="flex-1">{i.label}</span>
                  <Badge
                    variant="outline"
                    className={
                      i.severity === 'critical'
                        ? 'border-destructive/30 text-destructive'
                        : 'border-warn/30 text-warn'
                    }
                  >
                    {i.severity === 'critical' && <AlertTriangle aria-hidden />}
                    {i.count}
                    {i.more ? '+' : ''}
                  </Badge>
                  <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
