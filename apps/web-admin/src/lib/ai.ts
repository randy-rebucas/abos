import type { ProposalView } from '@abos/contracts';
import { ApiError } from './api';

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

/** Plain words for the errors AI features can return (identification, worded explanations). */
export function aiErrorMessage(e: unknown): string {
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : 'Something went wrong.';
  switch (e.code) {
    case 'provider_not_configured':
      return /storage/i.test(e.message)
        ? 'Photo storage is not set up on this server yet, so photos cannot be uploaded.'
        : 'AI is not set up on this server yet: no AI provider is configured. Nothing was sent.';
    case 'ai_disabled':
      return 'AI is switched off for this business or for this feature. An owner can change this in Settings → AI.';
    case 'ai_credits_exhausted':
      return 'This month’s AI credits are used up. They renew on the first of next month.';
    case 'ai_output_invalid':
      return 'The AI answer could not be used; nothing was shown. Try again.';
    case 'feature_not_in_plan':
      return "This is not part of this business's plan.";
    case 'photo_unavailable':
      return 'A photo has been used already or has expired. Remove it and upload it again.';
    default:
      return e.message;
  }
}

export const CONFIDENCE_BANDS = { high: 'High', medium: 'Medium', low: 'Low' } as const;

export const IDENTIFICATION_TONES = {
  likely: 'success',
  uncertain: 'warn',
  not_identified: 'neutral',
} as const;
