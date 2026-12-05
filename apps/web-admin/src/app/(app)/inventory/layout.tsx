'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';
import { Tabs } from '@/components/ui';

const TABS = [
  { label: 'Stock', href: '/inventory' },
  { label: 'Movements', href: '/inventory/movements' },
  { label: 'Expiry', href: '/inventory/expiry' },
  { label: 'Valuation', href: '/inventory/valuation' },
  { label: 'Adjustments', href: '/inventory/adjustments' },
  { label: 'Transfers', href: '/inventory/transfers' },
  { label: 'Counts', href: '/inventory/counts' },
  { label: 'Reorder', href: '/inventory/reorder' },
];

export default function InventoryLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate feature="inventory" permission="inventory.read" name="Inventory">
      <Tabs items={TABS} label="Inventory" />
      {children}
    </ModuleGate>
  );
}
