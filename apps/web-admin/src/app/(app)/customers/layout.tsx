'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';
import { Tabs } from '@/components/ui';
import { useCrmAccess } from '@/lib/crm';

export default function CustomersLayout({ children }: { children: ReactNode }) {
  const access = useCrmAccess();
  // Price lists and receivables belong to the wholesale feature (ADR-019).
  const tabs = [
    { label: 'Customers', href: '/customers', show: true },
    { label: 'Price lists', href: '/customers/price-lists', show: access.wholesale },
    { label: 'Receivables', href: '/customers/receivables', show: access.wholesale },
  ].filter((t) => t.show);
  return (
    <ModuleGate feature="crm" permission="customers.read" name="Customers">
      {tabs.length > 1 && <Tabs items={tabs} label="Customers" />}
      {children}
    </ModuleGate>
  );
}
