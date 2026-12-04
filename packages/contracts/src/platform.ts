import { z } from 'zod';
import {
  billingCycle,
  minorAmount,
  planStatus,
  subscriptionState,
  subscriptionStatus,
  usageLine,
} from './billing.js';
import { currencyCode, isoDateTime, uuid } from './common.js';
import { SUPPORT_ACCESS_MAX_MINUTES } from './entitlements.js';

const note = z.string().trim().min(3).max(500);

// Tenants ----------------------------------------------------------------------------------------

export const platformTenantQuery = z.object({
  q: z.string().trim().max(120).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const platformTenant = z.object({
  id: uuid,
  name: z.string(),
  slug: z.string(),
  status: z.enum(['active', 'suspended']),
  country: z.string(),
  createdAt: isoDateTime,
  owner: z.object({ name: z.string(), email: z.string() }).nullable(),
  plan: z.object({ code: z.string(), name: z.string() }).nullable(),
  subscriptionState,
  memberCount: z.number().int(),
});
export const platformTenantPage = z.object({
  items: z.array(platformTenant),
  nextCursor: z.string().nullable(),
});

export const entitlementOverride = z.object({
  id: uuid,
  key: z.string(),
  enabled: z.boolean().nullable(),
  limitValue: z.number().int().nullable(),
  expiresAt: isoDateTime.nullable(),
  note: z.string(),
  createdAt: isoDateTime,
});

export const platformTenantDetail = z.object({
  tenant: platformTenant,
  subscription: z
    .object({
      planId: uuid,
      status: subscriptionStatus,
      billingCycle,
      trialEndsAt: isoDateTime.nullable(),
      currentPeriodEnd: isoDateTime.nullable(),
      canceledAt: isoDateTime.nullable(),
    })
    .nullable(),
  features: z.array(z.object({ key: z.string(), enabled: z.boolean() })),
  usage: z.array(usageLine),
  overrides: z.array(entitlementOverride),
});

export const suspendTenantRequest = z.object({ reason: note });

export const updateSubscriptionRequest = z
  .object({
    planId: uuid,
    status: subscriptionStatus,
    billingCycle,
    trialEndsAt: isoDateTime.nullable(),
    currentPeriodEnd: isoDateTime.nullable(),
    note,
  })
  .partial()
  .required({ note: true })
  .refine((v) => Object.keys(v).length > 1, 'Nothing to change');

export const createOverrideRequest = z.object({
  key: z.string().min(1).max(80),
  /** For a feature: true or false. Leave null for a limit. */
  enabled: z.boolean().nullable().default(null),
  /** For a limit: the new total, or null for unlimited. */
  limitValue: z.number().int().min(0).max(1_000_000).nullable().default(null),
  expiresAt: isoDateTime.nullable().default(null),
  note,
});

// Plans ------------------------------------------------------------------------------------------

const planCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9_]{1,39}$/, 'Use 2–40 lowercase letters, digits or underscores');

export const planEntitlementInput = z.object({
  key: z.string().min(1).max(80),
  enabled: z.boolean().default(true),
  limitValue: z.number().int().min(0).max(1_000_000).nullable().default(null),
});

const planFields = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullable(),
  monthlyPrice: minorAmount.nullable(),
  annualPrice: minorAmount.nullable(),
  currency: currencyCode,
  trialDays: z.number().int().min(0).max(90),
  isPublic: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000),
  /** The full list. Features missing from it are not included. Every limit must be listed (null: unlimited). */
  entitlements: z.array(planEntitlementInput).max(200),
});

export const createPlanRequest = planFields.extend({
  code: planCode,
  description: planFields.shape.description.default(null),
  monthlyPrice: planFields.shape.monthlyPrice.default(null),
  annualPrice: planFields.shape.annualPrice.default(null),
  currency: currencyCode.default('PHP'),
  trialDays: planFields.shape.trialDays.default(14),
  isPublic: z.boolean().default(true),
  sortOrder: planFields.shape.sortOrder.default(100),
});

/**
 * Built from the fields without defaults: a default inside .partial() would still be applied and
 * silently reset every field the request leaves out.
 */
export const updatePlanRequest = planFields
  .extend({ status: planStatus, trialDefault: z.literal(true) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

// Support access ---------------------------------------------------------------------------------

export const createSupportAccessRequest = z.object({
  reason: note,
  minutes: z.number().int().min(5).max(SUPPORT_ACCESS_MAX_MINUTES).default(60),
});

export const supportAccess = z.object({
  id: uuid,
  tenantId: uuid,
  tenantName: z.string(),
  staff: z.object({ id: uuid, name: z.string(), email: z.string() }),
  reason: z.string(),
  expiresAt: isoDateTime,
  revokedAt: isoDateTime.nullable(),
  createdAt: isoDateTime,
});
export const supportAccessList = z.object({ items: z.array(supportAccess) });

export const platformMe = z.object({ role: z.string(), permissions: z.array(z.string()) });

export type PlatformTenant = z.infer<typeof platformTenant>;
export type PlatformTenantDetail = z.infer<typeof platformTenantDetail>;
export type EntitlementOverride = z.infer<typeof entitlementOverride>;
export type SupportAccess = z.infer<typeof supportAccess>;
export type PlatformMe = z.infer<typeof platformMe>;
