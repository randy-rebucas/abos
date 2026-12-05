import type { ProposalView } from '@abos/contracts';

export const PROPOSAL_STATUS: Record<
  ProposalView['status'],
  { label: string; tone: 'brand' | 'success' | 'neutral' | 'warn' }
> = {
  pending: { label: 'Waiting for review', tone: 'brand' },
  confirmed: { label: 'Confirmed', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'warn' },
};

/** Where confirming a proposal led, for a link. */
export function resultHref(p: Pick<ProposalView, 'resultType' | 'resultId'>): string | null {
  if (!p.resultId) return null;
  if (p.resultType === 'purchase_order') return `/procurement/orders/${p.resultId}`;
  return null;
}
