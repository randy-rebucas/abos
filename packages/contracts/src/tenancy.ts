import { z } from 'zod';
import { PERMISSION_KEYS, type Permission } from './permissions.js';
import { code, countryCode, currencyCode, email, isoDateTime, slug, timeZone, uuid } from './common.js';

const name = z.string().trim().min(1).max(120);

// Tenants ---------------------------------------------------------------------------------------

export const tenantStatus = z.enum(['active', 'suspended']);

export const createTenantRequest = z.object({
  name,
  slug,
  country: countryCode.default('PH'),
  baseCurrency: currencyCode.default('PHP'),
  timezone: timeZone.default('Asia/Manila'),
  /** The first branch, created with the tenant. */
  branch: z
    .object({ code: code.default('MAIN'), name: name.default('Main branch') })
    .default({ code: 'MAIN', name: 'Main branch' }),
});

export const tenant = z.object({
  id: uuid,
  name: z.string(),
  slug: z.string(),
  status: tenantStatus,
  country: z.string(),
  baseCurrency: z.string(),
  timezone: z.string(),
  createdAt: isoDateTime,
});

export const updateTenantSettingsRequest = z
  .object({ name, country: countryCode, baseCurrency: currencyCode, timezone: timeZone })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

/** The caller's view of one tenant: the tenant, what they may do, and which branches they see. */
export const tenantContext = z.object({
  tenant,
  /** member: through a membership. support: platform support staff with a time-limited, read-only grant. */
  access: z.enum(['member', 'support']),
  membership: z.object({ id: uuid, isOwner: z.boolean(), allBranches: z.boolean() }).nullable(),
  supportAccessExpiresAt: isoDateTime.nullable(),
  permissions: z.array(z.string()),
  /** Features the plan includes right now (none when the subscription is not live). */
  features: z.array(z.string()),
  branches: z.array(z.object({ id: uuid, code: z.string(), name: z.string() })),
});

export const tenantList = z.object({
  items: z.array(tenant.extend({ isOwner: z.boolean() })),
});

// Branches and warehouses -----------------------------------------------------------------------

export const recordStatus = z.enum(['active', 'archived']);

export const branch = z.object({
  id: uuid,
  code: z.string(),
  name: z.string(),
  timezone: z.string(),
  address: z.string().nullable(),
  tinBranchCode: z.string().nullable(),
  status: recordStatus,
  createdAt: isoDateTime,
});

export const createBranchRequest = z.object({
  code,
  name,
  timezone: timeZone.optional(),
  address: z.string().trim().max(500).nullable().optional(),
  /** BIR branch code, the last digits of the TIN (ADR-012). */
  tinBranchCode: z
    .string()
    .trim()
    .regex(/^\d{3,5}$/)
    .nullable()
    .optional(),
});

export const updateBranchRequest = createBranchRequest
  .omit({ code: true })
  .extend({ status: recordStatus })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const warehouseKind = z.enum(['store', 'warehouse', 'van', 'breeding']);

export const warehouse = z.object({
  id: uuid,
  branchId: uuid.nullable(),
  code: z.string(),
  name: z.string(),
  kind: warehouseKind,
  status: recordStatus,
  createdAt: isoDateTime,
});

export const createWarehouseRequest = z.object({
  branchId: uuid.nullable().default(null),
  code,
  name,
  kind: warehouseKind.default('store'),
});

export const updateWarehouseRequest = z
  .object({ name, kind: warehouseKind, status: recordStatus, branchId: uuid.nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

// Roles and permissions -------------------------------------------------------------------------

export const permissionKey = z.enum(PERMISSION_KEYS as [Permission, ...Permission[]]);

export const permissionInfo = z.object({ key: z.string(), module: z.string(), description: z.string() });
export const permissionList = z.object({ items: z.array(permissionInfo) });

export const role = z.object({
  id: uuid,
  key: z.string().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  isSystem: z.boolean(),
  permissions: z.array(z.string()),
  memberCount: z.number().int(),
});
export const roleList = z.object({ items: z.array(role) });

export const createRoleRequest = z.object({
  name,
  description: z.string().trim().max(500).nullable().optional(),
  permissions: z.array(permissionKey).max(500),
});
export const updateRoleRequest = createRoleRequest
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

// Members and invitations -----------------------------------------------------------------------

export const memberStatus = z.enum(['active', 'suspended']);

export const member = z.object({
  id: uuid,
  userId: uuid,
  name: z.string(),
  email: z.string(),
  status: memberStatus,
  isOwner: z.boolean(),
  allBranches: z.boolean(),
  branchIds: z.array(uuid),
  roleIds: z.array(uuid),
  joinedAt: isoDateTime,
});
export const memberList = z.object({ items: z.array(member) });

export const updateMemberRequest = z
  .object({
    status: memberStatus,
    roleIds: z.array(uuid).max(50),
    allBranches: z.boolean(),
    branchIds: z.array(uuid).max(500),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const invitationStatus = z.enum(['pending', 'accepted', 'revoked']);

export const invitation = z.object({
  id: uuid,
  email: z.string(),
  status: invitationStatus,
  roleIds: z.array(uuid),
  allBranches: z.boolean(),
  branchIds: z.array(uuid),
  expiresAt: isoDateTime,
  createdAt: isoDateTime,
});
export const invitationList = z.object({ items: z.array(invitation) });

export const createInvitationRequest = z.object({
  email,
  roleIds: z.array(uuid).max(50).default([]),
  allBranches: z.boolean().default(false),
  branchIds: z.array(uuid).max(500).default([]),
});

export const invitationTokenRequest = z.object({ token: z.string().min(16).max(200) });
export const invitationPreview = z.object({
  tenantName: z.string(),
  email: z.string(),
  expiresAt: isoDateTime,
});
export const acceptInvitationResponse = z.object({ tenantId: uuid });

// Audit -----------------------------------------------------------------------------------------

export const auditEntry = z.object({
  id: uuid,
  action: z.string(),
  entityType: z.string(),
  entityId: uuid.nullable(),
  actor: z.object({ id: uuid, name: z.string(), email: z.string() }).nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: isoDateTime,
});

export const auditQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  entityType: z.string().max(60).optional(),
});

export const auditPage = z.object({ items: z.array(auditEntry), nextCursor: z.string().nullable() });

export type CreateTenantRequest = z.infer<typeof createTenantRequest>;
export type Tenant = z.infer<typeof tenant>;
export type TenantContext = z.infer<typeof tenantContext>;
export type Branch = z.infer<typeof branch>;
export type Warehouse = z.infer<typeof warehouse>;
export type Role = z.infer<typeof role>;
export type Member = z.infer<typeof member>;
export type Invitation = z.infer<typeof invitation>;
export type AuditEntry = z.infer<typeof auditEntry>;
