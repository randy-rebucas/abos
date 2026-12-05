'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';
import { Tabs } from '@/components/ui';

export default function BreedingLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate
      feature="breeding"
      permission={['breeding.read', 'breeding.manage', 'breeding.costs', 'breeding.release']}
      name="Breeding"
    >
      <Tabs
        items={[
          { label: 'Fry batches', href: '/breeding' },
          { label: 'Pairs', href: '/breeding/pairs' },
          { label: 'Report', href: '/breeding/report' },
        ]}
        label="Breeding"
      />
      {children}
    </ModuleGate>
  );
}
