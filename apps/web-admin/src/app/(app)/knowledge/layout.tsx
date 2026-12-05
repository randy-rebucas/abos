'use client';

import type { ReactNode } from 'react';
import { ModuleGate } from '@/components/module-gate';

export default function KnowledgeLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleGate
      feature="ai.documents"
      permission={['knowledge.documents.read', 'knowledge.documents.manage']}
      name="Knowledge"
    >
      {children}
    </ModuleGate>
  );
}
