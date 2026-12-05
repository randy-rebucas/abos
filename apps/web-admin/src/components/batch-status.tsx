'use client';

import { BATCH_STATUSES, type BatchStatus } from '@abos/contracts';
import { formatDate } from '@/lib/format';
import { BATCH_TONES } from '@/lib/livestock';
import { Badge } from './ui';

/** A batch's status; quarantine shows the date it ends. */
export function BatchStatusBadge({
  status,
  quarantineUntil,
}: {
  status: BatchStatus;
  quarantineUntil?: string | null;
}) {
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Badge tone={BATCH_TONES[status]}>{BATCH_STATUSES[status]}</Badge>
      {status === 'quarantine' && quarantineUntil && (
        <span className="text-xs text-ink-muted">until {formatDate(quarantineUntil)}</span>
      )}
    </span>
  );
}
