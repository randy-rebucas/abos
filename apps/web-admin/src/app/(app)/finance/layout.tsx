'use client';

import type { ReactNode } from 'react';
import { Alert, EmptyState, Tabs } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { useFinanceAccess, useFinanceTabs } from '@/lib/finance';

export default function FinanceLayout({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const access = useFinanceAccess();
  const tabs = useFinanceTabs();
  if (!access.on) {
    return (
      <EmptyState title="Finance is not part of this business's plan">
        {auth.can('billing.read')
          ? 'See Settings → Plan and usage to change the plan.'
          : 'Ask the owner to change the plan.'}
      </EmptyState>
    );
  }
  if (!access.any) return <Alert>Your role does not include access to finance.</Alert>;
  return (
    <>
      {tabs.length > 0 && <Tabs items={tabs} label="Finance" />}
      {children}
    </>
  );
}
