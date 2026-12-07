import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  customType,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

/**
 * Conventions (docs/database/er-diagram.md):
 * - ids are UUID v7 from `app_uuid_v7()` (migration 0000), so they sort by creation time;
 * - every table with `tenant_id` has RLS (migration 0002) and composite `(tenant_id, x_id)` foreign keys;
 * - status columns are text with CHECK constraints.
 */
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`app_uuid_v7()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

// Identity (global, no tenant_id; only the identity module touches these) -----------------------

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    mfaSecretEnc: text('mfa_secret_enc'),
    mfaPendingSecretEnc: text('mfa_pending_secret_enc'),
    mfaLastStep: bigint('mfa_last_step', { mode: 'number' }),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('users_email_key').on(t.email),
    check('users_email_lower', sql`${t.email} = lower(${t.email})`),
    check('users_status_check', sql`${t.status} in ('active', 'disabled')`),
    check('users_mfa_consistent', sql`not ${t.mfaEnabled} or ${t.mfaSecretEnc} is not null`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mfaVerified: boolean('mfa_verified').notNull().default(false),
    createdAt: createdAt(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokeReason: text('revoke_reason'),
    userAgent: text('user_agent'),
    ip: text('ip'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: id(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    createdAt: createdAt(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('refresh_tokens_hash_key').on(t.tokenHash),
    index('refresh_tokens_session_idx').on(t.sessionId),
  ],
);

export const userTokens = pgTable(
  'user_tokens',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('user_tokens_hash_key').on(t.tokenHash),
    check('user_tokens_purpose_check', sql`${t.purpose} in ('email_verification', 'password_reset')`),
  ],
);

export const mfaRecoveryCodes = pgTable(
  'mfa_recovery_codes',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [unique('mfa_recovery_codes_user_code_key').on(t.userId, t.codeHash)],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    requestHash: text('request_hash').notNull(),
    status: text('status').notNull().default('in_progress'),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.key] }),
    check('idempotency_keys_status_check', sql`${t.status} in ('in_progress', 'completed')`),
  ],
);

// Tenancy -----------------------------------------------------------------------------------------

export const tenants = pgTable(
  'tenants',
  {
    id: id(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    status: text('status').notNull().default('active'),
    country: char('country', { length: 2 }).notNull(),
    baseCurrency: char('base_currency', { length: 3 }).notNull(),
    timezone: text('timezone').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('tenants_slug_key').on(t.slug),
    check('tenants_status_check', sql`${t.status} in ('active', 'suspended')`),
  ],
);

export const branches = pgTable(
  'branches',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    timezone: text('timezone').notNull(),
    address: text('address'),
    tinBranchCode: text('tin_branch_code'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('branches_tenant_id_key').on(t.tenantId, t.id),
    unique('branches_tenant_code_key').on(t.tenantId, t.code),
    check('branches_status_check', sql`${t.status} in ('active', 'archived')`),
  ],
);

export const warehouses = pgTable(
  'warehouses',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    branchId: uuid('branch_id'),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('store'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('warehouses_tenant_id_key').on(t.tenantId, t.id),
    unique('warehouses_tenant_code_key').on(t.tenantId, t.code),
    foreignKey({
      name: 'warehouses_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    check('warehouses_kind_check', sql`${t.kind} in ('store', 'warehouse', 'van', 'breeding')`),
    check('warehouses_status_check', sql`${t.status} in ('active', 'archived')`),
  ],
);

export const memberships = pgTable(
  'memberships',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('active'),
    isOwner: boolean('is_owner').notNull().default(false),
    allBranches: boolean('all_branches').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('memberships_tenant_id_key').on(t.tenantId, t.id),
    unique('memberships_tenant_user_key').on(t.tenantId, t.userId),
    index('memberships_user_idx').on(t.userId),
    uniqueIndex('memberships_one_owner')
      .on(t.tenantId)
      .where(sql`${t.isOwner}`),
    check('memberships_status_check', sql`${t.status} in ('active', 'suspended')`),
  ],
);

export const membershipBranches = pgTable(
  'membership_branches',
  {
    tenantId: uuid('tenant_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    branchId: uuid('branch_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.membershipId, t.branchId] }),
    foreignKey({
      name: 'membership_branches_membership_fk',
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'membership_branches_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }).onDelete('cascade'),
  ],
);

// Access ------------------------------------------------------------------------------------------

/** Synced from `@abos/contracts` PERMISSIONS by the migrate command. */
export const permissions = pgTable('permissions', {
  key: text('key').primaryKey(),
  module: text('module').notNull(),
  description: text('description').notNull(),
});

/** Templates for the roles every tenant gets; synced from `@abos/contracts` SYSTEM_ROLES. */
export const systemRoles = pgTable('system_roles', {
  key: text('key').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull(),
});

export const systemRolePermissions = pgTable(
  'system_role_permissions',
  {
    roleKey: text('role_key')
      .notNull()
      .references(() => systemRoles.key, { onDelete: 'cascade' }),
    permissionKey: text('permission_key')
      .notNull()
      .references(() => permissions.key, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.roleKey, t.permissionKey] })],
);

export const roles = pgTable(
  'roles',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    key: text('key'),
    name: text('name').notNull(),
    description: text('description'),
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('roles_tenant_id_key').on(t.tenantId, t.id),
    unique('roles_tenant_name_key').on(t.tenantId, t.name),
    unique('roles_tenant_key_key').on(t.tenantId, t.key),
    check('roles_system_has_key', sql`${t.isSystem} = (${t.key} is not null)`),
  ],
);

export const rolePermissions = pgTable(
  'role_permissions',
  {
    tenantId: uuid('tenant_id').notNull(),
    roleId: uuid('role_id').notNull(),
    permissionKey: text('permission_key')
      .notNull()
      .references(() => permissions.key, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.roleId, t.permissionKey] }),
    foreignKey({
      name: 'role_permissions_role_fk',
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
    }).onDelete('cascade'),
  ],
);

export const membershipRoles = pgTable(
  'membership_roles',
  {
    tenantId: uuid('tenant_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    roleId: uuid('role_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.membershipId, t.roleId] }),
    index('membership_roles_role_idx').on(t.roleId),
    foreignKey({
      name: 'membership_roles_membership_fk',
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'membership_roles_role_fk',
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
    }).onDelete('restrict'),
  ],
);

export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    roleIds: uuid('role_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    allBranches: boolean('all_branches').notNull().default(false),
    branchIds: uuid('branch_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    status: text('status').notNull().default('pending'),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    acceptedBy: uuid('accepted_by').references(() => users.id, { onDelete: 'set null' }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('invitations_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('invitations_token_hash_key').on(t.tokenHash),
    uniqueIndex('invitations_one_pending')
      .on(t.tenantId, t.email)
      .where(sql`${t.status} = 'pending'`),
    check('invitations_status_check', sql`${t.status} in ('pending', 'accepted', 'revoked')`),
    check('invitations_email_lower', sql`${t.email} = lower(${t.email})`),
  ],
);

// Audit and events (insert-only) ------------------------------------------------------------------

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: id(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id'),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [index('audit_logs_tenant_idx').on(t.tenantId, t.id.desc())],
);

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: id(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    payload: jsonb('payload')
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
  },
  (t) => [
    index('outbox_events_pending_idx')
      .on(t.availableAt)
      .where(sql`${t.publishedAt} is null`),
  ],
);

// Subscriptions and entitlements (ADR-019) ---------------------------------------------------------

/** Synced from `@abos/contracts` FEATURES and LIMITS by the migrate command. */
export const entitlementKeys = pgTable(
  'entitlement_keys',
  {
    key: text('key').primaryKey(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
  },
  (t) => [check('entitlement_keys_kind_check', sql`${t.kind} in ('feature', 'limit')`)],
);

/** Platform data, edited in the control plane. Prices are integer minor units (ADR-007). */
export const subscriptionPlans = pgTable(
  'subscription_plans',
  {
    id: id(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    monthlyPrice: bigint('monthly_price', { mode: 'number' }),
    annualPrice: bigint('annual_price', { mode: 'number' }),
    currency: char('currency', { length: 3 }).notNull().default('PHP'),
    trialDays: integer('trial_days').notNull().default(14),
    trialDefault: boolean('trial_default').notNull().default(false),
    isPublic: boolean('is_public').notNull().default(true),
    status: text('status').notNull().default('active'),
    sortOrder: integer('sort_order').notNull().default(100),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('subscription_plans_code_key').on(t.code),
    uniqueIndex('subscription_plans_one_trial_default')
      .on(t.trialDefault)
      .where(sql`${t.trialDefault}`),
    check('subscription_plans_status_check', sql`${t.status} in ('active', 'archived')`),
    check(
      'subscription_plans_prices_check',
      sql`coalesce(${t.monthlyPrice}, 0) >= 0 and coalesce(${t.annualPrice}, 0) >= 0`,
    ),
    check('subscription_plans_trial_check', sql`${t.trialDays} between 0 and 90`),
  ],
);

export const planEntitlements = pgTable(
  'plan_entitlements',
  {
    planId: uuid('plan_id')
      .notNull()
      .references(() => subscriptionPlans.id, { onDelete: 'cascade' }),
    key: text('key')
      .notNull()
      .references(() => entitlementKeys.key, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(true),
    /** Limits only; null is unlimited. */
    limitValue: bigint('limit_value', { mode: 'number' }),
  },
  (t) => [
    primaryKey({ columns: [t.planId, t.key] }),
    check('plan_entitlements_limit_check', sql`coalesce(${t.limitValue}, 0) >= 0`),
  ],
);

/** One current subscription per tenant; its history is in the audit log and outbox events. */
export const tenantSubscriptions = pgTable(
  'tenant_subscriptions',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => subscriptionPlans.id, { onDelete: 'restrict' }),
    status: text('status').notNull(),
    billingCycle: text('billing_cycle').notNull().default('monthly'),
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('tenant_subscriptions_tenant_key').on(t.tenantId),
    check(
      'tenant_subscriptions_status_check',
      sql`${t.status} in ('trialing', 'active', 'past_due', 'canceled')`,
    ),
    check('tenant_subscriptions_cycle_check', sql`${t.billingCycle} in ('monthly', 'annual')`),
    check('tenant_subscriptions_trial_check', sql`${t.status} <> 'trialing' or ${t.trialEndsAt} is not null`),
  ],
);

/** Per-tenant exceptions and add-ons set in the control plane. A limit override is the new total. */
export const tenantEntitlementOverrides = pgTable(
  'tenant_entitlement_overrides',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    key: text('key')
      .notNull()
      .references(() => entitlementKeys.key, { onDelete: 'cascade' }),
    enabled: boolean('enabled'),
    limitValue: bigint('limit_value', { mode: 'number' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    note: text('note').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('tenant_entitlement_overrides_tenant_key_key').on(t.tenantId, t.key),
    check('tenant_entitlement_overrides_limit_check', sql`coalesce(${t.limitValue}, 0) >= 0`),
  ],
);

// Platform staff and support access (ADR-006) ------------------------------------------------------

export const platformStaff = pgTable(
  'platform_staff',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'platform_staff_role_check',
      sql`${t.role} in ('platform_admin', 'support', 'billing', 'knowledge')`,
    ),
  ],
);

/** Synced from `@abos/contracts` PLATFORM_ROLES by the migrate command. */
export const platformRolePermissions = pgTable(
  'platform_role_permissions',
  {
    roleKey: text('role_key').notNull(),
    permissionKey: text('permission_key').notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleKey, t.permissionKey] })],
);

export const supportAccessGrants = pgTable(
  'support_access_grants',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    staffUserId: uuid('staff_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('support_access_grants_tenant_id_key').on(t.tenantId, t.id),
    index('support_access_grants_staff_idx').on(t.staffUserId, t.tenantId),
    check('support_access_grants_window_check', sql`${t.expiresAt} <= ${t.createdAt} + interval '4 hours'`),
  ],
);

// Catalog ------------------------------------------------------------------------------------------

export const productCategories = pgTable(
  'product_categories',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id'),
    name: text('name').notNull(),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('product_categories_tenant_id_key').on(t.tenantId, t.id),
    unique('product_categories_tenant_name_key').on(t.tenantId, t.name),
    foreignKey({
      name: 'product_categories_parent_fk',
      columns: [t.tenantId, t.parentId],
      foreignColumns: [t.tenantId, t.id],
    }),
    check('product_categories_status_check', sql`${t.status} in ('active', 'archived')`),
    check('product_categories_not_own_parent', sql`${t.parentId} is distinct from ${t.id}`),
  ],
);

export const products = pgTable(
  'products',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id'),
    name: text('name').notNull(),
    description: text('description'),
    brand: text('brand'),
    kind: text('kind').notNull().default('product'),
    stockUnit: text('stock_unit').notNull().default('piece'),
    trackExpiry: boolean('track_expiry').notNull().default(false),
    taxClass: text('tax_class').notNull().default('vat'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('products_tenant_id_key').on(t.tenantId, t.id),
    index('products_tenant_name_idx').on(t.tenantId, t.name),
    foreignKey({
      name: 'products_category_fk',
      columns: [t.tenantId, t.categoryId],
      foreignColumns: [productCategories.tenantId, productCategories.id],
    }),
    check('products_kind_check', sql`${t.kind} in ('product', 'service')`),
    check(
      'products_stock_unit_check',
      sql`${t.stockUnit} in ('piece','pack','box','bottle','bag','can','jar','set','roll','kg','g','l','ml','m','cm')`,
    ),
    check('products_tax_class_check', sql`${t.taxClass} in ('vat', 'vat_exempt', 'zero_rated')`),
    check('products_status_check', sql`${t.status} in ('active', 'archived')`),
  ],
);

export const productVariants = pgTable(
  'product_variants',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').notNull(),
    sku: text('sku').notNull(),
    name: text('name'),
    price: bigint('price', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('product_variants_tenant_id_key').on(t.tenantId, t.id),
    unique('product_variants_tenant_sku_key').on(t.tenantId, t.sku),
    index('product_variants_product_idx').on(t.productId),
    foreignKey({
      name: 'product_variants_product_fk',
      columns: [t.tenantId, t.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    check('product_variants_price_check', sql`${t.price} >= 0`),
    check('product_variants_status_check', sql`${t.status} in ('active', 'archived')`),
  ],
);

export const productBarcodes = pgTable(
  'product_barcodes',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id').notNull(),
    code: text('code').notNull(),
    kind: text('kind').notNull(),
    generated: boolean('generated').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique('product_barcodes_tenant_code_key').on(t.tenantId, t.code),
    index('product_barcodes_variant_idx').on(t.variantId),
    foreignKey({
      name: 'product_barcodes_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }).onDelete('cascade'),
    check('product_barcodes_kind_check', sql`${t.kind} in ('ean13', 'upc_a', 'code128')`),
  ],
);

/** A branch's own price for a variant; without one the variant's price applies. */
export const variantBranchPrices = pgTable(
  'variant_branch_prices',
  {
    tenantId: uuid('tenant_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    price: bigint('price', { mode: 'number' }).notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.variantId, t.branchId] }),
    foreignKey({
      name: 'variant_branch_prices_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'variant_branch_prices_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }).onDelete('cascade'),
    check('variant_branch_prices_price_check', sql`${t.price} >= 0`),
  ],
);

/** Image files live in object storage under `tenants/{tenant_id}/`; this row is the index. */
export const productImages = pgTable(
  'product_images',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').notNull(),
    storageKey: text('storage_key').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('product_images_product_idx').on(t.productId),
    uniqueIndex('product_images_storage_key').on(t.storageKey),
    foreignKey({
      name: 'product_images_product_fk',
      columns: [t.tenantId, t.productId],
      foreignColumns: [products.tenantId, products.id],
    }).onDelete('cascade'),
    check('product_images_type_check', sql`${t.contentType} in ('image/jpeg', 'image/png', 'image/webp')`),
    check('product_images_storage_key_tenant', sql`${t.storageKey} like 'tenants/' || ${t.tenantId} || '/%'`),
  ],
);

// Inventory (ADR-004, ADR-021) -------------------------------------------------------------------
// Quantities are numeric(18,3); stock value is integer minor units of the tenant's base currency.
// Movements and balances are written only by app_post_movement() (migration 0006).

const tenantRef = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' });
const qty = (name: string) => numeric(name, { precision: 18, scale: 3 });
const money = (name: string) => bigint(name, { mode: 'number' });
const userRef = (name: string) => uuid(name).references(() => users.id, { onDelete: 'set null' });

/** A supplier lot or batch of a variant that tracks expiry. The code is unique per variant. */
export const stockLots = pgTable(
  'stock_lots',
  {
    id: id(),
    tenantId: tenantRef(),
    variantId: uuid('variant_id').notNull(),
    code: text('code').notNull(),
    expiryDate: date('expiry_date').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('stock_lots_tenant_id_key').on(t.tenantId, t.id),
    unique('stock_lots_variant_code_key').on(t.tenantId, t.variantId, t.code),
    foreignKey({
      name: 'stock_lots_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
  ],
);

/** On hand and stock value per variant and warehouse: a cache of the ledger, kept in the same transaction. */
export const inventoryBalances = pgTable(
  'inventory_balances',
  {
    tenantId: tenantRef(),
    variantId: uuid('variant_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    onHand: qty('on_hand').notNull().default('0'),
    value: money('value').notNull().default(0),
    /** Cost per unit of the last stock added; used for stock added without a cost. */
    lastUnitCost: money('last_unit_cost'),
    reorderLevel: qty('reorder_level'),
    reorderQuantity: qty('reorder_quantity'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.variantId, t.warehouseId] }),
    index('inventory_balances_tenant_warehouse_idx').on(t.tenantId, t.warehouseId),
    foreignKey({
      name: 'inventory_balances_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    foreignKey({
      name: 'inventory_balances_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check('inventory_balances_on_hand_check', sql`${t.onHand} >= 0`),
    check('inventory_balances_value_check', sql`${t.value} >= 0 and (${t.onHand} > 0 or ${t.value} = 0)`),
    check(
      'inventory_balances_reorder_check',
      sql`coalesce(${t.reorderLevel}, 0) >= 0 and coalesce(${t.reorderQuantity}, 1) > 0`,
    ),
  ],
);

/** On hand per lot and warehouse. Lots carry no separate value: cost is averaged per variant and warehouse. */
export const inventoryLotBalances = pgTable(
  'inventory_lot_balances',
  {
    tenantId: tenantRef(),
    lotId: uuid('lot_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    onHand: qty('on_hand').notNull().default('0'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.lotId, t.warehouseId] }),
    index('inventory_lot_balances_variant_idx').on(t.tenantId, t.variantId, t.warehouseId),
    foreignKey({
      name: 'inventory_lot_balances_lot_fk',
      columns: [t.tenantId, t.lotId],
      foreignColumns: [stockLots.tenantId, stockLots.id],
    }),
    foreignKey({
      name: 'inventory_lot_balances_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check('inventory_lot_balances_on_hand_check', sql`${t.onHand} >= 0`),
  ],
);

/** The product stock ledger. Insert-only; a mistake is corrected by a later movement. */
export const inventoryMovements = pgTable(
  'inventory_movements',
  {
    id: id(),
    tenantId: tenantRef(),
    variantId: uuid('variant_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    lotId: uuid('lot_id'),
    type: text('type').notNull(),
    quantity: qty('quantity').notNull(),
    value: money('value').notNull(),
    unitCost: money('unit_cost').notNull(),
    onHandAfter: qty('on_hand_after').notNull(),
    valueAfter: money('value_after').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceLineId: uuid('source_line_id'),
    actorUserId: userRef('actor_user_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('inventory_movements_variant_idx').on(t.tenantId, t.variantId, t.warehouseId, t.id),
    index('inventory_movements_warehouse_idx').on(t.tenantId, t.warehouseId, t.id),
    index('inventory_movements_source_idx').on(t.tenantId, t.sourceId),
    foreignKey({
      name: 'inventory_movements_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    foreignKey({
      name: 'inventory_movements_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    foreignKey({
      name: 'inventory_movements_lot_fk',
      columns: [t.tenantId, t.lotId],
      foreignColumns: [stockLots.tenantId, stockLots.id],
    }),
    check(
      'inventory_movements_type_check',
      sql`${t.type} in ('opening','adjustment','count','transfer_out','transfer_in','transfer_shortage','receipt','purchase_return','sale','sale_void','sale_return','treatment_use','breeding_use','service_use')`,
    ),
    check(
      'inventory_movements_source_check',
      sql`${t.sourceType} in ('stock_adjustment','stock_count','stock_transfer','goods_receipt','purchase_return','sale','sale_return','livestock_treatment','fry_feeding','service_job')`,
    ),
    check(
      'inventory_movements_sign_check',
      sql`${t.quantity} <> 0 and (${t.value} = 0 or sign(${t.value}) = sign(${t.quantity}))
        and (${t.type} not in ('opening','transfer_in','receipt','sale_void','sale_return') or ${t.quantity} > 0)
        and (${t.type} not in ('transfer_out','transfer_shortage','purchase_return','sale','treatment_use','breeding_use','service_use') or ${t.quantity} < 0)`,
    ),
    check('inventory_movements_unit_cost_check', sql`${t.unitCost} >= 0`),
  ],
);

/** Running document numbers per tenant, e.g. PO-000042. */
export const documentSequences = pgTable(
  'document_sequences',
  {
    tenantId: tenantRef(),
    kind: text('kind').notNull(),
    lastValue: bigint('last_value', { mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.kind] })],
);

/** A posted adjustment; its lines are its movements (and its value their sum). Insert-only. */
export const stockAdjustments = pgTable(
  'stock_adjustments',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    reason: text('reason').notNull(),
    note: text('note'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('stock_adjustments_tenant_id_key').on(t.tenantId, t.id),
    unique('stock_adjustments_number_key').on(t.tenantId, t.number),
    index('stock_adjustments_warehouse_idx').on(t.tenantId, t.warehouseId, t.id),
    foreignKey({
      name: 'stock_adjustments_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check(
      'stock_adjustments_reason_check',
      sql`${t.reason} in ('opening','found','correction','damaged','expired','lost','theft','internal_use','sample','other')`,
    ),
  ],
);

export const stockTransfers = pgTable(
  'stock_transfers',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    fromWarehouseId: uuid('from_warehouse_id').notNull(),
    toWarehouseId: uuid('to_warehouse_id').notNull(),
    status: text('status').notNull().default('draft'),
    note: text('note'),
    value: money('value'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    dispatchedBy: userRef('dispatched_by'),
    receivedAt: timestamp('received_at', { withTimezone: true }),
    receivedBy: userRef('received_by'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (t) => [
    unique('stock_transfers_tenant_id_key').on(t.tenantId, t.id),
    unique('stock_transfers_number_key').on(t.tenantId, t.number),
    index('stock_transfers_status_idx').on(t.tenantId, t.status, t.id),
    foreignKey({
      name: 'stock_transfers_from_fk',
      columns: [t.tenantId, t.fromWarehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    foreignKey({
      name: 'stock_transfers_to_fk',
      columns: [t.tenantId, t.toWarehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check('stock_transfers_status_check', sql`${t.status} in ('draft','in_transit','received','cancelled')`),
    check('stock_transfers_two_warehouses', sql`${t.fromWarehouseId} <> ${t.toWarehouseId}`),
  ],
);

export const stockTransferLines = pgTable(
  'stock_transfer_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    transferId: uuid('transfer_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    lotId: uuid('lot_id'),
    quantity: qty('quantity').notNull(),
    receivedQuantity: qty('received_quantity'),
    value: money('value'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    index('stock_transfer_lines_transfer_idx').on(t.transferId),
    foreignKey({
      name: 'stock_transfer_lines_transfer_fk',
      columns: [t.tenantId, t.transferId],
      foreignColumns: [stockTransfers.tenantId, stockTransfers.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'stock_transfer_lines_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    foreignKey({
      name: 'stock_transfer_lines_lot_fk',
      columns: [t.tenantId, t.lotId],
      foreignColumns: [stockLots.tenantId, stockLots.id],
    }),
    check(
      'stock_transfer_lines_quantity_check',
      sql`${t.quantity} > 0 and coalesce(${t.receivedQuantity}, 0) between 0 and ${t.quantity}`,
    ),
  ],
);

export const stockCounts = pgTable(
  'stock_counts',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    scope: text('scope').notNull(),
    status: text('status').notNull().default('open'),
    note: text('note'),
    differenceValue: money('difference_value'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    postedBy: userRef('posted_by'),
  },
  (t) => [
    unique('stock_counts_tenant_id_key').on(t.tenantId, t.id),
    unique('stock_counts_number_key').on(t.tenantId, t.number),
    foreignKey({
      name: 'stock_counts_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check('stock_counts_scope_check', sql`${t.scope} in ('full','partial')`),
    check('stock_counts_status_check', sql`${t.status} in ('open','posted','cancelled')`),
  ],
);

export const stockCountLines = pgTable(
  'stock_count_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    countId: uuid('count_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    lotId: uuid('lot_id'),
    /** Set when the count is posted: on hand at that moment. */
    expectedQuantity: qty('expected_quantity'),
    countedQuantity: qty('counted_quantity'),
    difference: qty('difference'),
    value: money('value'),
  },
  (t) => [
    unique('stock_count_lines_item_key').on(t.countId, t.variantId, t.lotId).nullsNotDistinct(),
    foreignKey({
      name: 'stock_count_lines_count_fk',
      columns: [t.tenantId, t.countId],
      foreignColumns: [stockCounts.tenantId, stockCounts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'stock_count_lines_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    foreignKey({
      name: 'stock_count_lines_lot_fk',
      columns: [t.tenantId, t.lotId],
      foreignColumns: [stockLots.tenantId, stockLots.id],
    }),
    check('stock_count_lines_counted_check', sql`coalesce(${t.countedQuantity}, 0) >= 0`),
  ],
);

// Procurement (spec §3.7) --------------------------------------------------------------------------

export const suppliers = pgTable(
  'suppliers',
  {
    id: id(),
    tenantId: tenantRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    contactName: text('contact_name'),
    email: text('email'),
    phone: text('phone'),
    address: text('address'),
    taxId: text('tax_id'),
    paymentTermsDays: integer('payment_terms_days').notNull().default(0),
    leadTimeDays: integer('lead_time_days'),
    notes: text('notes'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('suppliers_tenant_id_key').on(t.tenantId, t.id),
    unique('suppliers_tenant_code_key').on(t.tenantId, t.code),
    check('suppliers_status_check', sql`${t.status} in ('active','archived')`),
    check(
      'suppliers_days_check',
      sql`${t.paymentTermsDays} between 0 and 365 and coalesce(${t.leadTimeDays}, 0) between 0 and 365`,
    ),
  ],
);

export const supplierProducts = pgTable(
  'supplier_products',
  {
    id: id(),
    tenantId: tenantRef(),
    supplierId: uuid('supplier_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    supplierSku: text('supplier_sku'),
    unitCost: money('unit_cost').notNull(),
    minOrderQuantity: qty('min_order_quantity'),
    leadTimeDays: integer('lead_time_days'),
    preferred: boolean('preferred').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('supplier_products_supplier_variant_key').on(t.tenantId, t.supplierId, t.variantId),
    uniqueIndex('supplier_products_one_preferred')
      .on(t.tenantId, t.variantId)
      .where(sql`${t.preferred}`),
    index('supplier_products_variant_idx').on(t.tenantId, t.variantId),
    foreignKey({
      name: 'supplier_products_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    foreignKey({
      name: 'supplier_products_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    check('supplier_products_cost_check', sql`${t.unitCost} >= 0 and coalesce(${t.minOrderQuantity}, 1) > 0`),
  ],
);

export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    status: text('status').notNull().default('draft'),
    expectedDate: date('expected_date'),
    note: text('note'),
    currency: char('currency', { length: 3 }).notNull(),
    total: money('total').notNull().default(0),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedBy: userRef('approved_by'),
    orderedAt: timestamp('ordered_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    statusReason: text('status_reason'),
  },
  (t) => [
    unique('purchase_orders_tenant_id_key').on(t.tenantId, t.id),
    unique('purchase_orders_number_key').on(t.tenantId, t.number),
    index('purchase_orders_status_idx').on(t.tenantId, t.status, t.id),
    index('purchase_orders_supplier_idx').on(t.tenantId, t.supplierId),
    foreignKey({
      name: 'purchase_orders_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    foreignKey({
      name: 'purchase_orders_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check(
      'purchase_orders_status_check',
      sql`${t.status} in ('draft','approved','ordered','partially_received','received','closed','cancelled')`,
    ),
    check('purchase_orders_total_check', sql`${t.total} >= 0`),
  ],
);

export const purchaseOrderLines = pgTable(
  'purchase_order_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    purchaseOrderId: uuid('purchase_order_id').notNull(),
    /** Exactly one of a product variant or a livestock listing (Milestone 6b). */
    variantId: uuid('variant_id'),
    listingId: uuid('listing_id'),
    quantity: qty('quantity').notNull(),
    unitCost: money('unit_cost').notNull(),
    lineTotal: money('line_total').notNull(),
    receivedQuantity: qty('received_quantity').notNull().default('0'),
    rejectedQuantity: qty('rejected_quantity').notNull().default('0'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    unique('purchase_order_lines_tenant_id_key').on(t.tenantId, t.id),
    index('purchase_order_lines_po_idx').on(t.purchaseOrderId),
    foreignKey({
      name: 'purchase_order_lines_po_fk',
      columns: [t.tenantId, t.purchaseOrderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'purchase_order_lines_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    foreignKey({
      name: 'purchase_order_lines_listing_fk',
      columns: [t.tenantId, t.listingId],
      foreignColumns: [speciesListings.tenantId, speciesListings.id],
    }),
    check(
      'purchase_order_lines_source_check',
      sql`num_nonnulls(${t.variantId}, ${t.listingId}) = 1
        and (${t.listingId} is null or ${t.quantity} = trunc(${t.quantity}))`,
    ),
    check(
      'purchase_order_lines_check',
      sql`${t.quantity} > 0 and ${t.unitCost} >= 0 and ${t.receivedQuantity} >= 0 and ${t.rejectedQuantity} >= 0`,
    ),
  ],
);

export const shipments = pgTable(
  'shipments',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    purchaseOrderId: uuid('purchase_order_id'),
    reference: text('reference'),
    carrier: text('carrier'),
    expectedArrival: date('expected_arrival'),
    arrivedAt: timestamp('arrived_at', { withTimezone: true }),
    status: text('status').notNull().default('expected'),
    note: text('note'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('shipments_tenant_id_key').on(t.tenantId, t.id),
    unique('shipments_number_key').on(t.tenantId, t.number),
    foreignKey({
      name: 'shipments_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    foreignKey({
      name: 'shipments_po_fk',
      columns: [t.tenantId, t.purchaseOrderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id],
    }),
    check('shipments_status_check', sql`${t.status} in ('expected','arrived','cancelled')`),
  ],
);

/** Files live in object storage under `tenants/{tenant_id}/`; this row is the index. */
export const shipmentDocuments = pgTable(
  'shipment_documents',
  {
    id: id(),
    tenantId: tenantRef(),
    shipmentId: uuid('shipment_id').notNull(),
    kind: text('kind').notNull(),
    fileName: text('file_name').notNull(),
    storageKey: text('storage_key').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    index('shipment_documents_shipment_idx').on(t.shipmentId),
    uniqueIndex('shipment_documents_storage_key').on(t.storageKey),
    foreignKey({
      name: 'shipment_documents_shipment_fk',
      columns: [t.tenantId, t.shipmentId],
      foreignColumns: [shipments.tenantId, shipments.id],
    }).onDelete('cascade'),
    check(
      'shipment_documents_kind_check',
      sql`${t.kind} in ('supplier_invoice','packing_list','bill_of_lading','import_permit','health_certificate','customs','other')`,
    ),
    check(
      'shipment_documents_type_check',
      sql`${t.contentType} in ('application/pdf','image/jpeg','image/png')`,
    ),
    check(
      'shipment_documents_storage_key_tenant',
      sql`${t.storageKey} like 'tenants/' || ${t.tenantId} || '/%'`,
    ),
  ],
);

export const supplierInvoices = pgTable(
  'supplier_invoices',
  {
    id: id(),
    tenantId: tenantRef(),
    supplierId: uuid('supplier_id').notNull(),
    number: text('number').notNull(),
    invoiceDate: date('invoice_date').notNull(),
    dueDate: date('due_date').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    subtotal: money('subtotal').notNull(),
    taxAmount: money('tax_amount').notNull().default(0),
    total: money('total').notNull(),
    status: text('status').notNull().default('recorded'),
    note: text('note'),
    voidReason: text('void_reason'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('supplier_invoices_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('supplier_invoices_number_key')
      .on(t.tenantId, t.supplierId, t.number)
      .where(sql`${t.status} = 'recorded'`),
    foreignKey({
      name: 'supplier_invoices_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    check('supplier_invoices_status_check', sql`${t.status} in ('recorded','void')`),
    check(
      'supplier_invoices_amounts_check',
      sql`${t.subtotal} >= 0 and ${t.taxAmount} >= 0 and ${t.total} = ${t.subtotal} + ${t.taxAmount}
        and ${t.dueDate} >= ${t.invoiceDate}`,
    ),
  ],
);

export const goodsReceipts = pgTable(
  'goods_receipts',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    purchaseOrderId: uuid('purchase_order_id'),
    shipmentId: uuid('shipment_id'),
    warehouseId: uuid('warehouse_id').notNull(),
    status: text('status').notNull().default('draft'),
    supplierReference: text('supplier_reference'),
    note: text('note'),
    currency: char('currency', { length: 3 }).notNull(),
    goodsTotal: money('goods_total').notNull().default(0),
    chargesTotal: money('charges_total').notNull().default(0),
    invoiceId: uuid('invoice_id'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    postedBy: userRef('posted_by'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (t) => [
    unique('goods_receipts_tenant_id_key').on(t.tenantId, t.id),
    unique('goods_receipts_number_key').on(t.tenantId, t.number),
    index('goods_receipts_status_idx').on(t.tenantId, t.status, t.id),
    index('goods_receipts_po_idx').on(t.tenantId, t.purchaseOrderId),
    foreignKey({
      name: 'goods_receipts_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    foreignKey({
      name: 'goods_receipts_po_fk',
      columns: [t.tenantId, t.purchaseOrderId],
      foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id],
    }),
    foreignKey({
      name: 'goods_receipts_shipment_fk',
      columns: [t.tenantId, t.shipmentId],
      foreignColumns: [shipments.tenantId, shipments.id],
    }),
    foreignKey({
      name: 'goods_receipts_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    foreignKey({
      name: 'goods_receipts_invoice_fk',
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [supplierInvoices.tenantId, supplierInvoices.id],
    }),
    check('goods_receipts_status_check', sql`${t.status} in ('draft','posted','cancelled')`),
    check('goods_receipts_invoice_posted', sql`${t.invoiceId} is null or ${t.status} = 'posted'`),
  ],
);

export const goodsReceiptLines = pgTable(
  'goods_receipt_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    receiptId: uuid('receipt_id').notNull(),
    purchaseOrderLineId: uuid('purchase_order_line_id'),
    /** Exactly one of a product variant or a livestock listing (Milestone 6b). */
    variantId: uuid('variant_id'),
    listingId: uuid('listing_id'),
    /** Livestock: heads that arrived dead (a supplier claim, never stocked). */
    deadOnArrival: integer('dead_on_arrival').notNull().default(0),
    tankId: uuid('tank_id'),
    /** Livestock: the batch created when the receipt is posted. */
    batchId: uuid('batch_id'),
    receivedQuantity: qty('received_quantity').notNull(),
    rejectedQuantity: qty('rejected_quantity').notNull().default('0'),
    condition: text('condition').notNull().default('good'),
    inspectionNotes: text('inspection_notes'),
    unitCost: money('unit_cost').notNull(),
    lotCode: text('lot_code'),
    expiryDate: date('expiry_date'),
    lotId: uuid('lot_id'),
    landedCost: money('landed_cost'),
    returnedQuantity: qty('returned_quantity').notNull().default('0'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    unique('goods_receipt_lines_tenant_id_key').on(t.tenantId, t.id),
    index('goods_receipt_lines_receipt_idx').on(t.receiptId),
    index('goods_receipt_lines_po_line_idx').on(t.purchaseOrderLineId),
    foreignKey({
      name: 'goods_receipt_lines_receipt_fk',
      columns: [t.tenantId, t.receiptId],
      foreignColumns: [goodsReceipts.tenantId, goodsReceipts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'goods_receipt_lines_po_line_fk',
      columns: [t.tenantId, t.purchaseOrderLineId],
      foreignColumns: [purchaseOrderLines.tenantId, purchaseOrderLines.id],
    }),
    foreignKey({
      name: 'goods_receipt_lines_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    foreignKey({
      name: 'goods_receipt_lines_lot_fk',
      columns: [t.tenantId, t.lotId],
      foreignColumns: [stockLots.tenantId, stockLots.id],
    }),
    foreignKey({
      name: 'goods_receipt_lines_listing_fk',
      columns: [t.tenantId, t.listingId],
      foreignColumns: [speciesListings.tenantId, speciesListings.id],
    }),
    foreignKey({
      name: 'goods_receipt_lines_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'goods_receipt_lines_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    check(
      'goods_receipt_lines_source_check',
      sql`num_nonnulls(${t.variantId}, ${t.listingId}) = 1 and ${t.deadOnArrival} >= 0
        and (${t.listingId} is not null or (${t.deadOnArrival} = 0 and ${t.tankId} is null and ${t.batchId} is null))
        and (${t.listingId} is null or (${t.receivedQuantity} = trunc(${t.receivedQuantity})
          and ${t.rejectedQuantity} = trunc(${t.rejectedQuantity}) and ${t.lotCode} is null and ${t.returnedQuantity} = 0))`,
    ),
    check('goods_receipt_lines_condition_check', sql`${t.condition} in ('good','damaged','mixed')`),
    check(
      'goods_receipt_lines_quantity_check',
      sql`${t.receivedQuantity} >= 0 and ${t.rejectedQuantity} >= 0 and ${t.unitCost} >= 0
        and ${t.returnedQuantity} between 0 and ${t.receivedQuantity}`,
    ),
    check('goods_receipt_lines_lot_check', sql`(${t.lotCode} is null) = (${t.expiryDate} is null)`),
  ],
);

export const goodsReceiptCharges = pgTable(
  'goods_receipt_charges',
  {
    id: id(),
    tenantId: tenantRef(),
    receiptId: uuid('receipt_id').notNull(),
    kind: text('kind').notNull(),
    description: text('description'),
    amount: money('amount').notNull(),
    allocation: text('allocation').notNull().default('value'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    index('goods_receipt_charges_receipt_idx').on(t.receiptId),
    foreignKey({
      name: 'goods_receipt_charges_receipt_fk',
      columns: [t.tenantId, t.receiptId],
      foreignColumns: [goodsReceipts.tenantId, goodsReceipts.id],
    }).onDelete('cascade'),
    check(
      'goods_receipt_charges_kind_check',
      sql`${t.kind} in ('freight','duties','brokerage','insurance','handling','other')`,
    ),
    check('goods_receipt_charges_allocation_check', sql`${t.allocation} in ('value','quantity')`),
    check('goods_receipt_charges_amount_check', sql`${t.amount} > 0`),
  ],
);

/** Goods sent back to a supplier from a posted receipt. Insert-only. */
export const purchaseReturns = pgTable(
  'purchase_returns',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    goodsReceiptId: uuid('goods_receipt_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    reason: text('reason').notNull(),
    note: text('note'),
    currency: char('currency', { length: 3 }).notNull(),
    creditTotal: money('credit_total').notNull(),
    /** The invoice the returned goods were on when returned; null: taken off the receipt before invoicing (ADR-025). */
    supplierInvoiceId: uuid('supplier_invoice_id'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('purchase_returns_tenant_id_key').on(t.tenantId, t.id),
    foreignKey({
      name: 'purchase_returns_invoice_fk',
      columns: [t.tenantId, t.supplierInvoiceId],
      foreignColumns: [supplierInvoices.tenantId, supplierInvoices.id],
    }),
    unique('purchase_returns_number_key').on(t.tenantId, t.number),
    foreignKey({
      name: 'purchase_returns_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    foreignKey({
      name: 'purchase_returns_receipt_fk',
      columns: [t.tenantId, t.goodsReceiptId],
      foreignColumns: [goodsReceipts.tenantId, goodsReceipts.id],
    }),
    foreignKey({
      name: 'purchase_returns_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
  ],
);

export const purchaseReturnLines = pgTable(
  'purchase_return_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    returnId: uuid('return_id').notNull(),
    goodsReceiptLineId: uuid('goods_receipt_line_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    lotId: uuid('lot_id'),
    quantity: qty('quantity').notNull(),
    creditValue: money('credit_value').notNull(),
    stockValue: money('stock_value').notNull(),
  },
  (t) => [
    index('purchase_return_lines_return_idx').on(t.returnId),
    foreignKey({
      name: 'purchase_return_lines_return_fk',
      columns: [t.tenantId, t.returnId],
      foreignColumns: [purchaseReturns.tenantId, purchaseReturns.id],
    }),
    foreignKey({
      name: 'purchase_return_lines_receipt_line_fk',
      columns: [t.tenantId, t.goodsReceiptLineId],
      foreignColumns: [goodsReceiptLines.tenantId, goodsReceiptLines.id],
    }),
    foreignKey({
      name: 'purchase_return_lines_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    foreignKey({
      name: 'purchase_return_lines_lot_fk',
      columns: [t.tenantId, t.lotId],
      foreignColumns: [stockLots.tenantId, stockLots.id],
    }),
    check('purchase_return_lines_quantity_check', sql`${t.quantity} > 0`),
  ],
);

// POS (Milestone 4a, ADR-012, ADR-022) -----------------------------------------------------------
// Money is integer minor units of the tenant's base currency; prices include VAT. Sales, their
// lines and payments, returns, cash movements and Z readings are insert-only. Invoice, return and
// Z numbers are per terminal, issued by app_pos_next() and never reset (migration 0008).

/** Tax and receipt settings, one row per tenant; absent means the defaults. */
export const posSettings = pgTable(
  'pos_settings',
  {
    tenantId: tenantRef().primaryKey(),
    registeredName: text('registered_name'),
    tin: text('tin'),
    businessAddress: text('business_address'),
    vatRegistered: boolean('vat_registered').notNull().default(false),
    vatRateBp: integer('vat_rate_bp').notNull().default(1200),
    scPwdEnabled: boolean('sc_pwd_enabled').notNull().default(false),
    scPwdRateBp: integer('sc_pwd_rate_bp').notNull().default(2000),
    paymentMethods: text('payment_methods')
      .array()
      .notNull()
      .default(sql`array['cash','card','gcash','maya','qrph','bank_transfer']`),
    receiptFooter: text('receipt_footer'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'pos_settings_rates_check',
      sql`${t.vatRateBp} between 0 and 10000 and ${t.scPwdRateBp} between 0 and 10000`,
    ),
    check(
      'pos_settings_methods_check',
      sql`${t.paymentMethods} <@ array['cash','card','gcash','maya','qrph','bank_transfer','other'] and 'cash' = any(${t.paymentMethods})`,
    ),
  ],
);

export const posTerminals = pgTable(
  'pos_terminals',
  {
    id: id(),
    tenantId: tenantRef(),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    machineId: text('machine_id'),
    serialNumber: text('serial_number'),
    ptuNumber: text('ptu_number'),
    ptuDate: date('ptu_date'),
    offlineEnabled: boolean('offline_enabled').notNull().default(false),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('pos_terminals_tenant_id_key').on(t.tenantId, t.id),
    unique('pos_terminals_tenant_code_key').on(t.tenantId, t.code),
    foreignKey({
      name: 'pos_terminals_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    foreignKey({
      name: 'pos_terminals_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check('pos_terminals_status_check', sql`${t.status} in ('active','retired')`),
  ],
);

/** Per-terminal counters for invoice, return and Z numbers. Written only by app_pos_next(). */
export const posTerminalSequences = pgTable(
  'pos_terminal_sequences',
  {
    tenantId: tenantRef(),
    terminalId: uuid('terminal_id').notNull(),
    kind: text('kind').notNull(),
    lastValue: bigint('last_value', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.terminalId, t.kind] }),
    foreignKey({
      name: 'pos_terminal_sequences_terminal_fk',
      columns: [t.tenantId, t.terminalId],
      foreignColumns: [posTerminals.tenantId, posTerminals.id],
    }),
    check('pos_terminal_sequences_kind_check', sql`${t.kind} in ('invoice','return','z')`),
  ],
);

export const cashSessions = pgTable(
  'cash_sessions',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    terminalId: uuid('terminal_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    status: text('status').notNull().default('open'),
    openingFloat: money('opening_float').notNull(),
    openedBy: userRef('opened_by'),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    closedBy: userRef('closed_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    expectedCash: money('expected_cash'),
    countedCash: money('counted_cash'),
    note: text('note'),
  },
  (t) => [
    unique('cash_sessions_tenant_id_key').on(t.tenantId, t.id),
    unique('cash_sessions_number_key').on(t.tenantId, t.number),
    uniqueIndex('cash_sessions_one_open')
      .on(t.terminalId)
      .where(sql`${t.status} = 'open'`),
    index('cash_sessions_terminal_idx').on(t.tenantId, t.terminalId, t.id),
    foreignKey({
      name: 'cash_sessions_terminal_fk',
      columns: [t.tenantId, t.terminalId],
      foreignColumns: [posTerminals.tenantId, posTerminals.id],
    }),
    foreignKey({
      name: 'cash_sessions_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    check('cash_sessions_status_check', sql`${t.status} in ('open','closed')`),
    check('cash_sessions_float_check', sql`${t.openingFloat} >= 0 and coalesce(${t.countedCash}, 0) >= 0`),
    check(
      'cash_sessions_closed_check',
      sql`(${t.status} = 'open') = (${t.closedAt} is null) and (${t.status} = 'open' or ${t.countedCash} is not null)`,
    ),
  ],
);

export const cashMovements = pgTable(
  'cash_movements',
  {
    id: id(),
    tenantId: tenantRef(),
    sessionId: uuid('session_id').notNull(),
    kind: text('kind').notNull(),
    amount: money('amount').notNull(),
    reason: text('reason').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('cash_movements_tenant_id_key').on(t.tenantId, t.id),
    index('cash_movements_session_idx').on(t.sessionId),
    foreignKey({
      name: 'cash_movements_session_fk',
      columns: [t.tenantId, t.sessionId],
      foreignColumns: [cashSessions.tenantId, cashSessions.id],
    }),
    check('cash_movements_kind_check', sql`${t.kind} in ('pay_in','pay_out')`),
    check('cash_movements_amount_check', sql`${t.amount} > 0`),
  ],
);

export const promotions = pgTable(
  'promotions',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    value: money('value').notNull(),
    scope: text('scope').notNull(),
    targetId: uuid('target_id'),
    minQuantity: qty('min_quantity').notNull().default('1'),
    startsOn: date('starts_on'),
    endsOn: date('ends_on'),
    branchId: uuid('branch_id'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('promotions_tenant_id_key').on(t.tenantId, t.id),
    index('promotions_status_idx').on(t.tenantId, t.status),
    foreignKey({
      name: 'promotions_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    check('promotions_kind_check', sql`${t.kind} in ('percent','amount')`),
    check('promotions_value_check', sql`${t.value} > 0 and (${t.kind} <> 'percent' or ${t.value} <= 10000)`),
    check('promotions_scope_check', sql`${t.scope} in ('all','category','product','variant')`),
    check('promotions_target_check', sql`(${t.scope} = 'all') = (${t.targetId} is null)`),
    check('promotions_status_check', sql`${t.status} in ('active','archived')`),
    check(
      'promotions_dates_check',
      sql`${t.startsOn} is null or ${t.endsOn} is null or ${t.startsOn} <= ${t.endsOn}`,
    ),
    check('promotions_min_quantity_check', sql`${t.minQuantity} > 0`),
  ],
);

/** A completed sale (BIR sales invoice). Insert-only, except that it can be voided once. */
// Customers (Milestone 5a, ADR-024) --------------------------------------------------------------

/** Wholesale price lists (spec §2 B): a price per variant, with volume tiers by minimum quantity. */
export const priceLists = pgTable(
  'price_lists',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    description: text('description'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('price_lists_tenant_id_key').on(t.tenantId, t.id),
    unique('price_lists_tenant_name_key').on(t.tenantId, t.name),
    check('price_lists_status_check', sql`${t.status} in ('active','archived')`),
  ],
);

export const priceListItems = pgTable(
  'price_list_items',
  {
    id: id(),
    tenantId: tenantRef(),
    priceListId: uuid('price_list_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    minQuantity: qty('min_quantity').notNull().default('1'),
    price: money('price').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('price_list_items_tenant_id_key').on(t.tenantId, t.id),
    unique('price_list_items_tier_key').on(t.priceListId, t.variantId, t.minQuantity),
    index('price_list_items_variant_idx').on(t.tenantId, t.variantId),
    foreignKey({
      name: 'price_list_items_list_fk',
      columns: [t.tenantId, t.priceListId],
      foreignColumns: [priceLists.tenantId, priceLists.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'price_list_items_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    check('price_list_items_amounts_check', sql`${t.price} >= 0 and ${t.minQuantity} > 0`),
  ],
);

export const customers = pgTable(
  'customers',
  {
    id: id(),
    tenantId: tenantRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('individual'),
    contactName: text('contact_name'),
    email: text('email'),
    phone: text('phone'),
    tin: text('tin'),
    classification: text('classification').notNull().default('retail'),
    preferredChannel: text('preferred_channel').notNull().default('none'),
    marketingOptIn: boolean('marketing_opt_in').notNull().default(false),
    marketingOptInAt: timestamp('marketing_opt_in_at', { withTimezone: true }),
    notes: text('notes'),
    priceListId: uuid('price_list_id'),
    /** Null: no credit. */
    creditLimit: money('credit_limit'),
    paymentTermsDays: integer('payment_terms_days').notNull().default(0),
    creditHold: boolean('credit_hold').notNull().default(false),
    status: text('status').notNull().default('active'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('customers_tenant_id_key').on(t.tenantId, t.id),
    unique('customers_tenant_code_key').on(t.tenantId, t.code),
    unique('customers_tenant_email_key').on(t.tenantId, t.email),
    index('customers_name_idx').on(t.tenantId, t.name),
    index('customers_phone_idx').on(t.tenantId, t.phone),
    foreignKey({
      name: 'customers_price_list_fk',
      columns: [t.tenantId, t.priceListId],
      foreignColumns: [priceLists.tenantId, priceLists.id],
    }),
    check('customers_kind_check', sql`${t.kind} in ('individual','business')`),
    check(
      'customers_classification_check',
      sql`${t.classification} in ('retail','wholesale','vip','breeder','reseller','other')`,
    ),
    check(
      'customers_channel_check',
      sql`${t.preferredChannel} in ('none','email','sms','phone','messenger')`,
    ),
    check('customers_status_check', sql`${t.status} in ('active','archived')`),
    check(
      'customers_credit_check',
      sql`coalesce(${t.creditLimit}, 0) >= 0 and ${t.paymentTermsDays} between 0 and 365`,
    ),
    check('customers_email_check', sql`${t.email} is null or ${t.email} = lower(${t.email})`),
  ],
);

export const customerAddresses = pgTable(
  'customer_addresses',
  {
    id: id(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id').notNull(),
    label: text('label'),
    line1: text('line1').notNull(),
    line2: text('line2'),
    city: text('city'),
    province: text('province'),
    postalCode: text('postal_code'),
    country: char('country', { length: 2 }).notNull().default('PH'),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('customer_addresses_tenant_id_key').on(t.tenantId, t.id),
    index('customer_addresses_customer_idx').on(t.tenantId, t.customerId),
    uniqueIndex('customer_addresses_one_default')
      .on(t.customerId)
      .where(sql`${t.isDefault}`),
    foreignKey({
      name: 'customer_addresses_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Each customer's loyalty points and amount owed, kept by app_post_points() and app_post_account()
 * in the same transaction as the ledger row (ADR-024). The application role only reads it.
 */
export const customerBalances = pgTable(
  'customer_balances',
  {
    customerId: uuid('customer_id').primaryKey(),
    tenantId: tenantRef(),
    points: bigint('points', { mode: 'number' }).notNull().default(0),
    account: money('account').notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'customer_balances_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
  ],
);

export const loyaltySettings = pgTable(
  'loyalty_settings',
  {
    tenantId: tenantRef().primaryKey(),
    enabled: boolean('enabled').notNull().default(false),
    earnAmount: money('earn_amount').notNull().default(10000),
    pointValue: money('point_value').notNull().default(100),
    expiryMonths: integer('expiry_months'),
    minRedeemPoints: integer('min_redeem_points').notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'loyalty_settings_values_check',
      sql`${t.earnAmount} > 0 and ${t.pointValue} > 0 and ${t.minRedeemPoints} >= 0
        and (${t.expiryMonths} is null or ${t.expiryMonths} between 1 and 120)`,
    ),
  ],
);

export const sales = pgTable(
  'sales',
  {
    id: id(),
    tenantId: tenantRef(),
    terminalId: uuid('terminal_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    invoiceNo: bigint('invoice_no', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    customerId: uuid('customer_id'),
    customerName: text('customer_name'),
    customerTin: text('customer_tin'),
    customerAddress: text('customer_address'),
    pointsEarned: integer('points_earned').notNull().default(0),
    pointsRedeemed: integer('points_redeemed').notNull().default(0),
    scPwdKind: text('sc_pwd_kind'),
    scPwdIdNumber: text('sc_pwd_id_number'),
    scPwdName: text('sc_pwd_name'),
    scPwdTin: text('sc_pwd_tin'),
    subtotal: money('subtotal').notNull(),
    discountTotal: money('discount_total').notNull(),
    scPwdDiscount: money('sc_pwd_discount').notNull(),
    vatExemption: money('vat_exemption').notNull(),
    vatableSales: money('vatable_sales').notNull(),
    vatAmount: money('vat_amount').notNull(),
    vatExemptSales: money('vat_exempt_sales').notNull(),
    zeroRatedSales: money('zero_rated_sales').notNull(),
    total: money('total').notNull(),
    tendered: money('tendered').notNull(),
    change: money('change').notNull(),
    status: text('status').notNull().default('completed'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    voidReason: text('void_reason'),
    soldAt: timestamp('sold_at', { withTimezone: true }).notNull().defaultNow(),
    offline: boolean('offline').notNull().default(false),
    clientUuid: uuid('client_uuid'),
    syncedBy: userRef('synced_by'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('sales_tenant_id_key').on(t.tenantId, t.id),
    unique('sales_client_uuid_key').on(t.tenantId, t.clientUuid),
    unique('sales_invoice_key').on(t.terminalId, t.invoiceNo),
    index('sales_session_idx').on(t.sessionId),
    index('sales_branch_idx').on(t.tenantId, t.branchId, t.id),
    index('sales_customer_idx').on(t.tenantId, t.customerId, t.id),
    foreignKey({
      name: 'sales_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'sales_terminal_fk',
      columns: [t.tenantId, t.terminalId],
      foreignColumns: [posTerminals.tenantId, posTerminals.id],
    }),
    foreignKey({
      name: 'sales_session_fk',
      columns: [t.tenantId, t.sessionId],
      foreignColumns: [cashSessions.tenantId, cashSessions.id],
    }),
    foreignKey({
      name: 'sales_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    foreignKey({
      name: 'sales_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check('sales_status_check', sql`${t.status} in ('completed','voided')`),
    check('sales_sc_pwd_check', sql`${t.scPwdKind} is null or ${t.scPwdKind} in ('senior','pwd')`),
    check(
      'sales_amounts_check',
      sql`${t.total} >= 0 and ${t.subtotal} - ${t.discountTotal} - ${t.vatExemption} = ${t.total}
        and ${t.vatableSales} + ${t.vatAmount} + ${t.vatExemptSales} + ${t.zeroRatedSales} <= ${t.total}
        and ${t.tendered} - ${t.change} = ${t.total} and ${t.change} >= 0`,
    ),
    check('sales_void_check', sql`(${t.status} = 'voided') = (${t.voidedAt} is not null)`),
    check(
      'sales_points_check',
      sql`${t.pointsEarned} >= 0 and ${t.pointsRedeemed} >= 0
        and (${t.customerId} is not null or (${t.pointsEarned} = 0 and ${t.pointsRedeemed} = 0))`,
    ),
  ],
);

export const saleLines = pgTable(
  'sale_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    saleId: uuid('sale_id').notNull(),
    lineNo: integer('line_no').notNull(),
    /** Exactly one stock source: a product variant, or a livestock batch (with its listing). */
    variantId: uuid('variant_id'),
    listingId: uuid('listing_id'),
    batchId: uuid('batch_id'),
    itemId: uuid('item_id'),
    /** A service bill line this sale charges (Milestone 11a); its foreign key is in migration 0040. */
    serviceBillLineId: uuid('service_bill_line_id'),
    /** An online order line this sale hands over (Milestone 11b); its foreign key is in migration 0042. */
    orderItemId: uuid('order_item_id'),
    sku: text('sku').notNull(),
    description: text('description').notNull(),
    quantity: qty('quantity').notNull(),
    unitPrice: money('unit_price').notNull(),
    gross: money('gross').notNull(),
    discountKind: text('discount_kind').notNull(),
    promotionId: uuid('promotion_id'),
    priceListId: uuid('price_list_id'),
    discount: money('discount').notNull(),
    vatExemption: money('vat_exemption').notNull(),
    net: money('net').notNull(),
    taxClass: text('tax_class').notNull(),
    vatable: money('vatable').notNull(),
    vat: money('vat').notNull(),
    vatExempt: money('vat_exempt').notNull(),
    zeroRated: money('zero_rated').notNull(),
  },
  (t) => [
    unique('sale_lines_tenant_id_key').on(t.tenantId, t.id),
    unique('sale_lines_line_key').on(t.saleId, t.lineNo),
    foreignKey({
      name: 'sale_lines_sale_fk',
      columns: [t.tenantId, t.saleId],
      foreignColumns: [sales.tenantId, sales.id],
    }),
    // Every sale line references exactly one stock source: a variant or a livestock batch.
    foreignKey({
      name: 'sale_lines_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    foreignKey({
      name: 'sale_lines_listing_fk',
      columns: [t.tenantId, t.listingId],
      foreignColumns: [speciesListings.tenantId, speciesListings.id],
    }),
    foreignKey({
      name: 'sale_lines_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'sale_lines_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [livestockItems.tenantId, livestockItems.id],
    }),
    check(
      'sale_lines_source_check',
      sql`num_nonnulls(${t.variantId}, ${t.batchId}) = 1 and (${t.batchId} is null) = (${t.listingId} is null)
        and (${t.itemId} is null or ${t.batchId} is not null)
        and (${t.batchId} is null or ${t.quantity} = trunc(${t.quantity}))`,
    ),
    foreignKey({
      name: 'sale_lines_promotion_fk',
      columns: [t.tenantId, t.promotionId],
      foreignColumns: [promotions.tenantId, promotions.id],
    }),
    foreignKey({
      name: 'sale_lines_price_list_fk',
      columns: [t.tenantId, t.priceListId],
      foreignColumns: [priceLists.tenantId, priceLists.id],
    }),
    check('sale_lines_discount_kind_check', sql`${t.discountKind} in ('none','promotion','manual','sc_pwd')`),
    check('sale_lines_tax_class_check', sql`${t.taxClass} in ('vat','vat_exempt','zero_rated')`),
    check(
      'sale_lines_amounts_check',
      sql`${t.quantity} > 0 and ${t.unitPrice} >= 0 and ${t.discount} >= 0 and ${t.vatExemption} >= 0
        and ${t.gross} - ${t.discount} - ${t.vatExemption} = ${t.net} and ${t.net} >= 0
        and ${t.vatable} + ${t.vat} + ${t.vatExempt} + ${t.zeroRated} <= ${t.net}`,
    ),
  ],
);

export const salePayments = pgTable(
  'sale_payments',
  {
    id: id(),
    tenantId: tenantRef(),
    saleId: uuid('sale_id').notNull(),
    method: text('method').notNull(),
    amount: money('amount').notNull(),
    tendered: money('tendered').notNull(),
    reference: text('reference'),
  },
  (t) => [
    unique('sale_payments_tenant_id_key').on(t.tenantId, t.id),
    index('sale_payments_sale_idx').on(t.saleId),
    foreignKey({
      name: 'sale_payments_sale_fk',
      columns: [t.tenantId, t.saleId],
      foreignColumns: [sales.tenantId, sales.id],
    }),
    check(
      'sale_payments_method_check',
      sql`${t.method} in ('cash','card','gcash','maya','qrph','bank_transfer','other','points','account','online')`,
    ),
    check(
      'sale_payments_amount_check',
      sql`${t.amount} >= 0 and ${t.tendered} >= ${t.amount} and (${t.method} = 'cash' or ${t.tendered} = ${t.amount})`,
    ),
  ],
);

export const saleReturns = pgTable(
  'sale_returns',
  {
    id: id(),
    tenantId: tenantRef(),
    saleId: uuid('sale_id').notNull(),
    terminalId: uuid('terminal_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    returnNo: bigint('return_no', { mode: 'number' }).notNull(),
    reason: text('reason').notNull(),
    refundMethod: text('refund_method').notNull(),
    refundReference: text('refund_reference'),
    refundTotal: money('refund_total').notNull(),
    /** Parts of refund_total given back as points and to the customer's account (ADR-024). */
    pointsRefund: money('points_refund').notNull().default(0),
    pointsReturned: integer('points_returned').notNull().default(0),
    accountRefund: money('account_refund').notNull().default(0),
    pointsReversed: integer('points_reversed').notNull().default(0),
    vatableSales: money('vatable_sales').notNull(),
    vatAmount: money('vat_amount').notNull(),
    vatExemptSales: money('vat_exempt_sales').notNull(),
    zeroRatedSales: money('zero_rated_sales').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'sale_returns_split_check',
      sql`${t.pointsRefund} >= 0 and ${t.accountRefund} >= 0 and ${t.pointsReturned} >= 0 and ${t.pointsReversed} >= 0
        and ${t.pointsRefund} + ${t.accountRefund} <= ${t.refundTotal}
        and (${t.pointsRefund} = 0) = (${t.pointsReturned} = 0)`,
    ),
    unique('sale_returns_tenant_id_key').on(t.tenantId, t.id),
    unique('sale_returns_number_key').on(t.terminalId, t.returnNo),
    index('sale_returns_sale_idx').on(t.saleId),
    index('sale_returns_session_idx').on(t.sessionId),
    foreignKey({
      name: 'sale_returns_sale_fk',
      columns: [t.tenantId, t.saleId],
      foreignColumns: [sales.tenantId, sales.id],
    }),
    foreignKey({
      name: 'sale_returns_terminal_fk',
      columns: [t.tenantId, t.terminalId],
      foreignColumns: [posTerminals.tenantId, posTerminals.id],
    }),
    foreignKey({
      name: 'sale_returns_session_fk',
      columns: [t.tenantId, t.sessionId],
      foreignColumns: [cashSessions.tenantId, cashSessions.id],
    }),
    foreignKey({
      name: 'sale_returns_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    foreignKey({
      name: 'sale_returns_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check(
      'sale_returns_method_check',
      sql`${t.refundMethod} in ('cash','card','gcash','maya','qrph','bank_transfer','other')`,
    ),
    check('sale_returns_total_check', sql`${t.refundTotal} >= 0`),
  ],
);

export const saleReturnLines = pgTable(
  'sale_return_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    returnId: uuid('return_id').notNull(),
    saleLineId: uuid('sale_line_id').notNull(),
    quantity: qty('quantity').notNull(),
    amount: money('amount').notNull(),
    vatable: money('vatable').notNull(),
    vat: money('vat').notNull(),
    vatExempt: money('vat_exempt').notNull(),
    zeroRated: money('zero_rated').notNull(),
    restock: boolean('restock').notNull(),
    /** Livestock returned alive into a new quarantine batch (Milestone 6b). */
    requarantineBatchId: uuid('requarantine_batch_id'),
  },
  (t) => [
    unique('sale_return_lines_tenant_id_key').on(t.tenantId, t.id),
    index('sale_return_lines_return_idx').on(t.returnId),
    index('sale_return_lines_sale_line_idx').on(t.saleLineId),
    foreignKey({
      name: 'sale_return_lines_return_fk',
      columns: [t.tenantId, t.returnId],
      foreignColumns: [saleReturns.tenantId, saleReturns.id],
    }),
    foreignKey({
      name: 'sale_return_lines_sale_line_fk',
      columns: [t.tenantId, t.saleLineId],
      foreignColumns: [saleLines.tenantId, saleLines.id],
    }),
    foreignKey({
      name: 'sale_return_lines_requarantine_fk',
      columns: [t.tenantId, t.requarantineBatchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    check('sale_return_lines_amounts_check', sql`${t.quantity} > 0 and ${t.amount} >= 0`),
  ],
);

/** End-of-day reading of one terminal. Insert-only; the grand total carries to the next. */
export const zReadings = pgTable(
  'z_readings',
  {
    id: id(),
    tenantId: tenantRef(),
    terminalId: uuid('terminal_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    zNo: bigint('z_no', { mode: 'number' }).notNull(),
    businessDate: date('business_date').notNull(),
    /** Sales with invoice_no in (previous last_invoice_no, last_invoice_no] belong to this reading. */
    lastInvoiceNo: bigint('last_invoice_no', { mode: 'number' }).notNull(),
    lastReturnNo: bigint('last_return_no', { mode: 'number' }).notNull(),
    totals: jsonb('totals').notNull(),
    netSales: money('net_sales').notNull(),
    openingGrandTotal: money('opening_grand_total').notNull(),
    closingGrandTotal: money('closing_grand_total').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('z_readings_tenant_id_key').on(t.tenantId, t.id),
    unique('z_readings_number_key').on(t.terminalId, t.zNo),
    foreignKey({
      name: 'z_readings_terminal_fk',
      columns: [t.tenantId, t.terminalId],
      foreignColumns: [posTerminals.tenantId, posTerminals.id],
    }),
    foreignKey({
      name: 'z_readings_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    check(
      'z_readings_grand_total_check',
      sql`${t.closingGrandTotal} = ${t.openingGrandTotal} + ${t.netSales}`,
    ),
  ],
);

// POS offline (Milestone 4b, ADR-023) ------------------------------------------------------------

/** Invoice numbers issued to a terminal in advance. Insert-only; written by app_pos_allocate_block(). */
export const posInvoiceBlocks = pgTable(
  'pos_invoice_blocks',
  {
    id: id(),
    tenantId: tenantRef(),
    terminalId: uuid('terminal_id').notNull(),
    startNo: bigint('start_no', { mode: 'number' }).notNull(),
    endNo: bigint('end_no', { mode: 'number' }).notNull(),
    issuedBy: userRef('issued_by'),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pos_invoice_blocks_tenant_id_key').on(t.tenantId, t.id),
    unique('pos_invoice_blocks_start_key').on(t.terminalId, t.startNo),
    foreignKey({
      name: 'pos_invoice_blocks_terminal_fk',
      columns: [t.tenantId, t.terminalId],
      foreignColumns: [posTerminals.tenantId, posTerminals.id],
    }),
    check('pos_invoice_blocks_range_check', sql`${t.startNo} > 0 and ${t.endNo} >= ${t.startNo}`),
  ],
);

/** Issued invoice numbers that will never be used (a lost till, a sale that could not be recorded). */
export const posNumberCancellations = pgTable(
  'pos_number_cancellations',
  {
    id: id(),
    tenantId: tenantRef(),
    terminalId: uuid('terminal_id').notNull(),
    fromNo: bigint('from_no', { mode: 'number' }).notNull(),
    toNo: bigint('to_no', { mode: 'number' }).notNull(),
    reason: text('reason').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('pos_number_cancellations_tenant_id_key').on(t.tenantId, t.id),
    index('pos_number_cancellations_terminal_idx').on(t.terminalId, t.fromNo),
    foreignKey({
      name: 'pos_number_cancellations_terminal_fk',
      columns: [t.tenantId, t.terminalId],
      foreignColumns: [posTerminals.tenantId, posTerminals.id],
    }),
    check('pos_number_cancellations_range_check', sql`${t.fromNo} > 0 and ${t.toNo} >= ${t.fromNo}`),
  ],
);

/** The branch manager's reconciliation queue for offline sales (overview §7). */
export const posExceptions = pgTable(
  'pos_exceptions',
  {
    id: id(),
    tenantId: tenantRef(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('open'),
    saleId: uuid('sale_id').notNull(),
    saleLineId: uuid('sale_line_id'),
    terminalId: uuid('terminal_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    variantId: uuid('variant_id'),
    /** Livestock shortfalls: the listing and the batch the till sold from. */
    listingId: uuid('listing_id'),
    batchId: uuid('batch_id'),
    warehouseId: uuid('warehouse_id'),
    quantity: qty('quantity'),
    amount: money('amount'),
    expectedAmount: money('expected_amount'),
    resolution: text('resolution'),
    note: text('note'),
    resolvedBy: userRef('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('pos_exceptions_tenant_id_key').on(t.tenantId, t.id),
    index('pos_exceptions_status_idx').on(t.tenantId, t.status, t.id),
    foreignKey({
      name: 'pos_exceptions_sale_fk',
      columns: [t.tenantId, t.saleId],
      foreignColumns: [sales.tenantId, sales.id],
    }),
    foreignKey({
      name: 'pos_exceptions_sale_line_fk',
      columns: [t.tenantId, t.saleLineId],
      foreignColumns: [saleLines.tenantId, saleLines.id],
    }),
    foreignKey({
      name: 'pos_exceptions_terminal_fk',
      columns: [t.tenantId, t.terminalId],
      foreignColumns: [posTerminals.tenantId, posTerminals.id],
    }),
    foreignKey({
      name: 'pos_exceptions_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    foreignKey({
      name: 'pos_exceptions_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    foreignKey({
      name: 'pos_exceptions_listing_fk',
      columns: [t.tenantId, t.listingId],
      foreignColumns: [speciesListings.tenantId, speciesListings.id],
    }),
    foreignKey({
      name: 'pos_exceptions_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'pos_exceptions_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check('pos_exceptions_kind_check', sql`${t.kind} in ('stock_shortfall','late_sale','price_difference')`),
    check('pos_exceptions_status_check', sql`${t.status} in ('open','resolved')`),
    check(
      'pos_exceptions_resolution_check',
      sql`(${t.status} = 'open' and ${t.resolution} is null and ${t.resolvedAt} is null)
        or (${t.status} = 'resolved' and ${t.resolvedAt} is not null
            and ${t.resolution} in ('posted_from_stock','stock_found','acknowledged')
            and (${t.kind} = 'stock_shortfall') = (${t.resolution} <> 'acknowledged'))`,
    ),
    check(
      'pos_exceptions_shortfall_check',
      sql`${t.kind} <> 'stock_shortfall' or (${t.saleLineId} is not null
        and (${t.variantId} is null) <> (${t.listingId} is null)
        and ${t.warehouseId} is not null and ${t.quantity} > 0)`,
    ),
    check('pos_exceptions_batch_check', sql`${t.batchId} is null or ${t.listingId} is not null`),
  ],
);

/** Electronic journal files archived in object storage, one per terminal, business date and format. */
export const eJournalFiles = pgTable(
  'e_journal_files',
  {
    id: id(),
    tenantId: tenantRef(),
    terminalId: uuid('terminal_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    /** The Z reading that archived the day: each Z stores the day's journal as it stood. */
    zReadingId: uuid('z_reading_id').notNull(),
    businessDate: date('business_date').notNull(),
    format: text('format').notNull(),
    storageKey: text('storage_key').notNull(),
    bytes: integer('bytes').notNull(),
    sha256: text('sha256').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('e_journal_files_tenant_id_key').on(t.tenantId, t.id),
    unique('e_journal_files_z_key').on(t.zReadingId, t.format),
    index('e_journal_files_day_idx').on(t.terminalId, t.businessDate),
    foreignKey({
      name: 'e_journal_files_z_reading_fk',
      columns: [t.tenantId, t.zReadingId],
      foreignColumns: [zReadings.tenantId, zReadings.id],
    }),
    foreignKey({
      name: 'e_journal_files_terminal_fk',
      columns: [t.tenantId, t.terminalId],
      foreignColumns: [posTerminals.tenantId, posTerminals.id],
    }),
    foreignKey({
      name: 'e_journal_files_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    check('e_journal_files_format_check', sql`${t.format} in ('txt','csv')`),
    check('e_journal_files_key_check', sql`${t.storageKey} like 'tenants/' || ${t.tenantId} || '/%'`),
  ],
);

// Customer ledgers (Milestone 5a, ADR-024) ---------------------------------------------------------

/** Loyalty points, insert-only; written only by app_post_points(). */
export const loyaltyTransactions = pgTable(
  'loyalty_transactions',
  {
    id: id(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id').notNull(),
    kind: text('kind').notNull(),
    points: bigint('points', { mode: 'number' }).notNull(),
    saleId: uuid('sale_id'),
    returnId: uuid('return_id'),
    reason: text('reason'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('loyalty_transactions_tenant_id_key').on(t.tenantId, t.id),
    index('loyalty_transactions_customer_idx').on(t.tenantId, t.customerId, t.id),
    index('loyalty_transactions_sale_idx').on(t.saleId),
    foreignKey({
      name: 'loyalty_transactions_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'loyalty_transactions_sale_fk',
      columns: [t.tenantId, t.saleId],
      foreignColumns: [sales.tenantId, sales.id],
    }),
    foreignKey({
      name: 'loyalty_transactions_return_fk',
      columns: [t.tenantId, t.returnId],
      foreignColumns: [saleReturns.tenantId, saleReturns.id],
    }),
    check(
      'loyalty_transactions_kind_check',
      sql`(${t.kind} in ('earn','redeem_refund','opening') and ${t.points} > 0)
        or (${t.kind} in ('redeem','earn_reversal','expiry') and ${t.points} < 0)
        or (${t.kind} = 'adjustment' and ${t.points} <> 0)`,
    ),
    check(
      'loyalty_transactions_source_check',
      sql`(${t.kind} in ('earn','redeem') and ${t.saleId} is not null)
        or (${t.kind} in ('earn_reversal','redeem_refund') and ${t.saleId} is not null)
        or (${t.kind} in ('adjustment','opening','expiry') and ${t.saleId} is null and ${t.returnId} is null)`,
    ),
  ],
);

/** Collections: a customer paying what they owe (spec §3.11 accounts receivable). */
export const customerPayments = pgTable(
  'customer_payments',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    customerId: uuid('customer_id').notNull(),
    branchId: uuid('branch_id'),
    receivedOn: date('received_on').notNull(),
    method: text('method').notNull(),
    reference: text('reference'),
    amount: money('amount').notNull(),
    note: text('note'),
    status: text('status').notNull().default('posted'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    voidReason: text('void_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('customer_payments_tenant_id_key').on(t.tenantId, t.id),
    unique('customer_payments_number_key').on(t.tenantId, t.number),
    index('customer_payments_customer_idx').on(t.tenantId, t.customerId, t.id),
    foreignKey({
      name: 'customer_payments_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'customer_payments_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    check(
      'customer_payments_method_check',
      sql`${t.method} in ('cash','card','gcash','maya','qrph','bank_transfer','check','other')`,
    ),
    check('customer_payments_amount_check', sql`${t.amount} > 0`),
    check('customer_payments_status_check', sql`${t.status} in ('posted','voided')`),
    check('customer_payments_void_check', sql`(${t.status} = 'voided') = (${t.voidedAt} is not null)`),
  ],
);

/** What each customer owes, insert-only; written only by app_post_account(). */
export const customerAccountEntries = pgTable(
  'customer_account_entries',
  {
    id: id(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id').notNull(),
    kind: text('kind').notNull(),
    /** Positive: owes more. Negative: owes less. */
    amount: money('amount').notNull(),
    saleId: uuid('sale_id'),
    returnId: uuid('return_id'),
    paymentId: uuid('payment_id'),
    appliesToEntryId: uuid('applies_to_entry_id'),
    dueDate: date('due_date'),
    reason: text('reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('customer_account_entries_tenant_id_key').on(t.tenantId, t.id),
    index('customer_account_entries_customer_idx').on(t.tenantId, t.customerId, t.id),
    index('customer_account_entries_applies_idx').on(t.appliesToEntryId),
    index('customer_account_entries_sale_idx').on(t.saleId),
    foreignKey({
      name: 'customer_account_entries_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'customer_account_entries_sale_fk',
      columns: [t.tenantId, t.saleId],
      foreignColumns: [sales.tenantId, sales.id],
    }),
    foreignKey({
      name: 'customer_account_entries_return_fk',
      columns: [t.tenantId, t.returnId],
      foreignColumns: [saleReturns.tenantId, saleReturns.id],
    }),
    foreignKey({
      name: 'customer_account_entries_payment_fk',
      columns: [t.tenantId, t.paymentId],
      foreignColumns: [customerPayments.tenantId, customerPayments.id],
    }),
    foreignKey({
      name: 'customer_account_entries_applies_fk',
      columns: [t.tenantId, t.appliesToEntryId],
      foreignColumns: [t.tenantId, t.id],
    }),
    check(
      'customer_account_entries_kind_check',
      sql`(${t.kind} = 'charge' and ${t.amount} > 0 and ${t.saleId} is not null and ${t.dueDate} is not null)
        or (${t.kind} = 'void' and ${t.amount} < 0 and ${t.saleId} is not null and ${t.appliesToEntryId} is not null)
        or (${t.kind} = 'return_credit' and ${t.amount} < 0 and ${t.returnId} is not null and ${t.appliesToEntryId} is not null)
        or (${t.kind} = 'payment' and ${t.amount} < 0 and ${t.paymentId} is not null)
        or (${t.kind} = 'payment_void' and ${t.amount} > 0 and ${t.paymentId} is not null)
        or (${t.kind} in ('adjustment','opening') and ${t.amount} > 0 and ${t.dueDate} is not null and ${t.appliesToEntryId} is null)
        or (${t.kind} = 'adjustment' and ${t.amount} < 0 and ${t.appliesToEntryId} is not null)`,
    ),
  ],
);

/** Which open items a collection settled. Insert-only; a voided payment's allocations stop counting. */
export const customerPaymentAllocations = pgTable(
  'customer_payment_allocations',
  {
    id: id(),
    tenantId: tenantRef(),
    paymentId: uuid('payment_id').notNull(),
    entryId: uuid('entry_id').notNull(),
    amount: money('amount').notNull(),
  },
  (t) => [
    unique('customer_payment_allocations_tenant_id_key').on(t.tenantId, t.id),
    unique('customer_payment_allocations_key').on(t.paymentId, t.entryId),
    index('customer_payment_allocations_entry_idx').on(t.entryId),
    foreignKey({
      name: 'customer_payment_allocations_payment_fk',
      columns: [t.tenantId, t.paymentId],
      foreignColumns: [customerPayments.tenantId, customerPayments.id],
    }),
    foreignKey({
      name: 'customer_payment_allocations_entry_fk',
      columns: [t.tenantId, t.entryId],
      foreignColumns: [customerAccountEntries.tenantId, customerAccountEntries.id],
    }),
    check('customer_payment_allocations_amount_check', sql`${t.amount} > 0`),
  ],
);

// Finance (Milestone 5b, ADR-025) -----------------------------------------------------------------

/** Per-tenant finance settings: the month lock and the fiscal year. */
export const financeSettings = pgTable(
  'finance_settings',
  {
    tenantId: tenantRef().primaryKey(),
    lockedThrough: date('locked_through'),
    fiscalYearStartMonth: integer('fiscal_year_start_month').notNull().default(1),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('finance_settings_month_check', sql`${t.fiscalYearStartMonth} between 1 and 12`),
    check(
      'finance_settings_lock_check',
      sql`${t.lockedThrough} is null or ${t.lockedThrough} = (date_trunc('month', ${t.lockedThrough}) + interval '1 month - 1 day')::date`,
    ),
  ],
);

/** The chart of accounts. System accounts carry a key the automatic postings use. */
export const glAccounts = pgTable(
  'gl_accounts',
  {
    id: id(),
    tenantId: tenantRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    subtype: text('subtype').notNull(),
    systemKey: text('system_key'),
    description: text('description'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('gl_accounts_tenant_id_key').on(t.tenantId, t.id),
    unique('gl_accounts_tenant_code_key').on(t.tenantId, t.code),
    uniqueIndex('gl_accounts_system_key')
      .on(t.tenantId, t.systemKey)
      .where(sql`${t.systemKey} is not null`),
    check('gl_accounts_type_check', sql`${t.type} in ('asset','liability','equity','revenue','expense')`),
    check(
      'gl_accounts_subtype_check',
      sql`(${t.type} = 'asset' and ${t.subtype} in ('cash','receivable','inventory','other_current_asset','fixed_asset','other_asset'))
        or (${t.type} = 'liability' and ${t.subtype} in ('current_liability','long_term_liability'))
        or (${t.type} = 'equity' and ${t.subtype} = 'equity')
        or (${t.type} = 'revenue' and ${t.subtype} in ('revenue','other_income'))
        or (${t.type} = 'expense' and ${t.subtype} in ('cogs','operating_expense','other_expense'))`,
    ),
    check('gl_accounts_status_check', sql`${t.status} in ('active','archived')`),
  ],
);

/** A journal entry. Insert-only; written only by app_post_journal() and app_reverse_journal(). */
export const journalEntries = pgTable(
  'journal_entries',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    entryDate: date('entry_date').notNull(),
    originalDate: date('original_date'),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id'),
    sourceEvent: text('source_event').notNull(),
    memo: text('memo'),
    reversesEntryId: uuid('reverses_entry_id'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('journal_entries_tenant_id_key').on(t.tenantId, t.id),
    unique('journal_entries_number_key').on(t.tenantId, t.number),
    uniqueIndex('journal_entries_source_key')
      .on(t.tenantId, t.sourceType, t.sourceId, t.sourceEvent)
      .where(sql`${t.sourceType} <> 'manual'`),
    uniqueIndex('journal_entries_reverses_key')
      .on(t.reversesEntryId)
      .where(sql`${t.reversesEntryId} is not null`),
    index('journal_entries_date_idx').on(t.tenantId, t.entryDate, t.id),
    index('journal_entries_source_idx').on(t.tenantId, t.sourceId),
    foreignKey({
      name: 'journal_entries_reverses_fk',
      columns: [t.tenantId, t.reversesEntryId],
      foreignColumns: [t.tenantId, t.id],
    }),
    check(
      'journal_entries_source_check',
      sql`${t.sourceType} in ('manual','sale','sale_return','cash_session','pos_exception','customer_payment',
        'customer_account_entry','loyalty_transaction','stock_adjustment','stock_count','stock_transfer','goods_receipt',
        'purchase_return','supplier_invoice','supplier_payment','expense','livestock_batch','livestock_mortality',
        'livestock_write_down','treatment_dose','fry_feeding','fry_cost','fry_release','fry_batch','service_material')
        and ((${t.sourceType} = 'manual') = (${t.sourceId} is null))`,
    ),
  ],
);

/** Lines of a journal entry; the entry date is copied here for ledger and trial balance queries. Insert-only. */
export const journalEntryLines = pgTable(
  'journal_entry_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    entryId: uuid('entry_id').notNull(),
    lineNo: integer('line_no').notNull(),
    entryDate: date('entry_date').notNull(),
    accountId: uuid('account_id').notNull(),
    branchId: uuid('branch_id'),
    debit: money('debit').notNull().default(0),
    credit: money('credit').notNull().default(0),
    memo: text('memo'),
    customerId: uuid('customer_id'),
    supplierId: uuid('supplier_id'),
  },
  (t) => [
    unique('journal_entry_lines_tenant_id_key').on(t.tenantId, t.id),
    unique('journal_entry_lines_line_key').on(t.entryId, t.lineNo),
    index('journal_entry_lines_account_idx').on(t.tenantId, t.accountId, t.entryDate),
    foreignKey({
      name: 'journal_entry_lines_entry_fk',
      columns: [t.tenantId, t.entryId],
      foreignColumns: [journalEntries.tenantId, journalEntries.id],
    }),
    foreignKey({
      name: 'journal_entry_lines_account_fk',
      columns: [t.tenantId, t.accountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.id],
    }),
    foreignKey({
      name: 'journal_entry_lines_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    foreignKey({
      name: 'journal_entry_lines_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'journal_entry_lines_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    check(
      'journal_entry_lines_amount_check',
      sql`${t.debit} >= 0 and ${t.credit} >= 0 and (${t.debit} > 0) <> (${t.credit} > 0)`,
    ),
  ],
);

/** Expense categories, each posting to an expense account. */
export const expenseCategories = pgTable(
  'expense_categories',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    accountId: uuid('account_id').notNull(),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('expense_categories_tenant_id_key').on(t.tenantId, t.id),
    unique('expense_categories_tenant_name_key').on(t.tenantId, t.name),
    foreignKey({
      name: 'expense_categories_account_fk',
      columns: [t.tenantId, t.accountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.id],
    }),
    check('expense_categories_status_check', sql`${t.status} in ('active','archived')`),
  ],
);

/** An expense, paid now or a bill to pay later. Changes once to paid and once to voided. */
export const expenses = pgTable(
  'expenses',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    expenseDate: date('expense_date').notNull(),
    branchId: uuid('branch_id'),
    categoryId: uuid('category_id').notNull(),
    accountId: uuid('account_id').notNull(),
    supplierId: uuid('supplier_id'),
    payee: text('payee'),
    description: text('description').notNull(),
    reference: text('reference'),
    amount: money('amount').notNull(),
    vatAmount: money('vat_amount').notNull().default(0),
    status: text('status').notNull(),
    dueDate: date('due_date'),
    paidOn: date('paid_on'),
    paidFromAccountId: uuid('paid_from_account_id'),
    paidBy: userRef('paid_by'),
    receiptKey: text('receipt_key'),
    receiptContentType: text('receipt_content_type'),
    voidReason: text('void_reason'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('expenses_tenant_id_key').on(t.tenantId, t.id),
    unique('expenses_number_key').on(t.tenantId, t.number),
    index('expenses_date_idx').on(t.tenantId, t.expenseDate, t.id),
    foreignKey({
      name: 'expenses_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    foreignKey({
      name: 'expenses_category_fk',
      columns: [t.tenantId, t.categoryId],
      foreignColumns: [expenseCategories.tenantId, expenseCategories.id],
    }),
    foreignKey({
      name: 'expenses_account_fk',
      columns: [t.tenantId, t.accountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.id],
    }),
    foreignKey({
      name: 'expenses_paid_from_fk',
      columns: [t.tenantId, t.paidFromAccountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.id],
    }),
    foreignKey({
      name: 'expenses_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    check('expenses_status_check', sql`${t.status} in ('unpaid','paid','voided')`),
    check(
      'expenses_amount_check',
      sql`${t.amount} > 0 and ${t.vatAmount} >= 0 and ${t.vatAmount} < ${t.amount}`,
    ),
    check(
      'expenses_paid_check',
      sql`(${t.paidOn} is null) = (${t.paidFromAccountId} is null) and (${t.status} <> 'paid' or ${t.paidOn} is not null)`,
    ),
    check('expenses_void_check', sql`(${t.status} = 'voided') = (${t.voidedAt} is not null)`),
  ],
);

/** Money paid to a supplier, with supplier credits used. Changes once, when voided. */
export const supplierPayments = pgTable(
  'supplier_payments',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    paidOn: date('paid_on').notNull(),
    method: text('method').notNull(),
    paidFromAccountId: uuid('paid_from_account_id'),
    reference: text('reference'),
    amount: money('amount').notNull(),
    creditsUsed: money('credits_used').notNull().default(0),
    note: text('note'),
    status: text('status').notNull().default('posted'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    voidReason: text('void_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('supplier_payments_tenant_id_key').on(t.tenantId, t.id),
    unique('supplier_payments_number_key').on(t.tenantId, t.number),
    index('supplier_payments_supplier_idx').on(t.tenantId, t.supplierId, t.id),
    foreignKey({
      name: 'supplier_payments_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    foreignKey({
      name: 'supplier_payments_account_fk',
      columns: [t.tenantId, t.paidFromAccountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.id],
    }),
    check(
      'supplier_payments_method_check',
      sql`${t.method} in ('cash','bank_transfer','check','gcash','maya','other')`,
    ),
    check(
      'supplier_payments_amount_check',
      sql`${t.amount} >= 0 and ${t.creditsUsed} >= 0 and ${t.amount} + ${t.creditsUsed} > 0
        and (${t.amount} = 0) = (${t.paidFromAccountId} is null)`,
    ),
    check('supplier_payments_status_check', sql`${t.status} in ('posted','voided')`),
    check('supplier_payments_void_check', sql`(${t.status} = 'voided') = (${t.voidedAt} is not null)`),
  ],
);

/** Which supplier invoices a payment settled. Insert-only; a voided payment's allocations stop counting. */
export const supplierPaymentAllocations = pgTable(
  'supplier_payment_allocations',
  {
    id: id(),
    tenantId: tenantRef(),
    paymentId: uuid('payment_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    amount: money('amount').notNull(),
  },
  (t) => [
    unique('supplier_payment_allocations_tenant_id_key').on(t.tenantId, t.id),
    unique('supplier_payment_allocations_key').on(t.paymentId, t.invoiceId),
    index('supplier_payment_allocations_invoice_idx').on(t.invoiceId),
    foreignKey({
      name: 'supplier_payment_allocations_payment_fk',
      columns: [t.tenantId, t.paymentId],
      foreignColumns: [supplierPayments.tenantId, supplierPayments.id],
    }),
    foreignKey({
      name: 'supplier_payment_allocations_invoice_fk',
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [supplierInvoices.tenantId, supplierInvoices.id],
    }),
    check('supplier_payment_allocations_amount_check', sql`${t.amount} > 0`),
  ],
);

/** Supplier credits (purchase returns) a payment used. Insert-only. */
export const supplierPaymentCredits = pgTable(
  'supplier_payment_credits',
  {
    id: id(),
    tenantId: tenantRef(),
    paymentId: uuid('payment_id').notNull(),
    returnId: uuid('return_id').notNull(),
    amount: money('amount').notNull(),
  },
  (t) => [
    unique('supplier_payment_credits_tenant_id_key').on(t.tenantId, t.id),
    unique('supplier_payment_credits_key').on(t.paymentId, t.returnId),
    index('supplier_payment_credits_return_idx').on(t.returnId),
    foreignKey({
      name: 'supplier_payment_credits_payment_fk',
      columns: [t.tenantId, t.paymentId],
      foreignColumns: [supplierPayments.tenantId, supplierPayments.id],
    }),
    foreignKey({
      name: 'supplier_payment_credits_return_fk',
      columns: [t.tenantId, t.returnId],
      foreignColumns: [purchaseReturns.tenantId, purchaseReturns.id],
    }),
    check('supplier_payment_credits_amount_check', sql`${t.amount} > 0`),
  ],
);

// Species knowledge (Milestone 6a, ADR-028) --------------------------------------------------------
// Global: no tenant_id. Platform knowledge staff edit the working copy; tenants read only published
// versions (knowledge_versions). Every fact with a value needs a citation before it is published.

const SPECIES_GROUP_SQL = sql.raw(
  `('freshwater_fish','brackish_fish','marine_fish','shrimp','snail','crab','other_invertebrate','aquatic_plant','coral','other')`,
);
const WATER_TYPE_SQL = sql.raw(`('freshwater','brackish','marine')`);

export const knowledgeSources = pgTable('knowledge_sources', {
  id: id(),
  title: text('title').notNull(),
  publisher: text('publisher'),
  url: text('url'),
  licence: text('licence'),
  notes: text('notes'),
  createdBy: userRef('created_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const species = pgTable(
  'species',
  {
    id: id(),
    scientificName: text('scientific_name').notNull(),
    commonNames: text('common_names')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    speciesGroup: text('species_group').notNull(),
    orderName: text('order_name'),
    family: text('family'),
    waterType: text('water_type'),
    temperatureMin: numeric('temperature_min', { precision: 4, scale: 1 }),
    temperatureMax: numeric('temperature_max', { precision: 4, scale: 1 }),
    phMin: numeric('ph_min', { precision: 3, scale: 1 }),
    phMax: numeric('ph_max', { precision: 3, scale: 1 }),
    hardnessMin: numeric('hardness_min', { precision: 4, scale: 1 }),
    hardnessMax: numeric('hardness_max', { precision: 4, scale: 1 }),
    salinityMin: numeric('salinity_min', { precision: 5, scale: 3 }),
    salinityMax: numeric('salinity_max', { precision: 5, scale: 3 }),
    diet: text('diet'),
    dietNotes: text('diet_notes'),
    temperament: text('temperament'),
    adultSizeCm: numeric('adult_size_cm', { precision: 6, scale: 1 }),
    minTankLiters: integer('min_tank_liters'),
    careLevel: text('care_level'),
    minGroupSize: integer('min_group_size'),
    reefSafe: boolean('reef_safe'),
    compatibilityNotes: text('compatibility_notes'),
    legalNotes: text('legal_notes'),
    citesAppendix: text('cites_appendix'),
    status: text('status').notNull().default('draft'),
    publishedVersion: integer('published_version'),
    /** The working copy differs from the published version. */
    unpublishedChanges: boolean('unpublished_changes').notNull().default(true),
    createdBy: userRef('created_by'),
    updatedBy: userRef('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('species_scientific_name_key').on(sql`lower(${t.scientificName})`),
    index('species_status_idx').on(t.status, t.speciesGroup),
    check('species_group_check', sql`${t.speciesGroup} in ${SPECIES_GROUP_SQL}`),
    check('species_water_type_check', sql`${t.waterType} is null or ${t.waterType} in ${WATER_TYPE_SQL}`),
    check(
      'species_enums_check',
      sql`(${t.temperament} is null or ${t.temperament} in ('peaceful','semi_aggressive','aggressive'))
        and (${t.careLevel} is null or ${t.careLevel} in ('easy','moderate','difficult','expert'))
        and (${t.diet} is null or ${t.diet} in ('herbivore','omnivore','carnivore','planktivore','detritivore','photosynthetic'))
        and (${t.citesAppendix} is null or ${t.citesAppendix} in ('I','II','III'))`,
    ),
    check(
      'species_ranges_check',
      sql`(${t.temperatureMin} is null) = (${t.temperatureMax} is null) and ${t.temperatureMin} <= ${t.temperatureMax}
        and (${t.phMin} is null) = (${t.phMax} is null) and ${t.phMin} <= ${t.phMax}
        and (${t.hardnessMin} is null) = (${t.hardnessMax} is null) and ${t.hardnessMin} <= ${t.hardnessMax}
        and (${t.salinityMin} is null) = (${t.salinityMax} is null) and ${t.salinityMin} <= ${t.salinityMax}`,
    ),
    check('species_status_check', sql`${t.status} in ('draft','published','archived')`),
    check(
      'species_published_check',
      sql`(${t.status} = 'draft' or ${t.publishedVersion} is not null) and coalesce(${t.publishedVersion}, 1) >= 1`,
    ),
  ],
);

/** The source of one fact of a species. */
export const speciesCitations = pgTable(
  'species_citations',
  {
    speciesId: uuid('species_id')
      .notNull()
      .references(() => species.id, { onDelete: 'cascade' }),
    fact: text('fact').notNull(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => knowledgeSources.id, { onDelete: 'restrict' }),
    note: text('note'),
  },
  (t) => [
    primaryKey({ columns: [t.speciesId, t.fact, t.sourceId] }),
    index('species_citations_source_idx').on(t.sourceId),
    check(
      'species_citations_fact_check',
      sql`${t.fact} in ('taxonomy','water_type','temperature','ph','hardness','salinity','diet','temperament',
        'adult_size','min_tank','care_level','group_size','reef_safe','compatibility','legal')`,
    ),
  ],
);

/** Published snapshots of knowledge records, with their citations. Insert-only. */
export const knowledgeVersions = pgTable(
  'knowledge_versions',
  {
    id: id(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    version: integer('version').notNull(),
    data: jsonb('data').notNull(),
    note: text('note'),
    publishedBy: userRef('published_by'),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('knowledge_versions_key').on(t.entityType, t.entityId, t.version),
    check('knowledge_versions_entity_check', sql`${t.entityType} in ('species','water_profile')`),
    check('knowledge_versions_version_check', sql`${t.version} >= 1`),
  ],
);

// Livestock (Milestone 6a, ADR-004, ADR-027) -------------------------------------------------------
// Head counts are integers; values are integer minor units. A batch's on_hand and value, and its
// positions, are written only by app_post_livestock() (migration 0019), with the insert-only
// livestock_movements ledger.

export const livestockSettings = pgTable(
  'livestock_settings',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    mortalityPolicy: text('mortality_policy').notNull().default('expense'),
    defaultQuarantineDays: integer('default_quarantine_days').notNull().default(14),
    /** Offspring released from breeding start in quarantine (Milestone 7b); default saleable. */
    bredQuarantine: boolean('bred_quarantine').notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('livestock_settings_policy_check', sql`${t.mortalityPolicy} in ('expense','absorb')`),
    check('livestock_settings_days_check', sql`${t.defaultQuarantineDays} between 1 and 180`),
  ],
);

export const quarantinePolicies = pgTable(
  'quarantine_policies',
  {
    tenantId: tenantRef(),
    speciesGroup: text('species_group').notNull(),
    quarantineDays: integer('quarantine_days'),
    waived: boolean('waived').notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.speciesGroup] }),
    check('quarantine_policies_group_check', sql`${t.speciesGroup} in ${SPECIES_GROUP_SQL}`),
    check(
      'quarantine_policies_days_check',
      sql`${t.quarantineDays} is null or ${t.quarantineDays} between 1 and 180`,
    ),
  ],
);

export const tanks = pgTable(
  'tanks',
  {
    id: id(),
    tenantId: tenantRef(),
    warehouseId: uuid('warehouse_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    purpose: text('purpose').notNull().default('display'),
    waterType: text('water_type').notNull(),
    volumeLiters: numeric('volume_liters', { precision: 10, scale: 1 }),
    lengthCm: numeric('length_cm', { precision: 7, scale: 1 }),
    widthCm: numeric('width_cm', { precision: 7, scale: 1 }),
    heightCm: numeric('height_cm', { precision: 7, scale: 1 }),
    systemGroup: text('system_group'),
    /** The aquarium-type profile that narrows the tank's safe ranges (Milestone 7a). */
    profileId: uuid('profile_id').references(() => waterProfiles.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('active'),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('tanks_tenant_id_key').on(t.tenantId, t.id),
    unique('tanks_tenant_code_key').on(t.tenantId, t.code),
    index('tanks_warehouse_idx').on(t.tenantId, t.warehouseId),
    foreignKey({
      name: 'tanks_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    check(
      'tanks_purpose_check',
      sql`${t.purpose} in ('display','quarantine','holding','hospital','breeding','grow_out','other')`,
    ),
    check('tanks_water_type_check', sql`${t.waterType} in ${WATER_TYPE_SQL}`),
    check('tanks_status_check', sql`${t.status} in ('active','retired')`),
  ],
);

export const speciesListings = pgTable(
  'species_listings',
  {
    id: id(),
    tenantId: tenantRef(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    speciesId: uuid('species_id').references(() => species.id, { onDelete: 'restrict' }),
    scientificName: text('scientific_name'),
    speciesGroup: text('species_group').notNull(),
    sizeGrade: text('size_grade'),
    price: money('price').notNull(),
    taxClass: text('tax_class').notNull().default('vat'),
    individualTracking: boolean('individual_tracking').notNull().default(false),
    description: text('description'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('species_listings_tenant_id_key').on(t.tenantId, t.id),
    unique('species_listings_tenant_code_key').on(t.tenantId, t.code),
    index('species_listings_species_idx').on(t.tenantId, t.speciesId),
    check('species_listings_group_check', sql`${t.speciesGroup} in ${SPECIES_GROUP_SQL}`),
    check('species_listings_name_check', sql`${t.speciesId} is null or ${t.scientificName} is null`),
    check('species_listings_price_check', sql`${t.price} >= 0`),
    check('species_listings_tax_check', sql`${t.taxClass} in ('vat','vat_exempt','zero_rated')`),
    check('species_listings_status_check', sql`${t.status} in ('active','archived')`),
  ],
);

/**
 * Catalog pictures of a species listing (what the storefront and the admin show). Files live in object
 * storage under `tenants/{tenant_id}/listings/`; this row is the index. A batch's own photograph history
 * is `livestock_photos`.
 */
export const speciesListingImages = pgTable(
  'species_listing_images',
  {
    id: id(),
    tenantId: tenantRef(),
    listingId: uuid('listing_id').notNull(),
    storageKey: text('storage_key').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    unique('species_listing_images_tenant_id_key').on(t.tenantId, t.id),
    unique('species_listing_images_storage_key').on(t.storageKey),
    index('species_listing_images_listing_idx').on(t.tenantId, t.listingId, t.sortOrder),
    foreignKey({
      name: 'species_listing_images_listing_fk',
      columns: [t.tenantId, t.listingId],
      foreignColumns: [speciesListings.tenantId, speciesListings.id],
    }).onDelete('cascade'),
    check('species_listing_images_type_check', sql`${t.contentType} in ('image/jpeg', 'image/png', 'image/webp')`),
    check('species_listing_images_size_check', sql`${t.sizeBytes} > 0`),
    check(
      'species_listing_images_key_check',
      sql`${t.storageKey} like 'tenants/' || ${t.tenantId}::text || '/listings/%'`,
    ),
  ],
);

export const livestockBatches = pgTable(
  'livestock_batches',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    listingId: uuid('listing_id').notNull(),
    speciesId: uuid('species_id').references(() => species.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id').notNull(),
    origin: text('origin').notNull(),
    supplierId: uuid('supplier_id'),
    sourceNote: text('source_note'),
    acquiredOn: date('acquired_on').notNull(),
    quantityReceived: integer('quantity_received').notNull(),
    acquisitionCost: money('acquisition_cost').notNull(),
    onHand: integer('on_hand').notNull().default(0),
    value: money('value').notNull().default(0),
    status: text('status').notNull(),
    quarantineUntil: date('quarantine_until'),
    notes: text('notes'),
    /** Set aside as broodstock from this batch (Milestone 7b). */
    sourceBatchId: uuid('source_batch_id'),
    /** Released from this fry batch (origin bred, Milestone 7b). */
    sourceFryBatchId: uuid('source_fry_batch_id'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('livestock_batches_tenant_id_key').on(t.tenantId, t.id),
    index('livestock_batches_fry_idx').on(t.tenantId, t.sourceFryBatchId),
    foreignKey({
      name: 'livestock_batches_source_batch_fk',
      columns: [t.tenantId, t.sourceBatchId],
      foreignColumns: [t.tenantId, t.id],
    }),
    foreignKey({
      name: 'livestock_batches_source_fry_fk',
      columns: [t.tenantId, t.sourceFryBatchId],
      foreignColumns: [fryBatches.tenantId, fryBatches.id],
    }),
    check('livestock_batches_bred_check', sql`${t.sourceFryBatchId} is null or ${t.origin} = 'bred'`),
    unique('livestock_batches_number_key').on(t.tenantId, t.number),
    index('livestock_batches_listing_idx').on(t.tenantId, t.listingId, t.status),
    index('livestock_batches_warehouse_idx').on(t.tenantId, t.warehouseId, t.id),
    foreignKey({
      name: 'livestock_batches_listing_fk',
      columns: [t.tenantId, t.listingId],
      foreignColumns: [speciesListings.tenantId, speciesListings.id],
    }),
    foreignKey({
      name: 'livestock_batches_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    foreignKey({
      name: 'livestock_batches_supplier_fk',
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [suppliers.tenantId, suppliers.id],
    }),
    check(
      'livestock_batches_origin_check',
      sql`${t.origin} in ('opening','purchase','return','bred','other')`,
    ),
    check(
      'livestock_batches_status_check',
      sql`${t.status} in ('quarantine','saleable','on_hold','sick','broodstock','depleted')
        and (${t.status} <> 'quarantine' or ${t.quarantineUntil} is not null)`,
    ),
    check(
      'livestock_batches_amounts_check',
      sql`${t.quantityReceived} > 0 and ${t.acquisitionCost} >= 0 and ${t.onHand} >= 0
        and ${t.value} >= 0 and (${t.onHand} > 0 or ${t.value} = 0)`,
    ),
  ],
);

/** Where a batch's animals are: per tank, or without a tank. A cache of the ledger. */
export const livestockPositions = pgTable(
  'livestock_positions',
  {
    id: id(),
    tenantId: tenantRef(),
    batchId: uuid('batch_id').notNull(),
    tankId: uuid('tank_id'),
    onHand: integer('on_hand').notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('livestock_positions_key').on(t.batchId, t.tankId).nullsNotDistinct(),
    index('livestock_positions_tank_idx').on(t.tenantId, t.tankId),
    foreignKey({
      name: 'livestock_positions_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'livestock_positions_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('livestock_positions_on_hand_check', sql`${t.onHand} >= 0`),
  ],
);

/** Individual animals of individually tracked listings (spec §3.3). */
export const livestockItems = pgTable(
  'livestock_items',
  {
    id: id(),
    tenantId: tenantRef(),
    batchId: uuid('batch_id').notNull(),
    tag: text('tag').notNull(),
    name: text('name'),
    sex: text('sex').notNull().default('unknown'),
    hatchedOn: date('hatched_on'),
    sireId: uuid('sire_id'),
    damId: uuid('dam_id'),
    tankId: uuid('tank_id'),
    status: text('status').notNull().default('alive'),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('livestock_items_tenant_id_key').on(t.tenantId, t.id),
    unique('livestock_items_tenant_tag_key').on(t.tenantId, t.tag),
    index('livestock_items_batch_idx').on(t.tenantId, t.batchId),
    foreignKey({
      name: 'livestock_items_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'livestock_items_sire_fk',
      columns: [t.tenantId, t.sireId],
      foreignColumns: [t.tenantId, t.id],
    }),
    foreignKey({
      name: 'livestock_items_dam_fk',
      columns: [t.tenantId, t.damId],
      foreignColumns: [t.tenantId, t.id],
    }),
    foreignKey({
      name: 'livestock_items_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('livestock_items_sex_check', sql`${t.sex} in ('male','female','unknown')`),
    check('livestock_items_status_check', sql`${t.status} in ('alive','dead','sold')`),
    check(
      'livestock_items_parents_check',
      sql`${t.sireId} is distinct from ${t.id} and ${t.damId} is distinct from ${t.id}
        and (${t.sireId} is null or ${t.sireId} is distinct from ${t.damId})`,
    ),
  ],
);

/** The livestock ledger. Insert-only; a mistake is corrected by a reversing movement. */
export const livestockMovements = pgTable(
  'livestock_movements',
  {
    id: id(),
    tenantId: tenantRef(),
    batchId: uuid('batch_id').notNull(),
    tankId: uuid('tank_id'),
    itemId: uuid('item_id'),
    type: text('type').notNull(),
    quantity: integer('quantity').notNull(),
    value: money('value').notNull(),
    unitCost: money('unit_cost').notNull(),
    onHandAfter: integer('on_hand_after').notNull(),
    valueAfter: money('value_after').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceLineId: uuid('source_line_id'),
    actorUserId: userRef('actor_user_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('livestock_movements_batch_idx').on(t.tenantId, t.batchId, t.id),
    index('livestock_movements_source_idx').on(t.tenantId, t.sourceId),
    foreignKey({
      name: 'livestock_movements_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'livestock_movements_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'livestock_movements_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [livestockItems.tenantId, livestockItems.id],
    }),
    check(
      'livestock_movements_type_check',
      sql`${t.type} in ('opening','mortality','mortality_void','receipt','sale','sale_void','transfer_out',
        'transfer_in','write_down','return_in','treatment_cost','broodstock_out','broodstock_in','bred_in')`,
    ),
    check(
      'livestock_movements_source_check',
      sql`${t.sourceType} in ('livestock_batch','livestock_mortality','goods_receipt','sale','sale_return',
        'pos_exception','livestock_transfer','livestock_write_down','livestock_treatment','broodstock_assignment',
        'fry_release')`,
    ),
    check(
      'livestock_movements_sign_check',
      sql`((${t.type} = 'write_down' and ${t.quantity} = 0 and ${t.value} < 0)
          or (${t.type} = 'treatment_cost' and ${t.quantity} = 0 and ${t.value} > 0)
          or (${t.type} not in ('write_down','treatment_cost') and ${t.quantity} <> 0 and (${t.value} = 0 or sign(${t.value}) = sign(${t.quantity}))))
        and (${t.type} not in ('opening','mortality_void','receipt','sale_void','transfer_in','return_in','broodstock_in','bred_in') or ${t.quantity} > 0)
        and (${t.type} not in ('mortality','sale','transfer_out','broodstock_out') or ${t.quantity} < 0)
        and ${t.unitCost} >= 0 and ${t.onHandAfter} >= 0 and ${t.valueAfter} >= 0`,
    ),
  ],
);

/** Spec §3.3 mortality records. Insert-only, except that a record can be voided once. */
export const livestockMortalities = pgTable(
  'livestock_mortalities',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    batchId: uuid('batch_id').notNull(),
    tankId: uuid('tank_id'),
    itemId: uuid('item_id'),
    quantity: integer('quantity').notNull(),
    occurredOn: date('occurred_on').notNull(),
    cause: text('cause').notNull(),
    observations: text('observations'),
    /** The tenant's policy when it was recorded (D-5). */
    policy: text('policy').notNull(),
    recordedBy: userRef('recorded_by'),
    createdAt: createdAt(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    voidReason: text('void_reason'),
  },
  (t) => [
    unique('livestock_mortalities_tenant_id_key').on(t.tenantId, t.id),
    unique('livestock_mortalities_number_key').on(t.tenantId, t.number),
    index('livestock_mortalities_batch_idx').on(t.tenantId, t.batchId),
    index('livestock_mortalities_date_idx').on(t.tenantId, t.occurredOn),
    foreignKey({
      name: 'livestock_mortalities_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'livestock_mortalities_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'livestock_mortalities_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [livestockItems.tenantId, livestockItems.id],
    }),
    check('livestock_mortalities_quantity_check', sql`${t.quantity} > 0`),
    check(
      'livestock_mortalities_cause_check',
      sql`${t.cause} in ('unknown','disease','parasites','water_quality','transport_stress','aggression','jumped_out','old_age','handling','other')`,
    ),
    check('livestock_mortalities_policy_check', sql`${t.policy} in ('expense','absorb')`),
    check('livestock_mortalities_void_check', sql`(${t.voidedAt} is null) = (${t.voidReason} is null)`),
  ],
);

/** Every status change of a batch, with who and why (quarantine release is auditable). Insert-only. */
export const livestockStatusEvents = pgTable(
  'livestock_status_events',
  {
    id: id(),
    tenantId: tenantRef(),
    batchId: uuid('batch_id').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    reason: text('reason'),
    earlyRelease: boolean('early_release').notNull().default(false),
    quarantineUntil: date('quarantine_until'),
    actorUserId: userRef('actor_user_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('livestock_status_events_batch_idx').on(t.tenantId, t.batchId, t.id),
    foreignKey({
      name: 'livestock_status_events_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    check(
      'livestock_status_events_status_check',
      sql`${t.toStatus} in ('quarantine','saleable','on_hold','sick','broodstock','depleted')
        and (${t.fromStatus} is null or ${t.fromStatus} in ('quarantine','saleable','on_hold','sick','broodstock','depleted'))`,
    ),
  ],
);

/** Moves heads of a batch between tanks of its warehouse (Milestone 6b). Insert-only. */
export const livestockTransfers = pgTable(
  'livestock_transfers',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    batchId: uuid('batch_id').notNull(),
    fromTankId: uuid('from_tank_id'),
    toTankId: uuid('to_tank_id'),
    itemId: uuid('item_id'),
    quantity: integer('quantity').notNull(),
    note: text('note'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('livestock_transfers_tenant_id_key').on(t.tenantId, t.id),
    unique('livestock_transfers_number_key').on(t.tenantId, t.number),
    index('livestock_transfers_batch_idx').on(t.tenantId, t.batchId, t.id),
    foreignKey({
      name: 'livestock_transfers_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'livestock_transfers_from_tank_fk',
      columns: [t.tenantId, t.fromTankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'livestock_transfers_to_tank_fk',
      columns: [t.tenantId, t.toTankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'livestock_transfers_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [livestockItems.tenantId, livestockItems.id],
    }),
    check(
      'livestock_transfers_check',
      sql`${t.quantity} > 0 and ${t.fromTankId} is distinct from ${t.toTankId}`,
    ),
  ],
);

/** Lowers a batch's carrying value without removing animals (Milestone 6b). Insert-only. */
export const livestockWriteDowns = pgTable(
  'livestock_write_downs',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    batchId: uuid('batch_id').notNull(),
    amount: money('amount').notNull(),
    reason: text('reason').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('livestock_write_downs_tenant_id_key').on(t.tenantId, t.id),
    unique('livestock_write_downs_number_key').on(t.tenantId, t.number),
    index('livestock_write_downs_batch_idx').on(t.tenantId, t.batchId, t.id),
    foreignKey({
      name: 'livestock_write_downs_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    check('livestock_write_downs_amount_check', sql`${t.amount} > 0`),
  ],
);

// Aquatic care (Milestone 7a) ------------------------------------------------------------------------
// Water tests are judged against a tank's effective ranges: stocked species, the tank's aquarium-type
// profile (platform knowledge, published with a source per range) and the shop's overrides. Health
// observations, treatments and doses; a dose from stock posts through both ledgers (ADR-004, ADR-027).

const WATER_PARAMETER_SQL = sql.raw(
  `('temperature','ph','ammonia','nitrite','nitrate','gh','kh','salinity','dissolved_oxygen','phosphate','conductivity')`,
);
const reading = (name: string) => numeric(name, { precision: 12, scale: 3 });

/** Aquarium-type reference profiles: global knowledge, curated like species (ADR-028). */
export const waterProfiles = pgTable(
  'water_profiles',
  {
    id: id(),
    name: text('name').notNull(),
    waterType: text('water_type').notNull(),
    description: text('description'),
    /** The working copy's ranges: [{ parameter, min, max }]. Businesses read published versions. */
    ranges: jsonb('ranges')
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: text('status').notNull().default('draft'),
    publishedVersion: integer('published_version'),
    unpublishedChanges: boolean('unpublished_changes').notNull().default(true),
    createdBy: userRef('created_by'),
    updatedBy: userRef('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('water_profiles_name_key').on(sql`lower(${t.name})`),
    check('water_profiles_water_type_check', sql`${t.waterType} in ${WATER_TYPE_SQL}`),
    check('water_profiles_status_check', sql`${t.status} in ('draft','published','archived')`),
    check(
      'water_profiles_published_check',
      sql`(${t.status} = 'draft' or ${t.publishedVersion} is not null) and coalesce(${t.publishedVersion}, 1) >= 1`,
    ),
    check('water_profiles_ranges_check', sql`jsonb_typeof(${t.ranges}) = 'array'`),
  ],
);

/** The source of one range of a profile. */
export const waterProfileCitations = pgTable(
  'water_profile_citations',
  {
    profileId: uuid('profile_id')
      .notNull()
      .references(() => waterProfiles.id, { onDelete: 'cascade' }),
    parameter: text('parameter').notNull(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => knowledgeSources.id, { onDelete: 'restrict' }),
    note: text('note'),
  },
  (t) => [
    primaryKey({ columns: [t.profileId, t.parameter, t.sourceId] }),
    index('water_profile_citations_source_idx').on(t.sourceId),
    check('water_profile_citations_parameter_check', sql`${t.parameter} in ${WATER_PARAMETER_SQL}`),
  ],
);

/** A shop's own safe range for one parameter of one tank; it replaces the knowledge ranges. */
export const tankParameterRanges = pgTable(
  'tank_parameter_ranges',
  {
    tenantId: tenantRef(),
    tankId: uuid('tank_id').notNull(),
    parameter: text('parameter').notNull(),
    minValue: reading('min_value').notNull(),
    maxValue: reading('max_value').notNull(),
    note: text('note'),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.tankId, t.parameter] }),
    foreignKey({
      name: 'tank_parameter_ranges_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('tank_parameter_ranges_parameter_check', sql`${t.parameter} in ${WATER_PARAMETER_SQL}`),
    check('tank_parameter_ranges_check', sql`${t.minValue} <= ${t.maxValue}`),
  ],
);

export const tankMaintenanceSchedules = pgTable(
  'tank_maintenance_schedules',
  {
    id: id(),
    tenantId: tenantRef(),
    tankId: uuid('tank_id').notNull(),
    task: text('task').notNull(),
    title: text('title').notNull(),
    intervalDays: integer('interval_days').notNull(),
    nextDueOn: date('next_due_on').notNull(),
    lastDoneOn: date('last_done_on'),
    active: boolean('active').notNull().default(true),
    notes: text('notes'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('tank_maintenance_schedules_tenant_id_key').on(t.tenantId, t.id),
    index('tank_maintenance_schedules_due_idx').on(t.tenantId, t.active, t.nextDueOn),
    index('tank_maintenance_schedules_tank_idx').on(t.tenantId, t.tankId),
    foreignKey({
      name: 'tank_maintenance_schedules_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check(
      'tank_maintenance_schedules_task_check',
      sql`${t.task} in ('water_change','filter_clean','glass_clean','gravel_vacuum','equipment_check','water_test','dosing','plant_trim','feeding','other')`,
    ),
    check('tank_maintenance_schedules_interval_check', sql`${t.intervalDays} between 1 and 365`),
  ],
);

/** Work done on a tank. Insert-only, except that an entry can be voided once. */
export const tankMaintenanceLogs = pgTable(
  'tank_maintenance_logs',
  {
    id: id(),
    tenantId: tenantRef(),
    tankId: uuid('tank_id').notNull(),
    scheduleId: uuid('schedule_id'),
    task: text('task').notNull(),
    performedAt: timestamp('performed_at', { withTimezone: true }).notNull(),
    waterChangePercent: integer('water_change_percent'),
    notes: text('notes'),
    performedBy: userRef('performed_by'),
    /** The schedule's due date before this entry moved it, so a void can put it back. */
    previousDueOn: date('previous_due_on'),
    previousDoneOn: date('previous_done_on'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    voidReason: text('void_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('tank_maintenance_logs_tenant_id_key').on(t.tenantId, t.id),
    index('tank_maintenance_logs_tank_idx').on(t.tenantId, t.tankId, t.performedAt),
    index('tank_maintenance_logs_schedule_idx').on(t.tenantId, t.scheduleId),
    foreignKey({
      name: 'tank_maintenance_logs_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'tank_maintenance_logs_schedule_fk',
      columns: [t.tenantId, t.scheduleId],
      foreignColumns: [tankMaintenanceSchedules.tenantId, tankMaintenanceSchedules.id],
    }),
    check(
      'tank_maintenance_logs_task_check',
      sql`${t.task} in ('water_change','filter_clean','glass_clean','gravel_vacuum','equipment_check','water_test','dosing','plant_trim','feeding','other')`,
    ),
    check(
      'tank_maintenance_logs_percent_check',
      sql`${t.waterChangePercent} is null or (${t.task} = 'water_change' and ${t.waterChangePercent} between 1 and 100)`,
    ),
    check('tank_maintenance_logs_void_check', sql`(${t.voidedAt} is null) = (${t.voidReason} is null)`),
  ],
);

/** One water test of a tank: several parameters measured together. Voidable once. */
export const waterTests = pgTable(
  'water_tests',
  {
    id: id(),
    tenantId: tenantRef(),
    tankId: uuid('tank_id').notNull(),
    measuredAt: timestamp('measured_at', { withTimezone: true }).notNull(),
    method: text('method').notNull(),
    source: text('source').notNull().default('manual'),
    maintenanceId: uuid('maintenance_id'),
    notes: text('notes'),
    recordedBy: userRef('recorded_by'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    voidReason: text('void_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('water_tests_tenant_id_key').on(t.tenantId, t.id),
    index('water_tests_tank_idx').on(t.tenantId, t.tankId, t.measuredAt),
    foreignKey({
      name: 'water_tests_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'water_tests_maintenance_fk',
      columns: [t.tenantId, t.maintenanceId],
      foreignColumns: [tankMaintenanceLogs.tenantId, tankMaintenanceLogs.id],
    }),
    check('water_tests_method_check', sql`${t.method} in ('test_strip','liquid_kit','meter','sensor','lab')`),
    check(
      'water_tests_source_check',
      sql`${t.source} in ('manual','maintenance') and ((${t.source} = 'maintenance') = (${t.maintenanceId} is not null))`,
    ),
    check('water_tests_void_check', sql`(${t.voidedAt} is null) = (${t.voidReason} is null)`),
  ],
);

/** The values of a water test, with the range they were judged against. Insert-only. */
export const waterReadings = pgTable(
  'water_readings',
  {
    id: id(),
    tenantId: tenantRef(),
    testId: uuid('test_id').notNull(),
    tankId: uuid('tank_id').notNull(),
    parameter: text('parameter').notNull(),
    value: reading('value').notNull(),
    rangeMin: reading('range_min'),
    rangeMax: reading('range_max'),
    evaluation: text('evaluation').notNull(),
    measuredAt: timestamp('measured_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('water_readings_tenant_id_key').on(t.tenantId, t.id),
    unique('water_readings_test_parameter_key').on(t.testId, t.parameter),
    index('water_readings_tank_idx').on(t.tenantId, t.tankId, t.parameter, t.measuredAt),
    foreignKey({
      name: 'water_readings_test_fk',
      columns: [t.tenantId, t.testId],
      foreignColumns: [waterTests.tenantId, waterTests.id],
    }),
    foreignKey({
      name: 'water_readings_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('water_readings_parameter_check', sql`${t.parameter} in ${WATER_PARAMETER_SQL}`),
    check(
      'water_readings_evaluation_check',
      sql`${t.evaluation} in ('in_range','low','high','no_reference')`,
    ),
    check(
      'water_readings_range_check',
      sql`(${t.rangeMin} is null) = (${t.rangeMax} is null) and ${t.rangeMin} <= ${t.rangeMax}
        and ((${t.evaluation} = 'no_reference') = (${t.rangeMin} is null))`,
    ),
  ],
);

/** What a person saw on a batch (spec §3.5 health assessments, symptom records). Insert-only. */
export const healthObservations = pgTable(
  'health_observations',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    batchId: uuid('batch_id').notNull(),
    tankId: uuid('tank_id'),
    itemId: uuid('item_id'),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
    symptoms: text('symptoms').array().notNull(),
    severity: text('severity').notNull(),
    affectedCount: integer('affected_count'),
    notes: text('notes'),
    recordedBy: userRef('recorded_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('health_observations_tenant_id_key').on(t.tenantId, t.id),
    unique('health_observations_number_key').on(t.tenantId, t.number),
    index('health_observations_batch_idx').on(t.tenantId, t.batchId, t.id),
    foreignKey({
      name: 'health_observations_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'health_observations_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'health_observations_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [livestockItems.tenantId, livestockItems.id],
    }),
    check('health_observations_severity_check', sql`${t.severity} in ('mild','moderate','severe')`),
    check(
      'health_observations_symptoms_check',
      sql`${t.symptoms} <@ array['white_spots','fin_damage','clamped_fins','lethargy','not_eating','gasping',
        'rapid_breathing','erratic_swimming','flashing','bloating','cloudy_eyes','swollen_eyes','ulcers','discolouration',
        'cotton_growth','wasting','buoyancy','excess_mucus','other']::text[]
        and (cardinality(${t.symptoms}) > 0 or ${t.notes} is not null)`,
    ),
    check('health_observations_count_check', sql`${t.affectedCount} is null or ${t.affectedCount} > 0`),
  ],
);

/** A course of treatment for one or more batches (spec §3.5 treatment and medication records). */
export const livestockTreatments = pgTable(
  'livestock_treatments',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    /** Set when a whole tank was treated. */
    tankId: uuid('tank_id'),
    reason: text('reason').notNull(),
    observationId: uuid('observation_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    startedBy: userRef('started_by'),
    status: text('status').notNull().default('active'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: userRef('closed_by'),
    outcome: text('outcome'),
    closingNotes: text('closing_notes'),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('livestock_treatments_tenant_id_key').on(t.tenantId, t.id),
    unique('livestock_treatments_number_key').on(t.tenantId, t.number),
    index('livestock_treatments_status_idx').on(t.tenantId, t.status, t.id),
    foreignKey({
      name: 'livestock_treatments_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    foreignKey({
      name: 'livestock_treatments_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'livestock_treatments_observation_fk',
      columns: [t.tenantId, t.observationId],
      foreignColumns: [healthObservations.tenantId, healthObservations.id],
    }),
    check(
      'livestock_treatments_status_check',
      sql`(${t.status} = 'active' and ${t.closedAt} is null and ${t.outcome} is null)
        or (${t.status} = 'closed' and ${t.closedAt} is not null
            and ${t.outcome} in ('recovered','improved','no_change','worsened','died','stopped'))`,
    ),
  ],
);

/** The batches a treatment covers, as they were when it started. Insert-only. */
export const treatmentBatches = pgTable(
  'treatment_batches',
  {
    tenantId: tenantRef(),
    treatmentId: uuid('treatment_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    headsAtStart: integer('heads_at_start').notNull(),
    previousStatus: text('previous_status').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.treatmentId, t.batchId] }),
    index('treatment_batches_batch_idx').on(t.tenantId, t.batchId),
    foreignKey({
      name: 'treatment_batches_treatment_fk',
      columns: [t.tenantId, t.treatmentId],
      foreignColumns: [livestockTreatments.tenantId, livestockTreatments.id],
    }),
    foreignKey({
      name: 'treatment_batches_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    check(
      'treatment_batches_check',
      sql`${t.headsAtStart} > 0 and ${t.previousStatus} in ('quarantine','saleable','on_hold','sick','broodstock')`,
    ),
  ],
);

/** What was given, and when. A dose from stock carries the cost the ledgers posted. Insert-only. */
export const treatmentDoses = pgTable(
  'treatment_doses',
  {
    id: id(),
    tenantId: tenantRef(),
    treatmentId: uuid('treatment_id').notNull(),
    givenAt: timestamp('given_at', { withTimezone: true }).notNull(),
    medication: text('medication').notNull(),
    amount: text('amount'),
    variantId: uuid('variant_id'),
    quantity: qty('quantity'),
    cost: money('cost').notNull().default(0),
    notes: text('notes'),
    recordedBy: userRef('recorded_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('treatment_doses_tenant_id_key').on(t.tenantId, t.id),
    index('treatment_doses_treatment_idx').on(t.tenantId, t.treatmentId, t.id),
    foreignKey({
      name: 'treatment_doses_treatment_fk',
      columns: [t.tenantId, t.treatmentId],
      foreignColumns: [livestockTreatments.tenantId, livestockTreatments.id],
    }),
    foreignKey({
      name: 'treatment_doses_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    check(
      'treatment_doses_stock_check',
      sql`((${t.variantId} is null) = (${t.quantity} is null)) and (${t.quantity} is null or ${t.quantity} > 0)
        and ${t.cost} >= 0 and (${t.variantId} is not null or ${t.cost} = 0)`,
    ),
  ],
);

// Breeding and nursery (Milestone 7b, ADR-031) -------------------------------------------------------

/** Part of a batch set aside as a new broodstock batch. Insert-only; the ledger moves the heads. */
export const broodstockAssignments = pgTable(
  'broodstock_assignments',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    fromBatchId: uuid('from_batch_id').notNull(),
    toBatchId: uuid('to_batch_id').notNull(),
    fromTankId: uuid('from_tank_id'),
    toTankId: uuid('to_tank_id'),
    quantity: integer('quantity').notNull(),
    /** Tracked listings: the animals moved. */
    itemIds: uuid('item_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    reason: text('reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('broodstock_assignments_tenant_id_key').on(t.tenantId, t.id),
    unique('broodstock_assignments_number_key').on(t.tenantId, t.number),
    unique('broodstock_assignments_to_key').on(t.tenantId, t.toBatchId),
    foreignKey({
      name: 'broodstock_assignments_from_fk',
      columns: [t.tenantId, t.fromBatchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'broodstock_assignments_to_fk',
      columns: [t.tenantId, t.toBatchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'broodstock_assignments_from_tank_fk',
      columns: [t.tenantId, t.fromTankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'broodstock_assignments_to_tank_fk',
      columns: [t.tenantId, t.toTankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check(
      'broodstock_assignments_check',
      sql`${t.quantity} > 0 and ${t.fromBatchId} <> ${t.toBatchId}
        and (cardinality(${t.itemIds}) = 0 or cardinality(${t.itemIds}) = ${t.quantity})`,
    ),
  ],
);

/** A breeding pair or spawning group (spec §3.6). */
export const breedingPairs = pgTable(
  'breeding_pairs',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    name: text('name'),
    kind: text('kind').notNull(),
    /** The listing offspring are released as by default. */
    listingId: uuid('listing_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    tankId: uuid('tank_id'),
    status: text('status').notNull().default('active'),
    notes: text('notes'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    retiredBy: userRef('retired_by'),
    retireReason: text('retire_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('breeding_pairs_tenant_id_key').on(t.tenantId, t.id),
    unique('breeding_pairs_number_key').on(t.tenantId, t.number),
    index('breeding_pairs_status_idx').on(t.tenantId, t.status, t.id),
    foreignKey({
      name: 'breeding_pairs_listing_fk',
      columns: [t.tenantId, t.listingId],
      foreignColumns: [speciesListings.tenantId, speciesListings.id],
    }),
    foreignKey({
      name: 'breeding_pairs_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    foreignKey({
      name: 'breeding_pairs_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('breeding_pairs_kind_check', sql`${t.kind} in ('pair','group')`),
    check(
      'breeding_pairs_status_check',
      sql`(${t.status} = 'active' and ${t.retiredAt} is null) or (${t.status} = 'retired' and ${t.retiredAt} is not null)`,
    ),
  ],
);

/** The parents of a pair, fixed when it is registered. Insert-only. */
export const breedingPairParents = pgTable(
  'breeding_pair_parents',
  {
    id: id(),
    tenantId: tenantRef(),
    pairId: uuid('pair_id').notNull(),
    role: text('role').notNull(),
    batchId: uuid('batch_id').notNull(),
    itemId: uuid('item_id'),
  },
  (t) => [
    unique('breeding_pair_parents_tenant_id_key').on(t.tenantId, t.id),
    index('breeding_pair_parents_pair_idx').on(t.tenantId, t.pairId),
    index('breeding_pair_parents_batch_idx').on(t.tenantId, t.batchId),
    foreignKey({
      name: 'breeding_pair_parents_pair_fk',
      columns: [t.tenantId, t.pairId],
      foreignColumns: [breedingPairs.tenantId, breedingPairs.id],
    }),
    foreignKey({
      name: 'breeding_pair_parents_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'breeding_pair_parents_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [livestockItems.tenantId, livestockItems.id],
    }),
    check('breeding_pair_parents_role_check', sql`${t.role} in ('sire','dam','group')`),
  ],
);

/** A spawn (or a livebearer's drop). Insert-only; its fry batch carries what follows. */
export const breedingEvents = pgTable(
  'breeding_events',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    pairId: uuid('pair_id').notNull(),
    spawnedOn: date('spawned_on').notNull(),
    kind: text('kind').notNull(),
    /** Eggs counted, or fry born alive. */
    count: integer('count').notNull(),
    tankId: uuid('tank_id'),
    notes: text('notes'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('breeding_events_tenant_id_key').on(t.tenantId, t.id),
    unique('breeding_events_number_key').on(t.tenantId, t.number),
    index('breeding_events_pair_idx').on(t.tenantId, t.pairId, t.spawnedOn),
    foreignKey({
      name: 'breeding_events_pair_fk',
      columns: [t.tenantId, t.pairId],
      foreignColumns: [breedingPairs.tenantId, breedingPairs.id],
    }),
    foreignKey({
      name: 'breeding_events_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('breeding_events_check', sql`${t.kind} in ('eggs','live_birth') and ${t.count} > 0`),
  ],
);

/**
 * Eggs and fry of one spawn, in the nursery until released: work in progress, outside the livestock
 * ledger. `count`, `value`, `stage` and `tank_id` change only through fry_batch_entries (a trigger
 * keeps them equal to the entries).
 */
export const fryBatches = pgTable(
  'fry_batches',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    eventId: uuid('event_id').notNull(),
    pairId: uuid('pair_id').notNull(),
    listingId: uuid('listing_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    tankId: uuid('tank_id'),
    stage: text('stage').notNull(),
    count: integer('count').notNull().default(0),
    value: money('value').notNull().default(0),
    status: text('status').notNull().default('active'),
    notes: text('notes'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: userRef('closed_by'),
    closeReason: text('close_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('fry_batches_tenant_id_key').on(t.tenantId, t.id),
    unique('fry_batches_number_key').on(t.tenantId, t.number),
    unique('fry_batches_event_key').on(t.tenantId, t.eventId),
    index('fry_batches_status_idx').on(t.tenantId, t.status, t.id),
    index('fry_batches_pair_idx').on(t.tenantId, t.pairId),
    index('fry_batches_tank_idx').on(t.tenantId, t.tankId),
    foreignKey({
      name: 'fry_batches_event_fk',
      columns: [t.tenantId, t.eventId],
      foreignColumns: [breedingEvents.tenantId, breedingEvents.id],
    }),
    foreignKey({
      name: 'fry_batches_pair_fk',
      columns: [t.tenantId, t.pairId],
      foreignColumns: [breedingPairs.tenantId, breedingPairs.id],
    }),
    foreignKey({
      name: 'fry_batches_listing_fk',
      columns: [t.tenantId, t.listingId],
      foreignColumns: [speciesListings.tenantId, speciesListings.id],
    }),
    foreignKey({
      name: 'fry_batches_warehouse_fk',
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouses.tenantId, warehouses.id],
    }),
    foreignKey({
      name: 'fry_batches_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('fry_batches_stage_check', sql`${t.stage} in ('eggs','fry','juvenile','grow_out')`),
    check(
      'fry_batches_amounts_check',
      sql`${t.count} >= 0 and ${t.value} >= 0
        and ((${t.status} = 'active' and ${t.closedAt} is null)
          or (${t.status} = 'closed' and ${t.closedAt} is not null and ${t.count} = 0 and ${t.value} = 0))`,
    ),
  ],
);

/** The fry batch ledger: heads and cost pool. Insert-only (ADR-004). */
export const fryBatchEntries = pgTable(
  'fry_batch_entries',
  {
    id: id(),
    tenantId: tenantRef(),
    fryBatchId: uuid('fry_batch_id').notNull(),
    type: text('type').notNull(),
    quantity: integer('quantity').notNull(),
    value: money('value').notNull(),
    countAfter: integer('count_after').notNull(),
    valueAfter: money('value_after').notNull(),
    stageAfter: text('stage_after').notNull(),
    /** The batch's tank after the entry (a transfer's destination). */
    tankId: uuid('tank_id'),
    sourceType: text('source_type'),
    sourceId: uuid('source_id'),
    note: text('note'),
    occurredOn: date('occurred_on').notNull(),
    actorUserId: userRef('actor_user_id'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('fry_batch_entries_tenant_id_key').on(t.tenantId, t.id),
    index('fry_batch_entries_batch_idx').on(t.tenantId, t.fryBatchId, t.id),
    index('fry_batch_entries_source_idx').on(t.tenantId, t.sourceType, t.sourceId),
    foreignKey({
      name: 'fry_batch_entries_batch_fk',
      columns: [t.tenantId, t.fryBatchId],
      foreignColumns: [fryBatches.tenantId, fryBatches.id],
    }),
    foreignKey({
      name: 'fry_batch_entries_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check(
      'fry_batch_entries_type_check',
      sql`${t.type} in ('start','hatch','stage','loss','recount','transfer','feed_cost','direct_cost',
        'direct_cost_void','treatment_cost','release','write_off')`,
    ),
    check(
      'fry_batch_entries_sign_check',
      sql`((${t.type} = 'start' and ${t.quantity} > 0 and ${t.value} = 0)
          or (${t.type} = 'hatch' and ${t.quantity} <= 0 and ${t.value} = 0)
          or (${t.type} in ('stage','transfer') and ${t.quantity} = 0 and ${t.value} = 0)
          or (${t.type} = 'loss' and ${t.quantity} < 0 and ${t.value} = 0)
          or (${t.type} = 'recount' and ${t.quantity} <> 0 and ${t.value} = 0)
          or (${t.type} in ('feed_cost','direct_cost','treatment_cost') and ${t.quantity} = 0 and ${t.value} > 0)
          or (${t.type} in ('direct_cost_void','write_off') and ${t.quantity} = 0 and ${t.value} < 0)
          or (${t.type} = 'release' and ${t.quantity} < 0 and ${t.value} <= 0))
        and ${t.countAfter} >= 0 and ${t.valueAfter} >= 0
        and ${t.stageAfter} in ('eggs','fry','juvenile','grow_out')`,
    ),
  ],
);

/** Sample measurements of a fry batch (spec: growth stages). Insert-only. */
export const fryGrowthRecords = pgTable(
  'fry_growth_records',
  {
    id: id(),
    tenantId: tenantRef(),
    fryBatchId: uuid('fry_batch_id').notNull(),
    measuredOn: date('measured_on').notNull(),
    sampleSize: integer('sample_size').notNull(),
    avgLengthMm: numeric('avg_length_mm', { precision: 8, scale: 1 }),
    avgWeightG: numeric('avg_weight_g', { precision: 10, scale: 3 }),
    notes: text('notes'),
    recordedBy: userRef('recorded_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('fry_growth_records_tenant_id_key').on(t.tenantId, t.id),
    index('fry_growth_records_batch_idx').on(t.tenantId, t.fryBatchId, t.measuredOn),
    foreignKey({
      name: 'fry_growth_records_batch_fk',
      columns: [t.tenantId, t.fryBatchId],
      foreignColumns: [fryBatches.tenantId, fryBatches.id],
    }),
    check(
      'fry_growth_records_check',
      sql`${t.sampleSize} > 0 and (${t.avgLengthMm} is not null or ${t.avgWeightG} is not null)
        and coalesce(${t.avgLengthMm}, 1) > 0 and coalesce(${t.avgWeightG}, 1) > 0`,
    ),
  ],
);

/** A feeding; food from stock carries the cost the ledgers posted. Insert-only (cost set once). */
export const fryFeedings = pgTable(
  'fry_feedings',
  {
    id: id(),
    tenantId: tenantRef(),
    fryBatchId: uuid('fry_batch_id').notNull(),
    fedAt: timestamp('fed_at', { withTimezone: true }).notNull(),
    food: text('food').notNull(),
    amount: text('amount'),
    variantId: uuid('variant_id'),
    quantity: qty('quantity'),
    cost: money('cost').notNull().default(0),
    notes: text('notes'),
    recordedBy: userRef('recorded_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('fry_feedings_tenant_id_key').on(t.tenantId, t.id),
    index('fry_feedings_batch_idx').on(t.tenantId, t.fryBatchId, t.id),
    foreignKey({
      name: 'fry_feedings_batch_fk',
      columns: [t.tenantId, t.fryBatchId],
      foreignColumns: [fryBatches.tenantId, fryBatches.id],
    }),
    foreignKey({
      name: 'fry_feedings_variant_fk',
      columns: [t.tenantId, t.variantId],
      foreignColumns: [productVariants.tenantId, productVariants.id],
    }),
    check(
      'fry_feedings_stock_check',
      sql`((${t.variantId} is null) = (${t.quantity} is null)) and (${t.quantity} is null or ${t.quantity} > 0)
        and ${t.cost} >= 0 and (${t.variantId} is not null or ${t.cost} = 0)`,
    ),
  ],
);

/** A direct cost added to a fry batch's pool: paid now, or allocated from an expense account. */
export const fryCosts = pgTable(
  'fry_costs',
  {
    id: id(),
    tenantId: tenantRef(),
    fryBatchId: uuid('fry_batch_id').notNull(),
    incurredOn: date('incurred_on').notNull(),
    description: text('description').notNull(),
    amount: money('amount').notNull(),
    mode: text('mode').notNull(),
    accountId: uuid('account_id').notNull(),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: userRef('voided_by'),
    voidReason: text('void_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('fry_costs_tenant_id_key').on(t.tenantId, t.id),
    index('fry_costs_batch_idx').on(t.tenantId, t.fryBatchId, t.id),
    foreignKey({
      name: 'fry_costs_batch_fk',
      columns: [t.tenantId, t.fryBatchId],
      foreignColumns: [fryBatches.tenantId, fryBatches.id],
    }),
    foreignKey({
      name: 'fry_costs_account_fk',
      columns: [t.tenantId, t.accountId],
      foreignColumns: [glAccounts.tenantId, glAccounts.id],
    }),
    check(
      'fry_costs_check',
      sql`${t.amount} > 0 and ${t.mode} in ('paid','allocated')
        and ((${t.voidedAt} is null) = (${t.voidReason} is null))`,
    ),
  ],
);

/** Offspring released into stock as a new livestock batch (origin bred). Insert-only. */
export const fryReleases = pgTable(
  'fry_releases',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    fryBatchId: uuid('fry_batch_id').notNull(),
    releasedOn: date('released_on').notNull(),
    quantity: integer('quantity').notNull(),
    value: money('value').notNull(),
    listingId: uuid('listing_id').notNull(),
    tankId: uuid('tank_id'),
    batchId: uuid('batch_id').notNull(),
    status: text('status').notNull(),
    notes: text('notes'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('fry_releases_tenant_id_key').on(t.tenantId, t.id),
    unique('fry_releases_number_key').on(t.tenantId, t.number),
    unique('fry_releases_batch_key').on(t.tenantId, t.batchId),
    index('fry_releases_fry_idx').on(t.tenantId, t.fryBatchId),
    foreignKey({
      name: 'fry_releases_fry_fk',
      columns: [t.tenantId, t.fryBatchId],
      foreignColumns: [fryBatches.tenantId, fryBatches.id],
    }),
    foreignKey({
      name: 'fry_releases_listing_fk',
      columns: [t.tenantId, t.listingId],
      foreignColumns: [speciesListings.tenantId, speciesListings.id],
    }),
    foreignKey({
      name: 'fry_releases_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'fry_releases_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    check(
      'fry_releases_check',
      sql`${t.quantity} > 0 and ${t.value} >= 0 and ${t.status} in ('saleable','quarantine')`,
    ),
  ],
);

/** Fry batches a treatment covers, as they were when it started. Insert-only. */
export const treatmentFryBatches = pgTable(
  'treatment_fry_batches',
  {
    tenantId: tenantRef(),
    treatmentId: uuid('treatment_id').notNull(),
    fryBatchId: uuid('fry_batch_id').notNull(),
    countAtStart: integer('count_at_start').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.treatmentId, t.fryBatchId] }),
    index('treatment_fry_batches_fry_idx').on(t.tenantId, t.fryBatchId),
    foreignKey({
      name: 'treatment_fry_batches_treatment_fk',
      columns: [t.tenantId, t.treatmentId],
      foreignColumns: [livestockTreatments.tenantId, livestockTreatments.id],
    }),
    foreignKey({
      name: 'treatment_fry_batches_fry_fk',
      columns: [t.tenantId, t.fryBatchId],
      foreignColumns: [fryBatches.tenantId, fryBatches.id],
    }),
    check('treatment_fry_batches_check', sql`${t.countAtStart} > 0`),
  ],
);

// AI foundation (Milestone 8a, ADR-010, ADR-032) ---------------------------------------------------
// Every model call is recorded in the insert-only ai_requests log with its tokens and cost in
// micro-US-dollars; a tenant's monthly AI credits are the sum of this month's costs. Knowledge
// documents are global (tenant_id null, built from published species knowledge) or a tenant's own.

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/** A tenant's own AI switch. No row: AI is on. */
export const aiSettings = pgTable('ai_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(true),
  updatedBy: userRef('updated_by'),
  updatedAt: updatedAt(),
});

/** Platform switches and model choices per AI feature (keys from AI_FEATURES). No row: defaults. */
export const aiFeatureSettings = pgTable(
  'ai_feature_settings',
  {
    feature: text('feature').primaryKey(),
    enabled: boolean('enabled').notNull().default(true),
    model: text('model'),
    effort: text('effort'),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'ai_feature_settings_effort_check',
      sql`${t.effort} is null or ${t.effort} in ('low','medium','high','xhigh','max')`,
    ),
  ],
);

/** One row per model call (spec §7 ai_requests and ai_model_usage). Insert-only. */
export const aiRequests = pgTable(
  'ai_requests',
  {
    id: id(),
    /** Null for platform work (the global knowledge index, evaluations). */
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    userId: userRef('user_id'),
    feature: text('feature').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    status: text('status').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    images: integer('images').notNull().default(0),
    /** Provider cost in micro-US-dollars. */
    costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    errorCode: text('error_code'),
    promptVersion: text('prompt_version'),
    /** What the request was about, such as a knowledge document. */
    subjectType: text('subject_type'),
    subjectId: uuid('subject_id'),
    /** Who asked: the business's staff, or a customer in the app on the shop's credits (Milestone 10b). */
    channel: text('channel').notNull().default('business'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ai_requests_tenant_id_key').on(t.tenantId, t.id),
    index('ai_requests_tenant_created_idx').on(t.tenantId, t.createdAt),
    index('ai_requests_customer_idx')
      .on(t.tenantId, t.userId, t.createdAt)
      .where(sql`${t.channel} = 'customer_app'`),
    check('ai_requests_channel_check', sql`${t.channel} in ('business','customer_app')`),
    check('ai_requests_status_check', sql`${t.status} in ('succeeded','failed','refused','invalid_output')`),
    check(
      'ai_requests_counts_check',
      sql`${t.inputTokens} >= 0 and ${t.outputTokens} >= 0 and ${t.cacheReadTokens} >= 0
        and ${t.cacheWriteTokens} >= 0 and ${t.images} >= 0 and ${t.costMicros} >= 0 and ${t.latencyMs} >= 0`,
    ),
  ],
);

/** A person's rating of an AI answer (spec §7 ai_feedback). Insert-only, one per person and request. */
export const aiFeedback = pgTable(
  'ai_feedback',
  {
    id: id(),
    tenantId: tenantRef(),
    requestId: uuid('request_id').notNull(),
    userId: userRef('user_id'),
    rating: text('rating').notNull(),
    comment: text('comment'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ai_feedback_tenant_id_key').on(t.tenantId, t.id),
    unique('ai_feedback_one_per_user').on(t.requestId, t.userId),
    foreignKey({
      name: 'ai_feedback_request_fk',
      columns: [t.tenantId, t.requestId],
      foreignColumns: [aiRequests.tenantId, aiRequests.id],
    }),
    check('ai_feedback_rating_check', sql`${t.rating} in ('helpful','not_helpful')`),
  ],
);

/** Actions AI proposes and a person confirms or rejects (ADR-010). */
export const aiProposals = pgTable(
  'ai_proposals',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('pending'),
    summary: text('summary').notNull(),
    rationale: text('rationale'),
    payload: jsonb('payload').notNull(),
    aiRequestId: uuid('ai_request_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: userRef('decided_by'),
    decisionNote: text('decision_note'),
    resultType: text('result_type'),
    resultId: uuid('result_id'),
  },
  (t) => [
    unique('ai_proposals_tenant_id_key').on(t.tenantId, t.id),
    unique('ai_proposals_number_key').on(t.tenantId, t.number),
    index('ai_proposals_status_idx').on(t.tenantId, t.status, t.createdAt),
    foreignKey({
      name: 'ai_proposals_request_fk',
      columns: [t.tenantId, t.aiRequestId],
      foreignColumns: [aiRequests.tenantId, aiRequests.id],
    }),
    check('ai_proposals_kind_check', sql`${t.kind} in ('purchase_order.draft','health_observation.record')`),
    check('ai_proposals_status_check', sql`${t.status} in ('pending','confirmed','rejected','expired')`),
    check(
      'ai_proposals_decision_check',
      sql`(${t.status} = 'pending') = (${t.decidedAt} is null)
        and (${t.status} <> 'confirmed' or ${t.resultId} is not null)`,
    ),
  ],
);

/** Knowledge the retrieval engine searches (spec §7 ai_knowledge_documents). */
export const knowledgeDocuments = pgTable(
  'knowledge_documents',
  {
    id: id(),
    /** Null: global knowledge every business can read. */
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    sourceType: text('source_type').notNull(),
    /** The species a global document was built from. */
    sourceId: uuid('source_id'),
    title: text('title').notNull(),
    kind: text('kind').notNull().default('other'),
    body: text('body').notNull(),
    sourceNote: text('source_note'),
    /** Sources behind a global document's facts: [{ title, url }]. */
    sources: jsonb('sources')
      .notNull()
      .default(sql`'[]'::jsonb`),
    status: text('status').notNull().default('active'),
    version: integer('version').notNull().default(1),
    createdBy: userRef('created_by'),
    updatedBy: userRef('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('knowledge_documents_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('knowledge_documents_source_key')
      .on(t.sourceType, t.sourceId)
      .where(sql`${t.sourceId} is not null`),
    index('knowledge_documents_tenant_idx').on(t.tenantId, t.status),
    check(
      'knowledge_documents_source_check',
      sql`${t.sourceType} in ('species','tenant_document')
      and (${t.sourceType} = 'tenant_document') = (${t.tenantId} is not null)
      and (${t.sourceType} = 'species') = (${t.sourceId} is not null)`,
    ),
    check(
      'knowledge_documents_kind_check',
      sql`${t.kind} in ('care_sheet','policy','procedure','product_info','species','other')`,
    ),
    check('knowledge_documents_status_check', sql`${t.status} in ('active','archived')`),
    check('knowledge_documents_version_check', sql`${t.version} >= 1`),
  ],
);

/** Searchable pieces of a document (spec §7 ai_document_chunks): words and, when embedded, meaning. */
export const knowledgeChunks = pgTable(
  'knowledge_chunks',
  {
    id: id(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => knowledgeDocuments.id, { onDelete: 'cascade' }),
    documentVersion: integer('document_version').notNull(),
    seq: integer('seq').notNull(),
    content: text('content').notNull(),
    search: tsvector('search')
      .notNull()
      .generatedAlwaysAs(sql`to_tsvector('english', content)`),
    embedding: vector('embedding', { dimensions: 1024 }),
    embeddingModel: text('embedding_model'),
    embeddedAt: timestamp('embedded_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('knowledge_chunks_doc_seq_key').on(t.documentId, t.seq),
    unique('knowledge_chunks_tenant_id_key').on(t.tenantId, t.id),
    index('knowledge_chunks_tenant_idx').on(t.tenantId),
    index('knowledge_chunks_search_idx').using('gin', t.search),
    index('knowledge_chunks_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('knowledge_chunks_pending_idx')
      .on(t.createdAt)
      .where(sql`${t.embedding} is null`),
    check('knowledge_chunks_embedding_check', sql`(${t.embedding} is null) = (${t.embeddingModel} is null)`),
  ],
);

/** Evaluation runs (spec §7 ai_evaluations, §17). Platform data, written by the evaluation runner. */
export const aiEvaluations = pgTable(
  'ai_evaluations',
  {
    id: id(),
    suite: text('suite').notNull(),
    feature: text('feature').notNull(),
    model: text('model'),
    cases: integer('cases').notNull(),
    passed: integer('passed').notNull(),
    score: numeric('score', { precision: 6, scale: 4 }).notNull(),
    threshold: numeric('threshold', { precision: 6, scale: 4 }).notNull(),
    ok: boolean('ok').notNull(),
    gitRef: text('git_ref'),
    notes: text('notes'),
    details: jsonb('details')
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    index('ai_evaluations_suite_idx').on(t.suite, t.createdAt),
    check('ai_evaluations_counts_check', sql`${t.passed} between 0 and ${t.cases}`),
  ],
);

/**
 * Fish identifications from photos (Milestone 8b, spec §4.1, ADR-033). Insert-only: the result is
 * the outcome shown at the time, with the published knowledge version it matched.
 */
export const aiIdentifications = pgTable(
  'ai_identifications',
  {
    id: id(),
    tenantId: tenantRef(),
    userId: userRef('user_id'),
    aiRequestId: uuid('ai_request_id').notNull(),
    status: text('status').notNull(),
    topScientificName: text('top_scientific_name'),
    topSpeciesId: uuid('top_species_id').references(() => species.id, { onDelete: 'set null' }),
    topConfidence: numeric('top_confidence', { precision: 4, scale: 3 }),
    candidateCount: integer('candidate_count').notNull(),
    photoCount: integer('photo_count').notNull(),
    origin: text('origin'),
    waterType: text('water_type'),
    tankId: uuid('tank_id'),
    notes: text('notes'),
    promptVersion: text('prompt_version').notNull(),
    result: jsonb('result').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ai_identifications_tenant_id_key').on(t.tenantId, t.id),
    index('ai_identifications_created_idx').on(t.tenantId, t.createdAt),
    index('ai_identifications_user_idx').on(t.tenantId, t.userId, t.createdAt),
    foreignKey({
      name: 'ai_identifications_request_fk',
      columns: [t.tenantId, t.aiRequestId],
      foreignColumns: [aiRequests.tenantId, aiRequests.id],
    }),
    foreignKey({
      name: 'ai_identifications_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('ai_identifications_status_check', sql`${t.status} in ('likely','uncertain','not_identified')`),
    check(
      'ai_identifications_water_check',
      sql`${t.waterType} is null or ${t.waterType} in ('freshwater','brackish','marine')`,
    ),
    check(
      'ai_identifications_counts_check',
      sql`${t.candidateCount} between 0 and 5 and ${t.photoCount} between 1 and 4`,
    ),
  ],
);

/**
 * Photos uploaded for AI features. Re-encoded without metadata before storage; deleted by the
 * worker after the retention period (90 days once used, 24 hours if never used).
 */
export const aiPhotos = pgTable(
  'ai_photos',
  {
    id: id(),
    tenantId: tenantRef(),
    uploadedBy: userRef('uploaded_by'),
    storageKey: text('storage_key').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    sha256: text('sha256').notNull(),
    identificationId: uuid('identification_id'),
    /** The assistant message the photo was sent with (Milestone 9a); no foreign key, since threads are deleted first. */
    messageId: uuid('message_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ai_photos_tenant_id_key').on(t.tenantId, t.id),
    unique('ai_photos_storage_key').on(t.storageKey),
    index('ai_photos_identification_idx').on(t.tenantId, t.identificationId),
    index('ai_photos_message_idx').on(t.tenantId, t.messageId),
    check('ai_photos_one_use_check', sql`${t.identificationId} is null or ${t.messageId} is null`),
    index('ai_photos_due_idx')
      .on(t.expiresAt)
      .where(sql`${t.deletedAt} is null`),
    foreignKey({
      name: 'ai_photos_identification_fk',
      columns: [t.tenantId, t.identificationId],
      foreignColumns: [aiIdentifications.tenantId, aiIdentifications.id],
    }),
    check('ai_photos_type_check', sql`${t.contentType} = 'image/jpeg'`),
    check('ai_photos_size_check', sql`${t.sizeBytes} > 0 and ${t.width} > 0 and ${t.height} > 0`),
    check(
      'ai_photos_key_check',
      sql`${t.storageKey} like 'tenants/' || ${t.tenantId}::text || '/ai-photos/%'`,
    ),
  ],
);

/** A livestock batch's photograph history (spec §3.3). Kept until someone deletes it. */
export const livestockPhotos = pgTable(
  'livestock_photos',
  {
    id: id(),
    tenantId: tenantRef(),
    batchId: uuid('batch_id').notNull(),
    storageKey: text('storage_key').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    caption: text('caption'),
    source: text('source').notNull(),
    identificationId: uuid('identification_id'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('livestock_photos_tenant_id_key').on(t.tenantId, t.id),
    unique('livestock_photos_storage_key').on(t.storageKey),
    index('livestock_photos_batch_idx').on(t.tenantId, t.batchId, t.createdAt),
    foreignKey({
      name: 'livestock_photos_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'livestock_photos_identification_fk',
      columns: [t.tenantId, t.identificationId],
      foreignColumns: [aiIdentifications.tenantId, aiIdentifications.id],
    }),
    check('livestock_photos_type_check', sql`${t.contentType} = 'image/jpeg'`),
    check('livestock_photos_source_check', sql`${t.source} in ('upload','identification')`),
    check(
      'livestock_photos_source_link_check',
      sql`(${t.source} = 'identification') = (${t.identificationId} is not null)`,
    ),
    check('livestock_photos_size_check', sql`${t.sizeBytes} > 0 and ${t.width} > 0 and ${t.height} > 0`),
    check(
      'livestock_photos_key_check',
      sql`${t.storageKey} like 'tenants/' || ${t.tenantId}::text || '/livestock/%'`,
    ),
  ],
);

/**
 * A thread with an assistant: care or health (Milestone 9a, ADR-034), the aquarium consultant or the
 * business assistant (Milestone 9b, ADR-035); spec §7 ai_conversations.
 * Private to the person who started it. Deleted with its messages 180 days after the last message
 * (a trigger keeps `expires_at`), by the worker or earlier by its owner.
 */
export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: id(),
    tenantId: tenantRef(),
    userId: userRef('user_id'),
    assistant: text('assistant').notNull(),
    title: text('title').notNull(),
    tankId: uuid('tank_id'),
    batchId: uuid('batch_id'),
    speciesId: uuid('species_id').references(() => species.id, { onDelete: 'set null' }),
    /** The branch whose prices and stock the consultant uses. */
    branchId: uuid('branch_id'),
    messageCount: integer('message_count').notNull().default(0),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ai_conversations_tenant_id_key').on(t.tenantId, t.id),
    index('ai_conversations_user_idx').on(t.tenantId, t.userId, t.lastMessageAt),
    index('ai_conversations_due_idx').on(t.expiresAt),
    foreignKey({
      name: 'ai_conversations_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'ai_conversations_batch_fk',
      columns: [t.tenantId, t.batchId],
      foreignColumns: [livestockBatches.tenantId, livestockBatches.id],
    }),
    foreignKey({
      name: 'ai_conversations_branch_fk',
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branches.tenantId, branches.id],
    }),
    check(
      'ai_conversations_assistant_check',
      sql`${t.assistant} in ('care','health','consultant','business')`,
    ),
    check(
      'ai_conversations_context_check',
      sql`(${t.assistant} = 'consultant' or ${t.branchId} is null)
        and (${t.assistant} in ('care','health') or (${t.tankId} is null and ${t.batchId} is null))`,
    ),
    check('ai_conversations_count_check', sql`${t.messageCount} between 0 and 40`),
    check('ai_conversations_species_check', sql`${t.assistant} = 'care' or ${t.speciesId} is null`),
  ],
);

/**
 * A question or an answer in an assistant thread. Insert-only; deleted only with its thread. An
 * answer keeps what people saw (`answer`), the numbered sources it could cite, and its request.
 */
export const aiMessages = pgTable(
  'ai_messages',
  {
    id: id(),
    tenantId: tenantRef(),
    conversationId: uuid('conversation_id').notNull(),
    role: text('role').notNull(),
    text: text('text'),
    answer: jsonb('answer'),
    sources: jsonb('sources')
      .notNull()
      .default(sql`'[]'::jsonb`),
    aiRequestId: uuid('ai_request_id'),
    promptVersion: text('prompt_version'),
    proposalId: uuid('proposal_id'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ai_messages_tenant_id_key').on(t.tenantId, t.id),
    index('ai_messages_conversation_idx').on(t.tenantId, t.conversationId, t.createdAt),
    foreignKey({
      name: 'ai_messages_conversation_fk',
      columns: [t.tenantId, t.conversationId],
      foreignColumns: [aiConversations.tenantId, aiConversations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'ai_messages_request_fk',
      columns: [t.tenantId, t.aiRequestId],
      foreignColumns: [aiRequests.tenantId, aiRequests.id],
    }),
    foreignKey({
      name: 'ai_messages_proposal_fk',
      columns: [t.tenantId, t.proposalId],
      foreignColumns: [aiProposals.tenantId, aiProposals.id],
    }),
    check('ai_messages_role_check', sql`${t.role} in ('user','assistant')`),
    check(
      'ai_messages_shape_check',
      sql`(${t.role} = 'user' and ${t.text} is not null and ${t.answer} is null and ${t.aiRequestId} is null)
        or (${t.role} = 'assistant' and ${t.text} is null and ${t.answer} is not null and ${t.aiRequestId} is not null)`,
    ),
  ],
);

// Customer app (Milestone 10a, ADR-036) -----------------------------------------------------------
// Rows a customer owns carry `owner_user_id` and no tenant: owner-only RLS, and a shop reads an
// aquarium only through an active share grant. Child rows repeat the owner and reference
// `(aquarium_id, owner_user_id)`, so a row can never sit under someone else's aquarium.

const ownerRef = () =>
  uuid('owner_user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });
const dim = (name: string) => numeric(name, { precision: 7, scale: 1 });

export const customerAquariums = pgTable(
  'customer_aquariums',
  {
    id: id(),
    ownerUserId: ownerRef(),
    name: text('name').notNull(),
    waterType: text('water_type').notNull(),
    volumeLiters: numeric('volume_liters', { precision: 10, scale: 2 }),
    lengthCm: dim('length_cm'),
    widthCm: dim('width_cm'),
    heightCm: dim('height_cm'),
    setUpOn: date('set_up_on'),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('customer_aquariums_id_owner_key').on(t.id, t.ownerUserId),
    index('customer_aquariums_owner_idx').on(t.ownerUserId, t.id),
    check('customer_aquariums_water_type_check', sql`${t.waterType} in ('freshwater','brackish','marine')`),
  ],
);

const aquariumOwnerFk = (name: string, t: { aquariumId: AnyPgColumn; ownerUserId: AnyPgColumn }) =>
  foreignKey({
    name,
    columns: [t.aquariumId, t.ownerUserId],
    foreignColumns: [customerAquariums.id, customerAquariums.ownerUserId],
  }).onDelete('cascade');

export const customerAquariumEquipment = pgTable(
  'customer_aquarium_equipment',
  {
    id: id(),
    ownerUserId: ownerRef(),
    aquariumId: uuid('aquarium_id').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    installedOn: date('installed_on'),
    notes: text('notes'),
    createdAt: createdAt(),
  },
  (t) => [
    index('customer_aquarium_equipment_aquarium_idx').on(t.aquariumId),
    aquariumOwnerFk('customer_aquarium_equipment_aquarium_fk', t),
    check(
      'customer_aquarium_equipment_kind_check',
      sql`${t.kind} in ('filter','heater','light','pump','air','co2','skimmer','chiller','substrate','decoration','other')`,
    ),
  ],
);

export const customerAquariumInhabitants = pgTable(
  'customer_aquarium_inhabitants',
  {
    id: id(),
    ownerUserId: ownerRef(),
    aquariumId: uuid('aquarium_id').notNull(),
    kind: text('kind').notNull(),
    speciesId: uuid('species_id').references(() => species.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    count: integer('count').notNull(),
    addedOn: date('added_on'),
    removedOn: date('removed_on'),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('customer_aquarium_inhabitants_aquarium_idx').on(t.aquariumId),
    aquariumOwnerFk('customer_aquarium_inhabitants_aquarium_fk', t),
    check(
      'customer_aquarium_inhabitants_kind_check',
      sql`${t.kind} in ('fish','invertebrate','plant','coral')`,
    ),
    check('customer_aquarium_inhabitants_count_check', sql`${t.count} between 1 and 10000`),
  ],
);

export const customerWaterTests = pgTable(
  'customer_water_tests',
  {
    id: id(),
    ownerUserId: ownerRef(),
    aquariumId: uuid('aquarium_id').notNull(),
    measuredAt: timestamp('measured_at', { withTimezone: true }).notNull(),
    method: text('method').notNull(),
    notes: text('notes'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('customer_water_tests_id_owner_key').on(t.id, t.ownerUserId),
    index('customer_water_tests_aquarium_idx').on(t.aquariumId, t.measuredAt),
    aquariumOwnerFk('customer_water_tests_aquarium_fk', t),
    check(
      'customer_water_tests_method_check',
      sql`${t.method} in ('test_strip','liquid_kit','meter','sensor','lab')`,
    ),
  ],
);

export const customerWaterReadings = pgTable(
  'customer_water_readings',
  {
    id: id(),
    ownerUserId: ownerRef(),
    testId: uuid('test_id').notNull(),
    aquariumId: uuid('aquarium_id').notNull(),
    parameter: text('parameter').notNull(),
    value: reading('value').notNull(),
    measuredAt: timestamp('measured_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    unique('customer_water_readings_test_parameter_key').on(t.testId, t.parameter),
    index('customer_water_readings_aquarium_idx').on(t.aquariumId, t.parameter, t.measuredAt),
    foreignKey({
      name: 'customer_water_readings_test_fk',
      columns: [t.testId, t.ownerUserId],
      foreignColumns: [customerWaterTests.id, customerWaterTests.ownerUserId],
    }).onDelete('cascade'),
    aquariumOwnerFk('customer_water_readings_aquarium_fk', t),
  ],
);

export const customerReminders = pgTable(
  'customer_reminders',
  {
    id: id(),
    ownerUserId: ownerRef(),
    aquariumId: uuid('aquarium_id'),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    task: text('task'),
    everyDays: integer('every_days').notNull(),
    times: text('times').array().notNull(),
    startsOn: date('starts_on').notNull(),
    timeZone: text('time_zone').notNull(),
    notes: text('notes'),
    active: boolean('active').notNull().default(true),
    nextDueAt: timestamp('next_due_at', { withTimezone: true }),
    lastFiredAt: timestamp('last_fired_at', { withTimezone: true }),
    lastDoneAt: timestamp('last_done_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('customer_reminders_id_owner_key').on(t.id, t.ownerUserId),
    index('customer_reminders_owner_idx').on(t.ownerUserId),
    index('customer_reminders_due_idx').on(t.nextDueAt),
    aquariumOwnerFk('customer_reminders_aquarium_fk', t),
    check('customer_reminders_kind_check', sql`${t.kind} in ('feeding','maintenance','water_test','custom')`),
    check(
      'customer_reminders_task_check',
      sql`(${t.kind} = 'maintenance') = (${t.task} is not null) and (${t.kind} <> 'maintenance' or ${t.aquariumId} is not null)`,
    ),
    check('customer_reminders_every_days_check', sql`${t.everyDays} between 1 and 365`),
    check(
      'customer_reminders_times_check',
      sql`cardinality(${t.times}) between 1 and 6 and array_to_string(${t.times}, ',') ~ '^([01][0-9]|2[0-3]):[0-5][0-9](,([01][0-9]|2[0-3]):[0-5][0-9])*$'`,
    ),
    check('customer_reminders_due_check', sql`${t.active} or ${t.nextDueAt} is null`),
  ],
);

export const customerMaintenanceLogs = pgTable(
  'customer_maintenance_logs',
  {
    id: id(),
    ownerUserId: ownerRef(),
    aquariumId: uuid('aquarium_id').notNull(),
    task: text('task').notNull(),
    doneAt: timestamp('done_at', { withTimezone: true }).notNull(),
    notes: text('notes'),
    reminderId: uuid('reminder_id').references(() => customerReminders.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('customer_maintenance_logs_aquarium_idx').on(t.aquariumId, t.doneAt),
    aquariumOwnerFk('customer_maintenance_logs_aquarium_fk', t),
  ],
);

export const userNotifications = pgTable(
  'user_notifications',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    data: jsonb('data').notNull().default({}),
    createdAt: createdAt(),
    readAt: timestamp('read_at', { withTimezone: true }),
    /** When the worker sent it to the person's devices (Milestone 11c; reminders push on their own). */
    pushedAt: timestamp('pushed_at', { withTimezone: true }),
  },
  (t) => [
    index('user_notifications_user_idx').on(t.userId, t.id),
    index('user_notifications_created_idx').on(t.createdAt),
    index('user_notifications_push_idx')
      .on(t.createdAt)
      .where(sql`${t.pushedAt} is null and ${t.kind} <> 'reminder'`),
    check(
      'user_notifications_kind_check',
      sql`${t.kind} in ('reminder','shop_link','crm_link','service_quotation','service_report','order','system')`,
    ),
  ],
);

export const pushDevices = pgTable(
  'push_devices',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    platform: text('platform').notNull(),
    deviceName: text('device_name'),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
  },
  (t) => [
    unique('push_devices_token_key').on(t.token),
    index('push_devices_user_idx').on(t.userId),
    check('push_devices_platform_check', sql`${t.platform} in ('ios','android')`),
  ],
);

/** A shop's customer app settings: the link code customers enter or scan. */
export const customerAppSettings = pgTable(
  'customer_app_settings',
  {
    id: id(),
    tenantId: tenantRef(),
    linkCode: text('link_code').notNull(),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }).notNull().defaultNow(),
    /** Customer AI on this shop's credits (Milestone 10b): off until the shop turns it on. */
    aiEnabled: boolean('ai_enabled').notNull().default(false),
    /** Credits each customer may use per month. */
    aiMonthlyCapCredits: integer('ai_monthly_cap_credits').notNull().default(50),
    createdAt: createdAt(),
  },
  (t) => [
    unique('customer_app_settings_tenant_id_key').on(t.tenantId, t.id),
    unique('customer_app_settings_tenant_key').on(t.tenantId),
    unique('customer_app_settings_link_code_key').on(t.linkCode),
    check('customer_app_settings_ai_cap_check', sql`${t.aiMonthlyCapCredits} between 1 and 10000`),
  ],
);

export const customerShopLinks = pgTable(
  'customer_shop_links',
  {
    id: id(),
    tenantId: tenantRef(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('active'),
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBy: text('ended_by'),
    endedByUserId: userRef('ended_by_user_id'),
  },
  (t) => [
    unique('customer_shop_links_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('customer_shop_links_active_key')
      .on(t.tenantId, t.userId)
      .where(sql`${t.status} = 'active'`),
    index('customer_shop_links_user_idx').on(t.userId),
    check('customer_shop_links_status_check', sql`${t.status} in ('active','ended')`),
    check(
      'customer_shop_links_ended_check',
      sql`(${t.status} = 'active' and ${t.endedAt} is null and ${t.endedBy} is null)
        or (${t.status} = 'ended' and ${t.endedAt} is not null and ${t.endedBy} in ('customer','shop'))`,
    ),
  ],
);

export const aquariumShareGrants = pgTable(
  'aquarium_share_grants',
  {
    id: id(),
    tenantId: tenantRef(),
    userId: uuid('user_id').notNull(),
    aquariumId: uuid('aquarium_id').notNull(),
    linkId: uuid('link_id').notNull(),
    status: text('status').notNull().default('active'),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    unique('aquarium_share_grants_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('aquarium_share_grants_active_key')
      .on(t.linkId, t.aquariumId)
      .where(sql`${t.status} = 'active'`),
    index('aquarium_share_grants_aquarium_idx').on(t.aquariumId),
    foreignKey({
      name: 'aquarium_share_grants_aquarium_fk',
      columns: [t.aquariumId, t.userId],
      foreignColumns: [customerAquariums.id, customerAquariums.ownerUserId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'aquarium_share_grants_link_fk',
      columns: [t.tenantId, t.linkId],
      foreignColumns: [customerShopLinks.tenantId, customerShopLinks.id],
    }).onDelete('cascade'),
    check('aquarium_share_grants_status_check', sql`${t.status} in ('active','revoked')`),
    check('aquarium_share_grants_revoked_check', sql`(${t.status} = 'active') = (${t.revokedAt} is null)`),
  ],
);

/** Every time a shop opened a shared aquarium: insert-only, shown to the customer. */
export const aquariumShareReads = pgTable(
  'aquarium_share_reads',
  {
    id: id(),
    tenantId: tenantRef(),
    ownerUserId: uuid('owner_user_id').notNull(),
    aquariumId: uuid('aquarium_id').notNull(),
    grantId: uuid('grant_id').notNull(),
    actorUserId: userRef('actor_user_id'),
    readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('aquarium_share_reads_tenant_id_key').on(t.tenantId, t.id),
    index('aquarium_share_reads_owner_idx').on(t.ownerUserId, t.id),
    foreignKey({
      name: 'aquarium_share_reads_aquarium_fk',
      columns: [t.aquariumId, t.ownerUserId],
      foreignColumns: [customerAquariums.id, customerAquariums.ownerUserId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'aquarium_share_reads_grant_fk',
      columns: [t.tenantId, t.grantId],
      foreignColumns: [aquariumShareGrants.tenantId, aquariumShareGrants.id],
    }).onDelete('cascade'),
  ],
);

// Milestone 10b: CRM links, customer AI ------------------------------------------------------------

/**
 * Which of the shop's customer records a linked app customer is (ADR-037). The shop proposes, the
 * customer approves or declines; either side ends it. Changed only through app_crm_link_* functions.
 */
export const customerCrmLinks = pgTable(
  'customer_crm_links',
  {
    id: id(),
    tenantId: tenantRef(),
    linkId: uuid('link_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').notNull(),
    status: text('status').notNull().default('proposed'),
    proposedBy: userRef('proposed_by'),
    proposedAt: timestamp('proposed_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBy: text('ended_by'),
    /** The member card's code while linked. */
    memberCode: text('member_code'),
  },
  (t) => [
    unique('customer_crm_links_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('customer_crm_links_open_link_key')
      .on(t.tenantId, t.linkId)
      .where(sql`${t.status} in ('proposed','linked')`),
    uniqueIndex('customer_crm_links_open_customer_key')
      .on(t.tenantId, t.customerId)
      .where(sql`${t.status} in ('proposed','linked')`),
    unique('customer_crm_links_member_code_key').on(t.memberCode),
    index('customer_crm_links_user_idx').on(t.userId),
    foreignKey({
      name: 'customer_crm_links_link_fk',
      columns: [t.tenantId, t.linkId],
      foreignColumns: [customerShopLinks.tenantId, customerShopLinks.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'customer_crm_links_customer_fk',
      columns: [t.tenantId, t.customerId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    check(
      'customer_crm_links_status_check',
      sql`${t.status} in ('proposed','linked','declined','withdrawn','ended')`,
    ),
    check('customer_crm_links_member_check', sql`(${t.status} = 'linked') = (${t.memberCode} is not null)`),
    check(
      'customer_crm_links_ended_check',
      sql`(${t.status} = 'ended') = (${t.endedBy} is not null and ${t.endedBy} in ('customer','shop'))`,
    ),
  ],
);

/**
 * A customer's photo for AI identification: theirs, not the shop's (stored under users/<id>/). Kept
 * 24 hours unused, 90 days once used; the worker deletes the file and marks the row.
 */
export const customerAiPhotos = pgTable(
  'customer_ai_photos',
  {
    id: id(),
    ownerUserId: ownerRef(),
    storageKey: text('storage_key').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    sha256: text('sha256').notNull(),
    /** Set once, when an identification uses it (no foreign key: deleting an identification expires its photos). */
    identificationId: uuid('identification_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('customer_ai_photos_storage_key').on(t.storageKey),
    index('customer_ai_photos_owner_idx').on(t.ownerUserId, t.id),
    index('customer_ai_photos_identification_idx').on(t.identificationId),
    index('customer_ai_photos_due_idx')
      .on(t.expiresAt)
      .where(sql`${t.deletedAt} is null`),
    check('customer_ai_photos_size_check', sql`${t.sizeBytes} > 0 and ${t.width} > 0 and ${t.height} > 0`),
    check(
      'customer_ai_photos_key_check',
      sql`${t.storageKey} like 'users/' || ${t.ownerUserId}::text || '/ai-photos/%'`,
    ),
  ],
);

/** A customer's identification, paid by a linked shop's credits; insert-only, the owner may delete it. */
export const customerIdentifications = pgTable(
  'customer_identifications',
  {
    id: id(),
    ownerUserId: ownerRef(),
    /** The shop whose credits paid (its request log has the cost). */
    shopTenantId: uuid('shop_tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    aiRequestId: uuid('ai_request_id'),
    aquariumId: uuid('aquarium_id').references(() => customerAquariums.id, { onDelete: 'set null' }),
    status: text('status').notNull(),
    topScientificName: text('top_scientific_name'),
    topConfidence: numeric('top_confidence', { precision: 4, scale: 3 }),
    photoCount: integer('photo_count').notNull(),
    waterType: text('water_type'),
    notes: text('notes'),
    model: text('model').notNull(),
    promptVersion: text('prompt_version').notNull(),
    result: jsonb('result').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('customer_identifications_owner_idx').on(t.ownerUserId, t.createdAt),
    check(
      'customer_identifications_status_check',
      sql`${t.status} in ('likely','uncertain','not_identified')`,
    ),
    check(
      'customer_identifications_water_check',
      sql`${t.waterType} is null or ${t.waterType} in ('freshwater','brackish','marine')`,
    ),
    check('customer_identifications_photos_check', sql`${t.photoCount} between 1 and 4`),
  ],
);

/** A customer's care-assistant thread; answered by one linked shop's AI. Deleted 180 days after its last message. */
export const customerAiConversations = pgTable(
  'customer_ai_conversations',
  {
    id: id(),
    ownerUserId: ownerRef(),
    shopTenantId: uuid('shop_tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    linkId: uuid('link_id'),
    aquariumId: uuid('aquarium_id').references(() => customerAquariums.id, { onDelete: 'set null' }),
    speciesId: uuid('species_id').references(() => species.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    messageCount: integer('message_count').notNull().default(0),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('customer_ai_conversations_id_owner_key').on(t.id, t.ownerUserId),
    index('customer_ai_conversations_owner_idx').on(t.ownerUserId, t.lastMessageAt),
    index('customer_ai_conversations_due_idx').on(t.expiresAt),
    check('customer_ai_conversations_count_check', sql`${t.messageCount} between 0 and 40`),
  ],
);

export const customerAiMessages = pgTable(
  'customer_ai_messages',
  {
    id: id(),
    ownerUserId: ownerRef(),
    conversationId: uuid('conversation_id').notNull(),
    role: text('role').notNull(),
    text: text('text'),
    answer: jsonb('answer'),
    sources: jsonb('sources').notNull().default([]),
    aiRequestId: uuid('ai_request_id'),
    promptVersion: text('prompt_version'),
    createdAt: createdAt(),
  },
  (t) => [
    index('customer_ai_messages_conversation_idx').on(t.conversationId, t.createdAt),
    foreignKey({
      name: 'customer_ai_messages_conversation_fk',
      columns: [t.conversationId, t.ownerUserId],
      foreignColumns: [customerAiConversations.id, customerAiConversations.ownerUserId],
    }).onDelete('cascade'),
    check('customer_ai_messages_role_check', sql`${t.role} in ('user','assistant')`),
    check(
      'customer_ai_messages_shape_check',
      sql`(${t.role} = 'user' and ${t.text} is not null and ${t.answer} is null)
        or (${t.role} = 'assistant' and ${t.text} is null and ${t.answer} is not null)`,
    ),
  ],
);

// Aquarium services (Milestone 11a, ADR-038) ----------------------------------------------------

const SERVICE_KIND_SQL = sql.raw(
  `('installation','tank_cleaning','water_change','equipment_installation','equipment_repair','aquascaping','relocation','maintenance','other')`,
);
const tenantFk = (
  name: string,
  cols: [AnyPgColumn, AnyPgColumn],
  target: { tenantId: AnyPgColumn; id: AnyPgColumn },
) => foreignKey({ name, columns: cols, foreignColumns: [target.tenantId, target.id] });

/** A client's aquarium the shop services: shop data, at one of the customer's addresses. */
export const serviceAquariums = pgTable(
  'service_aquariums',
  {
    id: id(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id').notNull(),
    addressId: uuid('address_id'),
    name: text('name').notNull(),
    waterType: text('water_type').notNull(),
    volumeLiters: numeric('volume_liters', { precision: 10, scale: 1 }),
    profileId: uuid('profile_id').references(() => waterProfiles.id, { onDelete: 'restrict' }),
    /** The customer's own app aquarium, read only through a share grant (ADR-036). */
    sharedAquariumId: uuid('shared_aquarium_id').references(() => customerAquariums.id, {
      onDelete: 'set null',
    }),
    notes: text('notes'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('service_aquariums_tenant_id_key').on(t.tenantId, t.id),
    index('service_aquariums_customer_idx').on(t.tenantId, t.customerId),
    tenantFk('service_aquariums_customer_fk', [t.tenantId, t.customerId], customers),
    tenantFk('service_aquariums_address_fk', [t.tenantId, t.addressId], customerAddresses),
    check('service_aquariums_water_type_check', sql`${t.waterType} in ${WATER_TYPE_SQL}`),
    check('service_aquariums_status_check', sql`${t.status} in ('active','retired')`),
  ],
);

export const serviceRequests = pgTable(
  'service_requests',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    customerId: uuid('customer_id').notNull(),
    aquariumId: uuid('aquarium_id'),
    addressId: uuid('address_id'),
    branchId: uuid('branch_id'),
    kind: text('kind').notNull(),
    description: text('description').notNull(),
    preferredFrom: date('preferred_from'),
    preferredTo: date('preferred_to'),
    source: text('source').notNull().default('staff'),
    /** App requests: the customer's shared aquarium and the CRM link they asked through. */
    sharedAquariumId: uuid('shared_aquarium_id').references(() => customerAquariums.id, {
      onDelete: 'set null',
    }),
    crmLinkId: uuid('crm_link_id'),
    status: text('status').notNull().default('open'),
    closedReason: text('closed_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('service_requests_tenant_id_key').on(t.tenantId, t.id),
    unique('service_requests_number_key').on(t.tenantId, t.number),
    index('service_requests_customer_idx').on(t.tenantId, t.customerId),
    index('service_requests_status_idx').on(t.tenantId, t.status, t.id),
    tenantFk('service_requests_customer_fk', [t.tenantId, t.customerId], customers),
    tenantFk('service_requests_aquarium_fk', [t.tenantId, t.aquariumId], serviceAquariums),
    tenantFk('service_requests_address_fk', [t.tenantId, t.addressId], customerAddresses),
    tenantFk('service_requests_branch_fk', [t.tenantId, t.branchId], branches),
    tenantFk('service_requests_crm_link_fk', [t.tenantId, t.crmLinkId], customerCrmLinks),
    check('service_requests_kind_check', sql`${t.kind} in ${SERVICE_KIND_SQL}`),
    check('service_requests_source_check', sql`${t.source} in ('staff','customer_app')`),
    check(
      'service_requests_status_check',
      sql`${t.status} in ('open','quoted','approved','scheduled','completed','declined','cancelled')`,
    ),
    check(
      'service_requests_dates_check',
      sql`${t.preferredFrom} is null or ${t.preferredTo} is null or ${t.preferredFrom} <= ${t.preferredTo}`,
    ),
    check(
      'service_requests_closed_check',
      sql`(${t.status} in ('declined','cancelled')) = (${t.closedReason} is not null)`,
    ),
  ],
);

export const serviceQuotations = pgTable(
  'service_quotations',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    requestId: uuid('request_id'),
    customerId: uuid('customer_id').notNull(),
    aquariumId: uuid('aquarium_id'),
    branchId: uuid('branch_id'),
    status: text('status').notNull().default('draft'),
    validUntil: date('valid_until').notNull(),
    notes: text('notes'),
    currency: char('currency', { length: 3 }).notNull(),
    total: money('total').notNull().default(0),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    approvalMethod: text('approval_method'),
    decisionNote: text('decision_note'),
    /** Staff who recorded the answer, or the customer who gave it in the app. */
    decidedBy: userRef('decided_by'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('service_quotations_tenant_id_key').on(t.tenantId, t.id),
    unique('service_quotations_number_key').on(t.tenantId, t.number),
    uniqueIndex('service_quotations_one_sent_key')
      .on(t.tenantId, t.requestId)
      .where(sql`${t.status} = 'sent'`),
    index('service_quotations_customer_idx').on(t.tenantId, t.customerId),
    tenantFk('service_quotations_request_fk', [t.tenantId, t.requestId], serviceRequests),
    tenantFk('service_quotations_customer_fk', [t.tenantId, t.customerId], customers),
    tenantFk('service_quotations_aquarium_fk', [t.tenantId, t.aquariumId], serviceAquariums),
    tenantFk('service_quotations_branch_fk', [t.tenantId, t.branchId], branches),
    check(
      'service_quotations_status_check',
      sql`${t.status} in ('draft','sent','approved','declined','withdrawn')`,
    ),
    check(
      'service_quotations_approval_check',
      sql`${t.approvalMethod} is null or ${t.approvalMethod} in ('in_app','in_person','phone','written')`,
    ),
    check(
      'service_quotations_decided_check',
      sql`(${t.status} in ('approved','declined')) = (${t.decidedAt} is not null and ${t.approvalMethod} is not null)`,
    ),
    check('service_quotations_total_check', sql`${t.total} >= 0`),
  ],
);

/** Lines of a quotation, a bill or a contract visit: a catalog variant at an agreed VAT-inclusive price. */
const serviceLineColumns = () => ({
  variantId: uuid('variant_id').notNull(),
  lineNo: integer('line_no').notNull(),
  description: text('description').notNull(),
  quantity: qty('quantity').notNull(),
  unitPrice: money('unit_price').notNull(),
});
const serviceLineChecks = (
  prefix: string,
  t: { quantity: AnyPgColumn; unitPrice: AnyPgColumn; tenantId: AnyPgColumn; variantId: AnyPgColumn },
) => [
  tenantFk(`${prefix}_variant_fk`, [t.tenantId, t.variantId], productVariants),
  check(`${prefix}_quantity_check`, sql`${t.quantity} > 0`),
  check(`${prefix}_price_check`, sql`${t.unitPrice} >= 0`),
];

export const serviceQuotationLines = pgTable(
  'service_quotation_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    quotationId: uuid('quotation_id').notNull(),
    ...serviceLineColumns(),
  },
  (t) => [
    unique('service_quotation_lines_tenant_id_key').on(t.tenantId, t.id),
    unique('service_quotation_lines_no_key').on(t.quotationId, t.lineNo),
    foreignKey({
      name: 'service_quotation_lines_quotation_fk',
      columns: [t.tenantId, t.quotationId],
      foreignColumns: [serviceQuotations.tenantId, serviceQuotations.id],
    }).onDelete('cascade'),
    ...serviceLineChecks('service_quotation_lines', t),
  ],
);

export const serviceContracts = pgTable(
  'service_contracts',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    customerId: uuid('customer_id').notNull(),
    aquariumId: uuid('aquarium_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id'),
    title: text('title').notNull(),
    instructions: text('instructions'),
    intervalDays: integer('interval_days').notNull(),
    visitTime: text('visit_time').notNull(),
    durationMinutes: integer('duration_minutes').notNull().default(60),
    technicianId: userRef('technician_id'),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on'),
    billing: text('billing').notNull(),
    monthlyFee: money('monthly_fee'),
    feeVariantId: uuid('fee_variant_id'),
    chargeMaterials: boolean('charge_materials').notNull().default(true),
    currency: char('currency', { length: 3 }).notNull(),
    status: text('status').notNull().default('active'),
    /** The worker's progress: visits exist up to this date; the next monthly bill is due then. */
    scheduledThrough: date('scheduled_through'),
    nextBillOn: date('next_bill_on'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('service_contracts_tenant_id_key').on(t.tenantId, t.id),
    unique('service_contracts_number_key').on(t.tenantId, t.number),
    index('service_contracts_customer_idx').on(t.tenantId, t.customerId),
    index('service_contracts_due_idx').on(t.status, t.scheduledThrough),
    tenantFk('service_contracts_customer_fk', [t.tenantId, t.customerId], customers),
    tenantFk('service_contracts_aquarium_fk', [t.tenantId, t.aquariumId], serviceAquariums),
    tenantFk('service_contracts_branch_fk', [t.tenantId, t.branchId], branches),
    tenantFk('service_contracts_warehouse_fk', [t.tenantId, t.warehouseId], warehouses),
    tenantFk('service_contracts_fee_variant_fk', [t.tenantId, t.feeVariantId], productVariants),
    check('service_contracts_interval_check', sql`${t.intervalDays} between 1 and 365`),
    check('service_contracts_time_check', sql`${t.visitTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check('service_contracts_duration_check', sql`${t.durationMinutes} between 15 and 1440`),
    check('service_contracts_dates_check', sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
    check('service_contracts_billing_check', sql`${t.billing} in ('per_visit','monthly')`),
    check(
      'service_contracts_fee_check',
      sql`(${t.billing} = 'monthly') = (${t.monthlyFee} is not null and ${t.feeVariantId} is not null)
        and coalesce(${t.monthlyFee}, 0) >= 0`,
    ),
    check('service_contracts_status_check', sql`${t.status} in ('active','paused','ended')`),
  ],
);

export const serviceContractLines = pgTable(
  'service_contract_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    contractId: uuid('contract_id').notNull(),
    ...serviceLineColumns(),
  },
  (t) => [
    unique('service_contract_lines_tenant_id_key').on(t.tenantId, t.id),
    unique('service_contract_lines_no_key').on(t.contractId, t.lineNo),
    foreignKey({
      name: 'service_contract_lines_contract_fk',
      columns: [t.tenantId, t.contractId],
      foreignColumns: [serviceContracts.tenantId, serviceContracts.id],
    }).onDelete('cascade'),
    ...serviceLineChecks('service_contract_lines', t),
  ],
);

export const serviceJobs = pgTable(
  'service_jobs',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    customerId: uuid('customer_id').notNull(),
    aquariumId: uuid('aquarium_id'),
    addressId: uuid('address_id'),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id'),
    requestId: uuid('request_id'),
    quotationId: uuid('quotation_id'),
    contractId: uuid('contract_id'),
    /** A contract visit's date, so the worker creates each visit once. */
    contractVisitOn: date('contract_visit_on'),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    instructions: text('instructions'),
    scheduledStart: timestamp('scheduled_start', { withTimezone: true }).notNull(),
    durationMinutes: integer('duration_minutes').notNull().default(60),
    billing: text('billing').notNull(),
    chargeMaterials: boolean('charge_materials').notNull().default(true),
    status: text('status').notNull().default('scheduled'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    summary: text('summary'),
    tasks: text('tasks')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    cancelledReason: text('cancelled_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('service_jobs_tenant_id_key').on(t.tenantId, t.id),
    unique('service_jobs_number_key').on(t.tenantId, t.number),
    uniqueIndex('service_jobs_contract_visit_key')
      .on(t.tenantId, t.contractId, t.contractVisitOn)
      .where(sql`${t.contractId} is not null`),
    index('service_jobs_schedule_idx').on(t.tenantId, t.scheduledStart),
    index('service_jobs_customer_idx').on(t.tenantId, t.customerId),
    tenantFk('service_jobs_customer_fk', [t.tenantId, t.customerId], customers),
    tenantFk('service_jobs_aquarium_fk', [t.tenantId, t.aquariumId], serviceAquariums),
    tenantFk('service_jobs_address_fk', [t.tenantId, t.addressId], customerAddresses),
    tenantFk('service_jobs_branch_fk', [t.tenantId, t.branchId], branches),
    tenantFk('service_jobs_warehouse_fk', [t.tenantId, t.warehouseId], warehouses),
    tenantFk('service_jobs_request_fk', [t.tenantId, t.requestId], serviceRequests),
    tenantFk('service_jobs_quotation_fk', [t.tenantId, t.quotationId], serviceQuotations),
    tenantFk('service_jobs_contract_fk', [t.tenantId, t.contractId], serviceContracts),
    check('service_jobs_kind_check', sql`${t.kind} in ${SERVICE_KIND_SQL}`),
    check('service_jobs_duration_check', sql`${t.durationMinutes} between 15 and 1440`),
    check('service_jobs_billing_check', sql`${t.billing} in ('quotation','contract','materials')`),
    check(
      'service_jobs_billing_source_check',
      sql`(${t.billing} = 'quotation') = (${t.quotationId} is not null)
        and (${t.billing} = 'contract') = (${t.contractId} is not null)
        and (${t.contractId} is null) = (${t.contractVisitOn} is null)`,
    ),
    check(
      'service_jobs_status_check',
      sql`${t.status} in ('scheduled','in_progress','completed','cancelled')`,
    ),
    check(
      'service_jobs_progress_check',
      sql`(${t.status} not in ('in_progress','completed') or ${t.startedAt} is not null)
        and (${t.status} = 'completed') = (${t.completedAt} is not null)
        and (${t.status} = 'cancelled') = (${t.cancelledReason} is not null)
        and (${t.completedAt} is null or ${t.completedAt} >= ${t.startedAt})`,
    ),
  ],
);

export const serviceJobTechnicians = pgTable(
  'service_job_technicians',
  {
    tenantId: tenantRef(),
    jobId: uuid('job_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lead: boolean('lead').notNull().default(false),
  },
  (t) => [
    primaryKey({ name: 'service_job_technicians_pkey', columns: [t.jobId, t.userId] }),
    uniqueIndex('service_job_technicians_one_lead')
      .on(t.jobId)
      .where(sql`${t.lead}`),
    index('service_job_technicians_user_idx').on(t.tenantId, t.userId),
    foreignKey({
      name: 'service_job_technicians_job_fk',
      columns: [t.tenantId, t.jobId],
      foreignColumns: [serviceJobs.tenantId, serviceJobs.id],
    }).onDelete('cascade'),
  ],
);

export const serviceJobReadings = pgTable(
  'service_job_readings',
  {
    id: id(),
    tenantId: tenantRef(),
    jobId: uuid('job_id').notNull(),
    parameter: text('parameter').notNull(),
    value: reading('value').notNull(),
    method: text('method').notNull(),
    rangeMin: reading('range_min'),
    rangeMax: reading('range_max'),
    evaluation: text('evaluation').notNull(),
    measuredAt: timestamp('measured_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    unique('service_job_readings_tenant_id_key').on(t.tenantId, t.id),
    unique('service_job_readings_parameter_key').on(t.jobId, t.parameter),
    foreignKey({
      name: 'service_job_readings_job_fk',
      columns: [t.tenantId, t.jobId],
      foreignColumns: [serviceJobs.tenantId, serviceJobs.id],
    }),
    check('service_job_readings_parameter_check', sql`${t.parameter} in ${WATER_PARAMETER_SQL}`),
    check(
      'service_job_readings_method_check',
      sql`${t.method} in ('test_strip','liquid_kit','meter','sensor','lab')`,
    ),
    check(
      'service_job_readings_evaluation_check',
      sql`${t.evaluation} in ('in_range','low','high','no_reference')
        and (${t.evaluation} = 'no_reference') = (${t.rangeMin} is null)
        and (${t.rangeMin} is null) = (${t.rangeMax} is null)`,
    ),
  ],
);

export const serviceJobPhotos = pgTable(
  'service_job_photos',
  {
    id: id(),
    tenantId: tenantRef(),
    jobId: uuid('job_id').notNull(),
    /** The staff app's id for the photo, so a retried upload is stored once. */
    clientUuid: uuid('client_uuid').notNull(),
    kind: text('kind').notNull().default('other'),
    caption: text('caption'),
    storageKey: text('storage_key').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('service_job_photos_tenant_id_key').on(t.tenantId, t.id),
    unique('service_job_photos_client_key').on(t.tenantId, t.clientUuid),
    unique('service_job_photos_storage_key').on(t.storageKey),
    index('service_job_photos_job_idx').on(t.tenantId, t.jobId),
    foreignKey({
      name: 'service_job_photos_job_fk',
      columns: [t.tenantId, t.jobId],
      foreignColumns: [serviceJobs.tenantId, serviceJobs.id],
    }),
    check('service_job_photos_kind_check', sql`${t.kind} in ('before','after','other')`),
    check(
      'service_job_photos_key_check',
      sql`${t.storageKey} like 'tenants/' || ${t.tenantId}::text || '/services/%'`,
    ),
  ],
);

export const serviceJobMaterials = pgTable(
  'service_job_materials',
  {
    id: id(),
    tenantId: tenantRef(),
    jobId: uuid('job_id').notNull(),
    clientUuid: uuid('client_uuid').notNull(),
    variantId: uuid('variant_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    quantity: qty('quantity').notNull(),
    billable: boolean('billable').notNull().default(true),
    status: text('status').notNull(),
    /** The cost taken from stock (positive), once posted. */
    cost: money('cost'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('service_job_materials_tenant_id_key').on(t.tenantId, t.id),
    unique('service_job_materials_client_key').on(t.tenantId, t.clientUuid),
    index('service_job_materials_job_idx').on(t.tenantId, t.jobId),
    foreignKey({
      name: 'service_job_materials_job_fk',
      columns: [t.tenantId, t.jobId],
      foreignColumns: [serviceJobs.tenantId, serviceJobs.id],
    }),
    tenantFk('service_job_materials_variant_fk', [t.tenantId, t.variantId], productVariants),
    tenantFk('service_job_materials_warehouse_fk', [t.tenantId, t.warehouseId], warehouses),
    check('service_job_materials_quantity_check', sql`${t.quantity} > 0`),
    check('service_job_materials_status_check', sql`${t.status} in ('posted','shortfall','written_off')`),
    check('service_job_materials_cost_check', sql`(${t.status} = 'posted') = (${t.cost} is not null)`),
  ],
);

/** Every work record the staff app sent, kept once per client UUID (idempotent sync). */
export const serviceWorkRecords = pgTable(
  'service_work_records',
  {
    id: id(),
    tenantId: tenantRef(),
    clientUuid: uuid('client_uuid').notNull(),
    jobId: uuid('job_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    payload: jsonb('payload').notNull(),
    outcome: text('outcome').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('service_work_records_tenant_id_key').on(t.tenantId, t.id),
    unique('service_work_records_client_key').on(t.tenantId, t.clientUuid),
    foreignKey({
      name: 'service_work_records_job_fk',
      columns: [t.tenantId, t.jobId],
      foreignColumns: [serviceJobs.tenantId, serviceJobs.id],
    }),
    check('service_work_records_outcome_check', sql`${t.outcome} in ('applied','conflict')`),
  ],
);

export const serviceSyncIssues = pgTable(
  'service_sync_issues',
  {
    id: id(),
    tenantId: tenantRef(),
    kind: text('kind').notNull(),
    jobId: uuid('job_id').notNull(),
    workRecordId: uuid('work_record_id').notNull(),
    materialId: uuid('material_id'),
    reason: text('reason'),
    status: text('status').notNull().default('open'),
    resolution: text('resolution'),
    note: text('note'),
    resolvedBy: userRef('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('service_sync_issues_tenant_id_key').on(t.tenantId, t.id),
    index('service_sync_issues_status_idx').on(t.tenantId, t.status, t.id),
    tenantFk('service_sync_issues_job_fk', [t.tenantId, t.jobId], serviceJobs),
    tenantFk('service_sync_issues_record_fk', [t.tenantId, t.workRecordId], serviceWorkRecords),
    tenantFk('service_sync_issues_material_fk', [t.tenantId, t.materialId], serviceJobMaterials),
    check('service_sync_issues_kind_check', sql`${t.kind} in ('job_changed','stock_shortfall')`),
    check(
      'service_sync_issues_material_check',
      sql`(${t.kind} = 'stock_shortfall') = (${t.materialId} is not null)`,
    ),
    check('service_sync_issues_status_check', sql`${t.status} in ('open','resolved')`),
    check(
      'service_sync_issues_resolution_check',
      sql`(${t.status} = 'resolved') = (${t.resolution} is not null and ${t.resolvedAt} is not null)
        and (${t.resolution} is null or ${t.resolution} in ('applied','discarded','posted_from_stock','written_off'))`,
    ),
  ],
);

/** The report a completed job leaves: a frozen snapshot, never edited. */
export const serviceReports = pgTable(
  'service_reports',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    jobId: uuid('job_id').notNull(),
    report: jsonb('report').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('service_reports_tenant_id_key').on(t.tenantId, t.id),
    unique('service_reports_number_key').on(t.tenantId, t.number),
    unique('service_reports_job_key').on(t.tenantId, t.jobId),
    tenantFk('service_reports_job_fk', [t.tenantId, t.jobId], serviceJobs),
  ],
);

export const serviceBills = pgTable(
  'service_bills',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    customerId: uuid('customer_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    jobId: uuid('job_id'),
    contractId: uuid('contract_id'),
    /** A monthly contract bill's month (its first day). */
    period: date('period'),
    status: text('status').notNull().default('open'),
    currency: char('currency', { length: 3 }).notNull(),
    total: money('total').notNull(),
    saleId: uuid('sale_id'),
    cancelledReason: text('cancelled_reason'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('service_bills_tenant_id_key').on(t.tenantId, t.id),
    unique('service_bills_number_key').on(t.tenantId, t.number),
    uniqueIndex('service_bills_job_key')
      .on(t.tenantId, t.jobId)
      .where(sql`${t.jobId} is not null and ${t.status} <> 'cancelled'`),
    uniqueIndex('service_bills_period_key')
      .on(t.tenantId, t.contractId, t.period)
      .where(sql`${t.period} is not null and ${t.status} <> 'cancelled'`),
    index('service_bills_open_idx').on(t.tenantId, t.branchId, t.status),
    tenantFk('service_bills_customer_fk', [t.tenantId, t.customerId], customers),
    tenantFk('service_bills_branch_fk', [t.tenantId, t.branchId], branches),
    tenantFk('service_bills_job_fk', [t.tenantId, t.jobId], serviceJobs),
    tenantFk('service_bills_contract_fk', [t.tenantId, t.contractId], serviceContracts),
    tenantFk('service_bills_sale_fk', [t.tenantId, t.saleId], sales),
    check(
      'service_bills_source_check',
      sql`num_nonnulls(${t.jobId}, ${t.period}) = 1
        and (${t.period} is null or (${t.contractId} is not null and extract(day from ${t.period}) = 1))`,
    ),
    check('service_bills_status_check', sql`${t.status} in ('open','charged','cancelled')`),
    check(
      'service_bills_state_check',
      sql`(${t.status} = 'charged') = (${t.saleId} is not null)
        and (${t.status} = 'cancelled') = (${t.cancelledReason} is not null)`,
    ),
    check('service_bills_total_check', sql`${t.total} >= 0`),
  ],
);

export const serviceBillLines = pgTable(
  'service_bill_lines',
  {
    id: id(),
    tenantId: tenantRef(),
    billId: uuid('bill_id').notNull(),
    /** The job material it charges, if it is one. */
    materialId: uuid('material_id'),
    ...serviceLineColumns(),
  },
  (t) => [
    unique('service_bill_lines_tenant_id_key').on(t.tenantId, t.id),
    unique('service_bill_lines_no_key').on(t.billId, t.lineNo),
    foreignKey({
      name: 'service_bill_lines_bill_fk',
      columns: [t.tenantId, t.billId],
      foreignColumns: [serviceBills.tenantId, serviceBills.id],
    }).onDelete('cascade'),
    tenantFk('service_bill_lines_material_fk', [t.tenantId, t.materialId], serviceJobMaterials),
    ...serviceLineChecks('service_bill_lines', t),
  ],
);

// Commerce (Milestone 11b, ADR-039) ----------------------------------------------------------------
// The public storefront reads these only through definer functions (migration 0042); buyers place and
// read their orders through them too. Orders hold stock (reservations are the open orders' lines) and
// are handed over at the till, whose sale moves the stock and posts the journals.

/** One per tenant: the storefront and the shop's own PayMongo account (keys encrypted by the API). */
export const storefrontSettings = pgTable(
  'storefront_settings',
  {
    id: id(),
    tenantId: tenantRef(),
    enabled: boolean('enabled').notNull().default(false),
    displayName: text('display_name').notNull(),
    tagline: text('tagline'),
    about: text('about'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    payAtPickup: boolean('pay_at_pickup').notNull().default(true),
    checkoutHoldMinutes: integer('checkout_hold_minutes').notNull().default(30),
    pickupHoldDays: integer('pickup_hold_days').notNull().default(3),
    /** The service item that charges delivery fees on the invoice. */
    feeVariantId: uuid('fee_variant_id'),
    gatewayPublicKey: text('gateway_public_key'),
    gatewaySecretEnc: text('gateway_secret_enc'),
    gatewayLive: boolean('gateway_live').notNull().default(false),
    gatewayMethods: text('gateway_methods')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    gatewayWebhookId: text('gateway_webhook_id'),
    gatewayWebhookSecretEnc: text('gateway_webhook_secret_enc'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('storefront_settings_tenant_id_key').on(t.tenantId, t.id),
    unique('storefront_settings_tenant_key').on(t.tenantId),
    tenantFk('storefront_settings_fee_variant_fk', [t.tenantId, t.feeVariantId], productVariants),
    check(
      'storefront_settings_hold_check',
      sql`${t.checkoutHoldMinutes} between 10 and 120 and ${t.pickupHoldDays} between 1 and 14`,
    ),
    check(
      'storefront_settings_gateway_check',
      sql`(${t.gatewayPublicKey} is null) = (${t.gatewaySecretEnc} is null)
        and (${t.gatewayWebhookId} is null) = (${t.gatewayWebhookSecretEnc} is null)`,
    ),
  ],
);

/** A branch that takes online orders, and the warehouse their stock comes from. */
export const storefrontBranches = pgTable(
  'storefront_branches',
  {
    id: id(),
    tenantId: tenantRef(),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    pickup: boolean('pickup').notNull().default(true),
    delivery: boolean('delivery').notNull().default(false),
    pickupNote: text('pickup_note'),
    active: boolean('active').notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('storefront_branches_tenant_id_key').on(t.tenantId, t.id),
    unique('storefront_branches_branch_key').on(t.tenantId, t.branchId),
    tenantFk('storefront_branches_branch_fk', [t.tenantId, t.branchId], branches),
    tenantFk('storefront_branches_warehouse_fk', [t.tenantId, t.warehouseId], warehouses),
  ],
);

/** Where a branch delivers (its own riders) or ships by courier, and for how much. */
export const deliveryZones = pgTable(
  'delivery_zones',
  {
    id: id(),
    tenantId: tenantRef(),
    branchId: uuid('branch_id').notNull(),
    name: text('name').notNull(),
    method: text('method').notNull(),
    /** Codes ("1000") and ranges ("1000-1099"); none covers everywhere. */
    postalCodes: text('postal_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    fee: money('fee').notNull(),
    freeOver: money('free_over'),
    minOrder: money('min_order'),
    livestockAllowed: boolean('livestock_allowed').notNull().default(false),
    blockedListingIds: uuid('blocked_listing_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    etaNote: text('eta_note'),
    status: text('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('delivery_zones_tenant_id_key').on(t.tenantId, t.id),
    index('delivery_zones_branch_idx').on(t.tenantId, t.branchId),
    tenantFk('delivery_zones_branch_fk', [t.tenantId, t.branchId], branches),
    check('delivery_zones_method_check', sql`${t.method} in ('delivery','courier')`),
    check('delivery_zones_status_check', sql`${t.status} in ('active','archived')`),
    check('delivery_zones_livestock_check', sql`${t.method} = 'delivery' or not ${t.livestockAllowed}`),
    check(
      'delivery_zones_amount_check',
      sql`${t.fee} >= 0 and coalesce(${t.freeOver}, 0) >= 0 and coalesce(${t.minOrder}, 0) >= 0`,
    ),
  ],
);

/** A product or a species listing shown on the storefront. */
export const storefrontItems = pgTable(
  'storefront_items',
  {
    id: id(),
    tenantId: tenantRef(),
    productId: uuid('product_id'),
    listingId: uuid('listing_id'),
    published: boolean('published').notNull().default(true),
    featured: boolean('featured').notNull().default(false),
    onlineNote: text('online_note'),
    /** Livestock: whether the shop's own delivery may take it (never by courier). */
    livestockMode: text('livestock_mode'),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('storefront_items_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('storefront_items_product_key')
      .on(t.tenantId, t.productId)
      .where(sql`${t.productId} is not null`),
    uniqueIndex('storefront_items_listing_key')
      .on(t.tenantId, t.listingId)
      .where(sql`${t.listingId} is not null`),
    tenantFk('storefront_items_product_fk', [t.tenantId, t.productId], products),
    tenantFk('storefront_items_listing_fk', [t.tenantId, t.listingId], speciesListings),
    check(
      'storefront_items_kind_check',
      sql`num_nonnulls(${t.productId}, ${t.listingId}) = 1
        and (${t.listingId} is null) = (${t.livestockMode} is null)
        and (${t.livestockMode} is null or ${t.livestockMode} in ('pickup_only','pickup_and_delivery'))`,
    ),
  ],
);

/** An online order (spec "orders"; shipments and delivery tracking are its fulfilment and events). */
export const orders = pgTable(
  'orders',
  {
    id: id(),
    tenantId: tenantRef(),
    number: text('number').notNull(),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    buyerUserId: uuid('buyer_user_id')
      .notNull()
      .references(() => users.id),
    /** The shop's CRM record of the buyer, when the buyer has an accepted record link (ADR-037). */
    customerId: uuid('customer_id'),
    clientUuid: uuid('client_uuid').notNull(),
    status: text('status').notNull(),
    fulfilment: text('fulfilment').notNull(),
    zoneId: uuid('zone_id'),
    contactName: text('contact_name').notNull(),
    contactPhone: text('contact_phone').notNull(),
    contactEmail: text('contact_email').notNull(),
    address: jsonb('address'),
    note: text('note'),
    trackingNote: text('tracking_note'),
    paymentMode: text('payment_mode').notNull(),
    paymentStatus: text('payment_status').notNull().default('unpaid'),
    currency: char('currency', { length: 3 }).notNull(),
    itemsTotal: money('items_total').notNull(),
    fee: money('fee').notNull(),
    total: money('total').notNull(),
    holdUntil: timestamp('hold_until', { withTimezone: true }),
    saleId: uuid('sale_id'),
    cancelledReason: text('cancelled_reason'),
    /** Where it was placed: the web storefront or the customer app (Milestone 11c). */
    channel: text('channel').notNull().default('web'),
    /** The wholesale buyer who ordered for the business in customer_id (ADR-040). */
    wholesaleBuyerId: uuid('wholesale_buyer_id'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    confirmedBy: uuid('confirmed_by').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('orders_tenant_id_key').on(t.tenantId, t.id),
    unique('orders_number_key').on(t.tenantId, t.number),
    unique('orders_client_key').on(t.buyerUserId, t.clientUuid),
    index('orders_status_idx').on(t.tenantId, t.status, t.branchId),
    index('orders_buyer_idx').on(t.buyerUserId, t.createdAt),
    index('orders_hold_idx')
      .on(t.holdUntil)
      .where(sql`${t.status} in ('submitted','awaiting_payment','placed','preparing','ready')`),
    tenantFk('orders_branch_fk', [t.tenantId, t.branchId], branches),
    tenantFk('orders_warehouse_fk', [t.tenantId, t.warehouseId], warehouses),
    tenantFk('orders_customer_fk', [t.tenantId, t.customerId], customers),
    tenantFk('orders_zone_fk', [t.tenantId, t.zoneId], deliveryZones),
    tenantFk('orders_sale_fk', [t.tenantId, t.saleId], sales),
    check(
      'orders_status_check',
      sql`${t.status} in ('submitted','awaiting_payment','placed','preparing','ready','completed','dispatched','delivered','cancelled','expired')`,
    ),
    check('orders_fulfilment_check', sql`${t.fulfilment} in ('pickup','delivery','courier')`),
    check('orders_payment_mode_check', sql`${t.paymentMode} in ('online','at_pickup','account')`),
    check('orders_channel_check', sql`${t.channel} in ('web','app')`),
    check(
      'orders_wholesale_check',
      sql`(${t.wholesaleBuyerId} is null or ${t.customerId} is not null)
        and (${t.paymentMode} <> 'account' or ${t.wholesaleBuyerId} is not null)
        and ((${t.status} = 'submitted') <= (${t.wholesaleBuyerId} is not null))
        and ((${t.confirmedAt} is null) = (${t.confirmedBy} is null))`,
    ),
    check('orders_payment_status_check', sql`${t.paymentStatus} in ('unpaid','paid','refunded')`),
    check(
      'orders_shape_check',
      sql`(${t.fulfilment} = 'pickup') = (${t.zoneId} is null and ${t.address} is null)
        and (${t.paymentMode} in ('online','account') or ${t.fulfilment} = 'pickup')
        and ${t.total} = ${t.itemsTotal} + ${t.fee} and ${t.itemsTotal} >= 0 and ${t.fee} >= 0
        and (${t.status} in ('completed','dispatched','delivered')) = (${t.saleId} is not null)
        and (${t.status} = 'cancelled') = (${t.cancelledReason} is not null)`,
    ),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: id(),
    tenantId: tenantRef(),
    orderId: uuid('order_id').notNull(),
    lineNo: integer('line_no').notNull(),
    kind: text('kind').notNull(),
    variantId: uuid('variant_id'),
    listingId: uuid('listing_id'),
    sku: text('sku').notNull(),
    description: text('description').notNull(),
    quantity: qty('quantity').notNull(),
    /** What the buyer asked for, when the shop confirmed less (Milestone 11c); null means quantity. */
    orderedQuantity: qty('ordered_quantity'),
    unitPrice: money('unit_price').notNull(),
    lineTotal: money('line_total').notNull(),
  },
  (t) => [
    unique('order_items_tenant_id_key').on(t.tenantId, t.id),
    check(
      'order_items_ordered_check',
      sql`${t.orderedQuantity} is null or ${t.orderedQuantity} >= ${t.quantity}`,
    ),
    unique('order_items_line_key').on(t.orderId, t.lineNo),
    index('order_items_variant_idx').on(t.tenantId, t.variantId),
    index('order_items_listing_idx').on(t.tenantId, t.listingId),
    foreignKey({
      name: 'order_items_order_fk',
      columns: [t.tenantId, t.orderId],
      foreignColumns: [orders.tenantId, orders.id],
    }),
    tenantFk('order_items_variant_fk', [t.tenantId, t.variantId], productVariants),
    tenantFk('order_items_listing_fk', [t.tenantId, t.listingId], speciesListings),
    check('order_items_kind_check', sql`${t.kind} in ('product','livestock','fee')`),
    check(
      'order_items_source_check',
      sql`num_nonnulls(${t.variantId}, ${t.listingId}) = 1 and (${t.kind} = 'livestock') = (${t.listingId} is not null)
        and (${t.listingId} is null or ${t.quantity} = trunc(${t.quantity}))`,
    ),
    check(
      'order_items_amount_check',
      sql`${t.quantity} > 0 and ${t.unitPrice} >= 0 and ${t.lineTotal} = round(${t.quantity} * ${t.unitPrice})`,
    ),
  ],
);

/**
 * A person invited to order online for a wholesale customer (Milestone 11c, ADR-040). The invitation
 * is a link with a random token (only its hash is kept); accepting ties the signed-in person to the
 * customer record. Several buyers per customer; one active business per person and shop.
 */
export const wholesaleBuyers = pgTable(
  'wholesale_buyers',
  {
    id: id(),
    tenantId: tenantRef(),
    customerId: uuid('customer_id').notNull(),
    email: text('email').notNull(),
    userId: uuid('user_id').references(() => users.id),
    status: text('status').notNull().default('invited'),
    tokenHash: text('token_hash'),
    invitedBy: uuid('invited_by').references(() => users.id),
    invitedAt: timestamp('invited_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('wholesale_buyers_tenant_id_key').on(t.tenantId, t.id),
    unique('wholesale_buyers_token_key').on(t.tokenHash),
    index('wholesale_buyers_customer_idx').on(t.tenantId, t.customerId),
    index('wholesale_buyers_user_idx').on(t.userId),
    uniqueIndex('wholesale_buyers_open_email_key')
      .on(t.tenantId, t.customerId, sql`lower(${t.email})`)
      .where(sql`${t.status} in ('invited','active')`),
    uniqueIndex('wholesale_buyers_active_user_key')
      .on(t.tenantId, t.userId)
      .where(sql`${t.status} = 'active'`),
    tenantFk('wholesale_buyers_customer_fk', [t.tenantId, t.customerId], customers),
    check(
      'wholesale_buyers_status_check',
      sql`${t.status} in ('invited','active','declined','revoked','expired')`,
    ),
    check(
      'wholesale_buyers_state_check',
      sql`(${t.status} = 'invited') = (${t.tokenHash} is not null and ${t.expiresAt} is not null)
        and (${t.status} = 'active') <= (${t.userId} is not null and ${t.acceptedAt} is not null)
        and (${t.status} in ('declined','revoked','expired')) = (${t.endedAt} is not null)`,
    ),
  ],
);

/** A PayMongo checkout for an order (spec "online_payments"). */
export const orderPayments = pgTable(
  'order_payments',
  {
    id: id(),
    tenantId: tenantRef(),
    orderId: uuid('order_id').notNull(),
    provider: text('provider').notNull().default('paymongo'),
    checkoutId: text('checkout_id').notNull(),
    checkoutUrl: text('checkout_url').notNull(),
    status: text('status').notNull().default('pending'),
    amount: money('amount').notNull(),
    paymentId: text('payment_id'),
    method: text('method'),
    providerFee: money('provider_fee'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    refundId: text('refund_id'),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    /** Paid after the order expired or was cancelled: staff refund it. */
    refundDue: boolean('refund_due').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('order_payments_tenant_id_key').on(t.tenantId, t.id),
    unique('order_payments_checkout_key').on(t.provider, t.checkoutId),
    index('order_payments_order_idx').on(t.tenantId, t.orderId),
    foreignKey({
      name: 'order_payments_order_fk',
      columns: [t.tenantId, t.orderId],
      foreignColumns: [orders.tenantId, orders.id],
    }),
    check('order_payments_provider_check', sql`${t.provider} in ('paymongo')`),
    check('order_payments_status_check', sql`${t.status} in ('pending','paid','expired','refunded')`),
    check(
      'order_payments_state_check',
      sql`${t.amount} > 0 and (${t.status} in ('paid','refunded')) = (${t.paymentId} is not null and ${t.paidAt} is not null)
        and (${t.status} = 'refunded') = (${t.refundedAt} is not null)
        and (not ${t.refundDue} or ${t.status} = 'paid')`,
    ),
  ],
);

/** The order's timeline, insert-only (spec "delivery_tracking"). */
export const orderEvents = pgTable(
  'order_events',
  {
    id: id(),
    tenantId: tenantRef(),
    orderId: uuid('order_id').notNull(),
    status: text('status').notNull(),
    note: text('note'),
    actorUserId: userRef('actor_user_id'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('order_events_tenant_id_key').on(t.tenantId, t.id),
    index('order_events_order_idx').on(t.tenantId, t.orderId, t.createdAt),
    foreignKey({
      name: 'order_events_order_fk',
      columns: [t.tenantId, t.orderId],
      foreignColumns: [orders.tenantId, orders.id],
    }),
  ],
);

// Aquarium devices (Milestone 12a, ADR-041) --------------------------------------------------------
// The raw readings, `device_telemetry`, are partitioned by month and live in migration 0046 only
// (drizzle-kit does not create partitioned tables); everything else is here.

const METRIC_SQL = sql.raw(
  `('temperature','ph','ammonia','nitrite','nitrate','gh','kh','salinity','dissolved_oxygen','phosphate','conductivity','water_level','flow','pump_power','leak')`,
);
const sensorValue = (name: string) => numeric(name, { precision: 14, scale: 4 });

/** A business's alert confirmation rules (defaults in IOT_DEFAULTS when there is no row). */
export const iotSettings = pgTable(
  'iot_settings',
  {
    tenantId: tenantRef().primaryKey(),
    confirmReadings: integer('confirm_readings').notNull().default(3),
    secondSensorMinutes: integer('second_sensor_minutes').notNull().default(15),
    manualTestMinutes: integer('manual_test_minutes').notNull().default(120),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'iot_settings_check',
      sql`${t.confirmReadings} between 2 and 10 and ${t.secondSensorMinutes} between 1 and 120
        and ${t.manualTestMinutes} between 10 and 1440`,
    ),
  ],
);

/** A sensor, gateway or controller of the business. `tank_id` is its current place (history in device_assignments). */
export const devices = pgTable(
  'devices',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    transport: text('transport').notNull().default('mqtt'),
    manufacturer: text('manufacturer'),
    model: text('model'),
    serialNumber: text('serial_number'),
    notes: text('notes'),
    status: text('status').notNull().default('active'),
    staleAfterMinutes: integer('stale_after_minutes').notNull().default(15),
    tankId: uuid('tank_id'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }),
    online: boolean('online'),
    firmwareVersion: text('firmware_version'),
    lastStatus: jsonb('last_status'),
    lastStatusAt: timestamp('last_status_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    lastReadingAt: timestamp('last_reading_at', { withTimezone: true }),
    lastFaultReason: text('last_fault_reason'),
    lastFaultMetric: text('last_fault_metric'),
    lastFaultAt: timestamp('last_fault_at', { withTimezone: true }),
    /** The schedule configuration version the device acknowledged or reports running (Milestone 12b). */
    configAppliedVersion: integer('config_applied_version'),
    configAppliedAt: timestamp('config_applied_at', { withTimezone: true }),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('devices_tenant_id_key').on(t.tenantId, t.id),
    index('devices_tank_idx').on(t.tenantId, t.tankId),
    foreignKey({
      name: 'devices_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('devices_kind_check', sql`${t.kind} in ('sensor_node','wifi_sensor','gateway','controller')`),
    check('devices_transport_check', sql`${t.transport} in ('mqtt','http')`),
    check('devices_status_check', sql`${t.status} in ('active','disabled','retired')`),
    check('devices_stale_check', sql`${t.staleAfterMinutes} between 2 and 1440`),
    check('devices_tank_check', sql`(${t.tankId} is null) = (${t.assignedAt} is null)`),
  ],
);

/** A device's secret, stored hashed; one active at a time. Rotating revokes the old one. */
export const deviceCredentials = pgTable(
  'device_credentials',
  {
    id: id(),
    tenantId: tenantRef(),
    deviceId: uuid('device_id').notNull(),
    secretHash: text('secret_hash').notNull(),
    hint: text('hint').notNull(),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: userRef('revoked_by'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (t) => [
    unique('device_credentials_tenant_id_key').on(t.tenantId, t.id),
    unique('device_credentials_secret_key').on(t.secretHash),
    uniqueIndex('device_credentials_active_key')
      .on(t.deviceId)
      .where(sql`${t.revokedAt} is null`),
    foreignKey({
      name: 'device_credentials_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);

/** Where a device was, over time, so a buffered reading is filed under the tank it was on. */
export const deviceAssignments = pgTable(
  'device_assignments',
  {
    id: id(),
    tenantId: tenantRef(),
    deviceId: uuid('device_id').notNull(),
    tankId: uuid('tank_id').notNull(),
    fromAt: timestamp('from_at', { withTimezone: true }).notNull().defaultNow(),
    toAt: timestamp('to_at', { withTimezone: true }),
    assignedBy: userRef('assigned_by'),
    endedBy: userRef('ended_by'),
  },
  (t) => [
    unique('device_assignments_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('device_assignments_open_key')
      .on(t.deviceId)
      .where(sql`${t.toAt} is null`),
    index('device_assignments_device_idx').on(t.tenantId, t.deviceId, t.fromAt),
    foreignKey({
      name: 'device_assignments_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
    foreignKey({
      name: 'device_assignments_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('device_assignments_check', sql`${t.toAt} is null or ${t.toAt} >= ${t.fromAt}`),
  ],
);

/** Insert-only. The latest calibration of a metric before a reading applies its offset to it. */
export const deviceCalibrations = pgTable(
  'device_calibrations',
  {
    id: id(),
    tenantId: tenantRef(),
    deviceId: uuid('device_id').notNull(),
    metric: text('metric').notNull(),
    referenceValue: sensorValue('reference_value').notNull(),
    measuredValue: sensorValue('measured_value').notNull(),
    offsetValue: sensorValue('offset_value').notNull(),
    calibratedAt: timestamp('calibrated_at', { withTimezone: true }).notNull(),
    dueOn: date('due_on'),
    note: text('note'),
    recordedBy: userRef('recorded_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('device_calibrations_tenant_id_key').on(t.tenantId, t.id),
    index('device_calibrations_device_idx').on(t.deviceId, t.metric, t.calibratedAt),
    foreignKey({
      name: 'device_calibrations_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
    check('device_calibrations_metric_check', sql`${t.metric} in ${METRIC_SQL} and ${t.metric} <> 'leak'`),
    check(
      'device_calibrations_offset_check',
      sql`${t.offsetValue} = ${t.referenceValue} - ${t.measuredValue}`,
    ),
  ],
);

/** The shop's limits for metrics that species knowledge does not cover (water level, flow, pump power). */
export const tankSensorLimits = pgTable(
  'tank_sensor_limits',
  {
    tenantId: tenantRef(),
    tankId: uuid('tank_id').notNull(),
    metric: text('metric').notNull(),
    minValue: sensorValue('min_value'),
    maxValue: sensorValue('max_value'),
    updatedBy: userRef('updated_by'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.tankId, t.metric] }),
    foreignKey({
      name: 'tank_sensor_limits_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('tank_sensor_limits_metric_check', sql`${t.metric} in ('water_level','flow','pump_power')`),
    check(
      'tank_sensor_limits_check',
      sql`(${t.minValue} is not null or ${t.maxValue} is not null)
        and (${t.minValue} is null or ${t.maxValue} is null or ${t.minValue} <= ${t.maxValue})`,
    ),
  ],
);

/** Hourly rollup of device_telemetry (UTC hours), kept longer than the raw readings. */
export const deviceTelemetryHourly = pgTable(
  'device_telemetry_hourly',
  {
    tenantId: tenantRef(),
    deviceId: uuid('device_id').notNull(),
    metric: text('metric').notNull(),
    bucket: timestamp('bucket', { withTimezone: true }).notNull(),
    tankId: uuid('tank_id'),
    count: integer('count').notNull(),
    sum: numeric('sum', { precision: 20, scale: 4 }).notNull(),
    minValue: sensorValue('min_value').notNull(),
    maxValue: sensorValue('max_value').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.deviceId, t.metric, t.bucket] }),
    index('device_telemetry_hourly_tenant_idx').on(t.tenantId, t.bucket),
    foreignKey({
      name: 'device_telemetry_hourly_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);

/** Daily rollup by the tank's branch-local date (the tenant's time zone without a tank). Kept. */
export const deviceTelemetryDaily = pgTable(
  'device_telemetry_daily',
  {
    tenantId: tenantRef(),
    deviceId: uuid('device_id').notNull(),
    metric: text('metric').notNull(),
    bucket: date('bucket').notNull(),
    tankId: uuid('tank_id'),
    count: integer('count').notNull(),
    sum: numeric('sum', { precision: 20, scale: 4 }).notNull(),
    minValue: sensorValue('min_value').notNull(),
    maxValue: sensorValue('max_value').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.deviceId, t.metric, t.bucket] }),
    foreignKey({
      name: 'device_telemetry_daily_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);

/**
 * Alerts from devices, opened only by the ingest and freshness functions (migration 0046) once a
 * breach is confirmed. People acknowledge them and resolve them with the action taken.
 */
export const deviceAlerts = pgTable(
  'device_alerts',
  {
    id: id(),
    tenantId: tenantRef(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('open'),
    tankId: uuid('tank_id'),
    deviceId: uuid('device_id'),
    metric: text('metric'),
    direction: text('direction'),
    rangeMin: sensorValue('range_min'),
    rangeMax: sensorValue('range_max'),
    firstValue: sensorValue('first_value'),
    lastValue: sensorValue('last_value'),
    readings: integer('readings').notNull().default(0),
    confirmation: text('confirmation').notNull(),
    unverifiedSensor: boolean('unverified_sensor').notNull().default(false),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    lastReadingAt: timestamp('last_reading_at', { withTimezone: true }),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgedBy: userRef('acknowledged_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: userRef('resolved_by'),
    resolutionNote: text('resolution_note'),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('device_alerts_tenant_id_key').on(t.tenantId, t.id),
    index('device_alerts_status_idx').on(t.tenantId, t.status, t.openedAt),
    index('device_alerts_tank_idx').on(t.tenantId, t.tankId, t.openedAt),
    uniqueIndex('device_alerts_active_reading_key')
      .on(t.tankId, t.metric)
      .where(sql`${t.status} in ('open','acknowledged') and ${t.kind} in ('threshold','leak')`),
    uniqueIndex('device_alerts_active_no_data_key')
      .on(t.deviceId)
      .where(sql`${t.status} in ('open','acknowledged') and ${t.kind} = 'no_data'`),
    foreignKey({
      name: 'device_alerts_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    foreignKey({
      name: 'device_alerts_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
    check('device_alerts_kind_check', sql`${t.kind} in ('threshold','leak','no_data')`),
    check('device_alerts_status_check', sql`${t.status} in ('open','acknowledged','resolved')`),
    check(
      'device_alerts_confirmation_check',
      sql`${t.confirmation} in ('consecutive','second_sensor','manual_test','freshness')`,
    ),
    check('device_alerts_metric_check', sql`${t.metric} is null or ${t.metric} in ${METRIC_SQL}`),
    check('device_alerts_direction_check', sql`${t.direction} is null or ${t.direction} in ('low','high')`),
    check(
      'device_alerts_shape_check',
      sql`(${t.kind} = 'no_data') = (${t.metric} is null) and (${t.kind} <> 'no_data' or ${t.deviceId} is not null)`,
    ),
    check(
      'device_alerts_resolved_check',
      sql`(${t.status} = 'resolved') = (${t.resolvedAt} is not null)
        and (${t.status} <> 'resolved' or ${t.resolutionNote} is not null)
        and (${t.status} = 'open' or ${t.acknowledgedAt} is not null or ${t.status} = 'resolved')`,
    ),
  ],
);

// Equipment control (Milestone 12b, ADR-042) -------------------------------------------------------
// Commands are created, delivered, acknowledged and expired only by the definer functions in
// migration 0048; limits in CHECK constraints are the hard limits in packages/contracts/src/iot-control.ts.

/** A light, feeder or pump a device controls, with its safety limits and its last reported state. */
export const deviceOutputs = pgTable(
  'device_outputs',
  {
    id: id(),
    tenantId: tenantRef(),
    deviceId: uuid('device_id').notNull(),
    key: text('key').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull().default('active'),
    maxBrightness: integer('max_brightness'),
    maxPortions: integer('max_portions'),
    dailyPortions: integer('daily_portions'),
    minSwitchSeconds: integer('min_switch_seconds'),
    stateOn: boolean('state_on'),
    stateBrightness: integer('state_brightness'),
    override: boolean('override').notNull().default(false),
    stateAt: timestamp('state_at', { withTimezone: true }),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('device_outputs_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('device_outputs_key_key')
      .on(t.deviceId, t.key)
      .where(sql`${t.status} = 'active'`),
    foreignKey({
      name: 'device_outputs_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
    check('device_outputs_kind_check', sql`${t.kind} in ('light','feeder','pump')`),
    check('device_outputs_status_check', sql`${t.status} in ('active','removed')`),
    check('device_outputs_key_check', sql`${t.key} ~ '^[a-z0-9_-]{1,32}$'`),
    check(
      'device_outputs_limits_check',
      sql`case ${t.kind}
        when 'light' then ${t.maxBrightness} between 1 and 100
          and ${t.maxPortions} is null and ${t.dailyPortions} is null and ${t.minSwitchSeconds} is null
        when 'feeder' then ${t.maxPortions} between 1 and 10 and ${t.dailyPortions} between 1 and 20
          and ${t.maxPortions} <= ${t.dailyPortions} and ${t.maxBrightness} is null and ${t.minSwitchSeconds} is null
        else ${t.minSwitchSeconds} between 30 and 3600
          and ${t.maxBrightness} is null and ${t.maxPortions} is null and ${t.dailyPortions} is null end`,
    ),
    check(
      'device_outputs_state_check',
      sql`${t.stateBrightness} is null or ${t.stateBrightness} between 0 and 100`,
    ),
  ],
);

/** Schedules sent to a device, one insert-only row per version; the device runs them itself. */
export const deviceConfigs = pgTable(
  'device_configs',
  {
    id: id(),
    tenantId: tenantRef(),
    deviceId: uuid('device_id').notNull(),
    version: integer('version').notNull(),
    timezone: text('timezone').notNull(),
    /** {lights: [{outputId, output, on, off, brightness}], feedings: [{outputId, output, at, portions}]} */
    schedules: jsonb('schedules').notNull(),
    commandId: uuid('command_id'),
    createdBy: userRef('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('device_configs_tenant_id_key').on(t.tenantId, t.id),
    unique('device_configs_version_key').on(t.deviceId, t.version),
    foreignKey({
      name: 'device_configs_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
    check('device_configs_version_check', sql`${t.version} >= 1`),
  ],
);

/** A command to a device: who or what asked, the delivery and the device's answer. */
export const deviceCommands = pgTable(
  'device_commands',
  {
    id: id(),
    tenantId: tenantRef(),
    deviceId: uuid('device_id').notNull(),
    outputId: uuid('output_id'),
    kind: text('kind').notNull(),
    params: jsonb('params').notNull(),
    source: text('source').notNull(),
    ruleId: uuid('rule_id'),
    alertId: uuid('alert_id'),
    requestedBy: userRef('requested_by'),
    status: text('status').notNull().default('pending'),
    reason: text('reason'),
    result: jsonb('result'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('device_commands_tenant_id_key').on(t.tenantId, t.id),
    index('device_commands_device_idx').on(t.tenantId, t.deviceId, t.createdAt),
    index('device_commands_output_idx').on(t.outputId, t.createdAt),
    index('device_commands_open_idx')
      .on(t.createdAt)
      .where(sql`${t.status} in ('pending','sent')`),
    foreignKey({
      name: 'device_commands_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
    foreignKey({
      name: 'device_commands_output_fk',
      columns: [t.tenantId, t.outputId],
      foreignColumns: [deviceOutputs.tenantId, deviceOutputs.id],
    }),
    foreignKey({
      name: 'device_commands_alert_fk',
      columns: [t.tenantId, t.alertId],
      foreignColumns: [deviceAlerts.tenantId, deviceAlerts.id],
    }),
    check(
      'device_commands_kind_check',
      sql`${t.kind} in ('light.set','feeder.dispense','pump.set','config.apply')`,
    ),
    check('device_commands_shape_check', sql`(${t.kind} = 'config.apply') = (${t.outputId} is null)`),
    check('device_commands_source_check', sql`${t.source} in ('person','automation')`),
    check(
      'device_commands_status_check',
      sql`${t.status} in ('pending','sent','acknowledged','rejected','failed','expired')`,
    ),
    check('device_commands_who_check', sql`(${t.source} = 'automation') = (${t.ruleId} is not null)`),
  ],
);

/** A person's choice that a confirmed alert on a tank acts on equipment (12b: leak → pumps off). */
export const automationRules = pgTable(
  'automation_rules',
  {
    id: id(),
    tenantId: tenantRef(),
    tankId: uuid('tank_id').notNull(),
    kind: text('kind').notNull(),
    enabled: boolean('enabled').notNull(),
    updatedBy: userRef('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('automation_rules_tenant_id_key').on(t.tenantId, t.id),
    unique('automation_rules_tank_kind_key').on(t.tankId, t.kind),
    foreignKey({
      name: 'automation_rules_tank_fk',
      columns: [t.tenantId, t.tankId],
      foreignColumns: [tanks.tenantId, tanks.id],
    }),
    check('automation_rules_kind_check', sql`${t.kind} in ('leak_pumps_off')`),
  ],
);

/** The firmware version a business approves for a device manufacturer and model. */
export const firmwareApprovals = pgTable(
  'firmware_approvals',
  {
    id: id(),
    tenantId: tenantRef(),
    manufacturer: text('manufacturer').notNull(),
    model: text('model').notNull(),
    version: text('version').notNull(),
    note: text('note'),
    approvedBy: userRef('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('firmware_approvals_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('firmware_approvals_model_key').on(
      t.tenantId,
      sql`lower(${t.manufacturer})`,
      sql`lower(${t.model})`,
    ),
  ],
);

/** Every firmware version a device reported, in order (insert-only). */
export const deviceFirmware = pgTable(
  'device_firmware',
  {
    id: id(),
    tenantId: tenantRef(),
    deviceId: uuid('device_id').notNull(),
    version: text('version').notNull(),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('device_firmware_tenant_id_key').on(t.tenantId, t.id),
    index('device_firmware_device_idx').on(t.deviceId, t.reportedAt),
    foreignKey({
      name: 'device_firmware_device_fk',
      columns: [t.tenantId, t.deviceId],
      foreignColumns: [devices.tenantId, devices.id],
    }),
  ],
);
