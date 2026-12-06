'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';

export default function OrdersLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate feature="ecommerce" permission={['orders.read', 'orders.manage']} name="Online orders">
      {children}
    </ModuleGate>
  );
}
