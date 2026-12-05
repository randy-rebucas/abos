'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';
import { Tabs } from '@/components/ui';

const TABS = [
  { label: 'Purchase orders', href: '/procurement' },
  { label: 'Goods receipts', href: '/procurement/receipts' },
  { label: 'Shipments', href: '/procurement/shipments' },
  { label: 'Supplier invoices', href: '/procurement/invoices' },
  { label: 'Returns', href: '/procurement/returns' },
];

export default function ProcurementLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate feature="procurement" permission="procurement.read" name="Procurement">
      <Tabs items={TABS} label="Procurement" />
      {children}
    </ModuleGate>
  );
}
