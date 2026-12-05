'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';

/** The care and health assistants (Milestone 9a). */
export default function AssistantLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate feature="ai.assistants" permission="ai.assist" name="AI assistant">
      {children}
    </ModuleGate>
  );
}
