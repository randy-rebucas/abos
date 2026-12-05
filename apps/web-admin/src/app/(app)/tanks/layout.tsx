'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';

export default function TanksLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate feature="tanks" permission={['tanks.read', 'tanks.manage']} name="Tanks">
      {children}
    </ModuleGate>
  );
}
