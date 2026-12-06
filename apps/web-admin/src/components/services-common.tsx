'use client';

import {
  BILL_STATUSES,
  CONTRACT_STATUSES,
  JOB_STATUSES,
  QUOTATION_STATUSES,
  REQUEST_STATUSES,
} from '@abos/contracts';
import type { ReactNode } from 'react';
import { useServicesAccess } from '@/lib/services';
import { StatusBadge } from './status-badge';
import { Alert, Button } from './ui';

/** Pages other than bills need one of the services permissions (cashiers only see bills). */
export function RequireServicesRead({ children }: { children: ReactNode }) {
  const access = useServicesAccess();
  if (!access.read) return <Alert>Your role does not include access to aquarium services.</Alert>;
  return <>{children}</>;
}

const LABELS: Record<string, Record<string, string>> = {
  job: JOB_STATUSES,
  request: REQUEST_STATUSES,
  quotation: QUOTATION_STATUSES,
  bill: BILL_STATUSES,
  contract: CONTRACT_STATUSES,
};

/** A services status with its wording from the contracts. */
export function ServiceStatus({
  of,
  status,
}: {
  of: 'job' | 'request' | 'quotation' | 'bill' | 'contract';
  status: string;
}) {
  return <StatusBadge status={status} label={LABELS[of]?.[status]} />;
}

/** "Load more" for cursor pages. */
export function MoreButton({
  hasMore,
  busy,
  onClick,
}: {
  hasMore: boolean;
  busy: boolean;
  onClick: () => void;
}) {
  if (!hasMore) return null;
  return (
    <div className="mt-3 flex justify-center">
      <Button variant="secondary" busy={busy} onClick={onClick}>
        Load more
      </Button>
    </div>
  );
}
