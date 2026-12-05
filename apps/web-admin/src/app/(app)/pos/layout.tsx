'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Alert, EmptyState, Tabs } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { usePosAccess } from '@/lib/pos';

export default function PosLayout({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const access = usePosAccess();
  const pathname = usePathname();
  if (!auth.has('pos')) {
    return (
      <EmptyState title="POS is not part of this business's plan">
        {auth.can('billing.read')
          ? 'See Settings → Plan and usage to change the plan.'
          : 'Ask the owner to change the plan.'}
      </EmptyState>
    );
  }
  if (!access.read && !access.sell && !access.refund && !access.manage && !access.reconcile) {
    return <Alert>Your role does not include access to the point of sale.</Alert>;
  }
  // The cashier screen uses the whole width; the other pages share the section tabs.
  if (pathname.startsWith('/pos/sell')) return <>{children}</>;
  const tabs = [
    { label: 'Terminals', href: '/pos', show: true },
    { label: 'Sales', href: '/pos/sales', show: access.history },
    { label: 'Cash sessions', href: '/pos/sessions', show: access.history },
    { label: 'Z readings', href: '/pos/z-readings', show: access.read },
    { label: 'Reconciliation', href: '/pos/exceptions', show: access.read || access.reconcile },
    { label: 'Promotions', href: '/pos/promotions', show: true },
    { label: 'Terminal setup', href: '/pos/terminals', show: true },
  ].filter((t) => t.show);
  return (
    <>
      <Tabs items={tabs} label="Point of sale" />
      {children}
    </>
  );
}
