'use client';

import type { DeviceSummary } from '@abos/contracts';
import { Badge } from './ui';

/** Whether readings are arriving: retired and disabled devices first, then stale, then the reported state. */
export function DeviceState({
  device: d,
}: {
  device: Pick<DeviceSummary, 'status' | 'stale' | 'online' | 'lastSeenAt'>;
}) {
  if (d.status !== 'active') return <span className="text-ink-muted">—</span>;
  if (!d.lastSeenAt) return <Badge>Never connected</Badge>;
  if (d.stale) return <Badge tone="danger">No data</Badge>;
  if (d.online === false) return <Badge tone="warn">Reports offline</Badge>;
  return <Badge tone="success">Sending</Badge>;
}
