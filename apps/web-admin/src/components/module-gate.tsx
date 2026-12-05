'use client';

import type { Feature, Permission } from '@abos/contracts';
import type { ReactNode } from 'react';
import { useAuth } from '@/lib/auth';
import { Alert, EmptyState } from './ui';

/**
 * Shows a module only when the plan includes it and the member may read it. The API enforces
 * both either way; this only avoids showing pages that would fail.
 */
export function ModuleGate({
  feature,
  permission,
  name,
  children,
}: {
  feature: Feature;
  /** The member needs at least one of these. */
  permission: Permission | Permission[];
  name: string;
  children: ReactNode;
}) {
  const auth = useAuth();
  if (!auth.has(feature)) {
    return (
      <EmptyState title={`${name} is not part of this business's plan`}>
        {auth.can('billing.read')
          ? 'See Settings → Plan and usage to change the plan.'
          : 'Ask the owner to change the plan.'}
      </EmptyState>
    );
  }
  const perms = Array.isArray(permission) ? permission : [permission];
  if (!perms.some((p) => auth.can(p)))
    return <Alert>Your role does not include access to {name.toLowerCase()}.</Alert>;
  return <>{children}</>;
}
