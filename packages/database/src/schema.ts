import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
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
  (t) => [check('platform_staff_role_check', sql`${t.role} in ('platform_admin', 'support', 'billing')`)],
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
