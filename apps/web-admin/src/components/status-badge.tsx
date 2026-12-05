'use client';

import { humanize } from '@/lib/format';
import { Badge } from './ui';

type Tone = 'neutral' | 'brand' | 'warn' | 'success' | 'danger';

const TONES: Record<string, Tone> = {
  draft: 'neutral',
  open: 'brand',
  approved: 'brand',
  ordered: 'brand',
  expected: 'brand',
  in_transit: 'warn',
  partially_received: 'warn',
  received: 'success',
  posted: 'success',
  arrived: 'success',
  recorded: 'success',
  active: 'success',
  closed: 'neutral',
  archived: 'neutral',
  cancelled: 'danger',
  void: 'danger',
  completed: 'success',
  voided: 'danger',
  retired: 'neutral',
  unpaid: 'warn',
  paid: 'success',
};

/** A document or record status with a consistent colour everywhere. */
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={TONES[status] ?? 'neutral'}>{humanize(status)}</Badge>;
}
