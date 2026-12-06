'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';
import { Tabs } from '@/components/ui';

export default function DevicesLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate
      feature="iot"
      permission={['iot.read', 'iot.manage', 'iot.calibrate', 'iot.alerts.manage']}
      name="Devices"
    >
      <Tabs
        label="Devices"
        items={[
          { label: 'Devices', href: '/devices' },
          { label: 'Alerts', href: '/devices/alerts' },
          { label: 'Settings', href: '/devices/settings' },
        ]}
      />
      {children}
    </ModuleGate>
  );
}
