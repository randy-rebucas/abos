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
  // Aquarium services (Milestone 11a)
  quoted: 'brand',
  sent: 'brand',
  scheduled: 'brand',
  in_progress: 'warn',
  declined: 'danger',
  withdrawn: 'neutral',
  expired: 'warn',
  charged: 'success',
  // Wholesale buyers (Milestone 11c)
  invited: 'brand',
  revoked: 'neutral',
  paused: 'warn',
  ended: 'neutral',
  shortfall: 'warn',
  written_off: 'neutral',
  resolved: 'success',
  // Online orders (Milestone 11b)
  submitted: 'warn',
  awaiting_payment: 'warn',
  placed: 'brand',
  preparing: 'warn',
  ready: 'brand',
  dispatched: 'brand',
  delivered: 'success',
  refunded: 'neutral',
  pending: 'warn',
};

/** A document or record status with a consistent colour everywhere; `label` replaces the plain wording. */
export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <Badge tone={TONES[status] ?? 'neutral'}>{label ?? humanize(status)}</Badge>;
}
