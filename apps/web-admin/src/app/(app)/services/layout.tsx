'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';
import { Tabs } from '@/components/ui';
import { useServicesAccess } from '@/lib/services';

export default function ServicesLayout({ children }: { children: ReactNode }) {
  const access = useServicesAccess();
  const tabs = access.read
    ? [
        { label: 'Jobs', href: '/services' },
        { label: 'Requests', href: '/services/requests' },
        { label: 'Quotations', href: '/services/quotations' },
        { label: 'Contracts', href: '/services/contracts' },
        { label: 'Aquariums', href: '/services/aquariums' },
        { label: 'Bills', href: '/services/bills' },
        { label: 'Sync issues', href: '/services/sync-issues' },
      ]
    : [{ label: 'Bills', href: '/services/bills' }];
  return (
    <ModuleGate
      feature="services"
      permission={['services.read', 'services.manage', 'services.perform', 'pos.sell']}
      name="Aquarium services"
    >
      <Tabs items={tabs} label="Aquarium services" />
      {children}
    </ModuleGate>
  );
}
