'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';
import { Tabs } from '@/components/ui';
import { useLivestockAccess } from '@/lib/livestock';

export default function LivestockLayout({ children }: { children: ReactNode }) {
  const access = useLivestockAccess();
  // Someone who manages the chart of accounts but not livestock sees only the mortality policy.
  const tabs = access.read
    ? [
        { label: 'Batches', href: '/livestock' },
        { label: 'Listings', href: '/livestock/listings' },
        { label: 'Mortality', href: '/livestock/mortality' },
        { label: 'Tank moves', href: '/livestock/transfers' },
        { label: 'Write-downs', href: '/livestock/write-downs' },
        { label: 'Compatibility', href: '/livestock/compatibility' },
        { label: 'Settings', href: '/livestock/settings' },
      ]
    : [];
  return (
    <ModuleGate
      feature="livestock.basic"
      permission={['livestock.read', 'livestock.manage', 'accounts.manage']}
      name="Livestock"
    >
      {tabs.length > 0 && <Tabs items={tabs} label="Livestock" />}
      {children}
    </ModuleGate>
  );
}
