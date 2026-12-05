'use client';

import type { PlatformMe } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/** The signed-in staff member's platform permissions (empty until loaded). */
export function usePlatformPermissions(): Set<string> {
  const me = useQuery({
    queryKey: ['platform-me'],
    queryFn: () => api<PlatformMe>('/platform/me', { tenant: false }),
  });
  return new Set(me.data?.permissions ?? []);
}

/** Badge colour for each subscription state. */
export const STATE_TONE: Record<string, 'success' | 'brand' | 'warn' | 'danger' | 'neutral'> = {
  trialing: 'brand',
  active: 'success',
  past_due: 'warn',
  expired: 'danger',
  canceled: 'danger',
  none: 'neutral',
};

/** Badge colour for each species knowledge status. */
export const SPECIES_STATUS_TONE: Record<string, 'success' | 'brand' | 'warn' | 'danger' | 'neutral'> = {
  draft: 'warn',
  published: 'success',
  archived: 'neutral',
};
