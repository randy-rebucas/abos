'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';

export default function SpeciesLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate feature="livestock.basic" permission={['livestock.read', 'livestock.manage']} name="Species">
      {children}
    </ModuleGate>
  );
}
