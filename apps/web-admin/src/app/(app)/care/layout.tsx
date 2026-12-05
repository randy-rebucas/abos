'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';
import { Tabs } from '@/components/ui';
import { useCareAccess } from '@/lib/care';

export default function CareLayout({ children }: { children: ReactNode }) {
  const access = useCareAccess();
  const tabs = [
    { label: 'Overview', href: '/care' },
    ...(access.health
      ? [
          { label: 'Observations', href: '/care/observations' },
          { label: 'Treatments', href: '/care/treatments' },
        ]
      : []),
    ...(access.mortality ? [{ label: 'Mortality analysis', href: '/care/mortality' }] : []),
  ];
  return (
    <ModuleGate
      feature="health"
      permission={[
        'health.read',
        'health.record',
        'health.treat',
        'tanks.read',
        'tanks.manage',
        'tanks.maintain',
      ]}
      name="Care"
    >
      <Tabs items={tabs} label="Care" />
      {children}
    </ModuleGate>
  );
}
