'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';
import { Tabs } from '@/components/ui';
import { useAuth } from '@/lib/auth';

/** Fish identification from photos (Milestone 8b): identify, and the identifications made so far. */
export default function IdentificationLayout({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const tabs = [
    ...(auth.can('ai.identify') ? [{ label: 'Identify fish', href: '/ai/identify' }] : []),
    { label: 'Identifications', href: '/ai/identifications' },
  ];
  return (
    <ModuleGate
      feature="ai.identification"
      permission={['ai.identify', 'ai.usage.read']}
      name="Fish identification"
    >
      <Tabs items={tabs} label="Fish identification" />
      {children}
    </ModuleGate>
  );
}
