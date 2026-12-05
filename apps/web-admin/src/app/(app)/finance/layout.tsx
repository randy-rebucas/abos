'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Alert, EmptyState, Tabs } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { useFinanceAccess, useFinanceTabs } from '@/lib/finance';
import { useReportsAccess } from '@/lib/reports';

export default function FinanceLayout({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const pathname = usePathname();
  const access = useFinanceAccess();
  const reports = useReportsAccess();
  const tabs = useFinanceTabs();
  const planHint = auth.can('billing.read')
    ? 'See Settings → Plan and usage to change the plan.'
    : 'Ask the owner to change the plan.';
  const tabBar = tabs.length > 0 && (
    <div className="print:hidden">
      <Tabs items={tabs} label="Finance" />
    </div>
  );

  // The reports have their own gate: the reports plan features, and finance.read or (for the sales
  // summary) pos.read, so a manager without finance access can still open the sales summary.
  if (pathname === '/finance/reports' || pathname.startsWith('/finance/reports/')) {
    if (!reports.on) {
      return <EmptyState title="Reports are not part of this business's plan">{planHint}</EmptyState>;
    }
    if (!reports.any) return <Alert>Your role does not include the finance reports.</Alert>;
    return (
      <>
        {tabBar}
        {children}
      </>
    );
  }

  if (!access.on) {
    return <EmptyState title="Finance is not part of this business's plan">{planHint}</EmptyState>;
  }
  if (!access.any) return <Alert>Your role does not include access to finance.</Alert>;
  return (
    <>
      {tabBar}
      {children}
    </>
  );
}
