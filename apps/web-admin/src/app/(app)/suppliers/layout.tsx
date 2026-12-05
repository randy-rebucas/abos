'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';

export default function SuppliersLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate feature="procurement" permission="procurement.read" name="Suppliers">
      {children}
    </ModuleGate>
  );
}
