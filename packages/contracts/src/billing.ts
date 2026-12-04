import { z } from 'zod';
import { isoDateTime, uuid } from './common.js';

// Plans ---------------------------------------------------------------------------------------------

export const planStatus = z.enum(['active', 'archived']);
export const billingCycle = z.enum(['monthly', 'annual']);

/** Money is integer minor units (centavos for PHP), ADR-007. */
export const minorAmount = z.number().int().min(0).max(1_000_000_000_00);

export const planEntitlement = z.object({
  key: z.string(),
  /** Features: whether included. Limits: always true. */
  enabled: z.boolean(),
  /** Limits only: the cap, or null for unlimited. */
  limitValue: z.number().int().nullable(),
});

export const plan = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  /** Null until a price is set. */
  monthlyPrice: z.number().int().nullable(),
  annualPrice: z.number().int().nullable(),
  currency: z.string(),
  trialDays: z.number().int(),
  trialDefault: z.boolean(),
  isPublic: z.boolean(),
  status: planStatus,
  sortOrder: z.number().int(),
  entitlements: z.array(planEntitlement),
});
export const planList = z.object({ items: z.array(plan) });

// A tenant's subscription ----------------------------------------------------------------------

export const subscriptionStatus = z.enum(['trialing', 'active', 'past_due', 'canceled']);
/**
 * What the subscription means right now. `expired`: the trial ended, or a paid period ended more
 * than the grace period ago. Live states are trialing, active and past_due.
 */
export const subscriptionState = z.enum(['trialing', 'active', 'past_due', 'expired', 'canceled', 'none']);

export const usageLine = z.object({
  key: z.string(),
  name: z.string(),
  used: z.number().int(),
  /** Null: unlimited. */
  limit: z.number().int().nullable(),
});

export const subscriptionView = z.object({
  plan: z.object({ id: uuid, code: z.string(), name: z.string() }).nullable(),
  status: subscriptionStatus.nullable(),
  state: subscriptionState,
  billingCycle: billingCycle.nullable(),
  trialEndsAt: isoDateTime.nullable(),
  currentPeriodEnd: isoDateTime.nullable(),
  features: z.array(z.object({ key: z.string(), name: z.string(), enabled: z.boolean() })),
  usage: z.array(usageLine),
});

export type Plan = z.infer<typeof plan>;
export type PlanEntitlement = z.infer<typeof planEntitlement>;
export type SubscriptionView = z.infer<typeof subscriptionView>;
export type SubscriptionState = z.infer<typeof subscriptionState>;
export type UsageLine = z.infer<typeof usageLine>;
