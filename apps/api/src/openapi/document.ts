import * as c from '@abos/contracts';
import { z } from 'zod';

/**
 * Every API route, documented from the same Zod schemas the API validates with.
 * A test fails if a registered route is missing here or a listed route does not exist.
 */
export interface RouteDoc {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** OpenAPI form, under /api/v1: `/tenants/{id}`. */
  path: string;
  summary: string;
  tag:
    | 'auth'
    | 'tenants'
    | 'locations'
    | 'members'
    | 'access'
    | 'audit'
    | 'billing'
    | 'catalog'
    | 'inventory'
    | 'procurement'
    | 'imports'
    | 'pos'
    | 'customers'
    | 'finance'
    | 'livestock'
    | 'care'
    | 'breeding'
    | 'ai'
    | 'knowledge'
    | 'platform'
    | 'customer-app'
    | 'services'
    | 'commerce'
    | 'iot'
    | 'system';
  /**
   * public: no token; user: signed in; tenant: signed in, X-Tenant-Id (or the path id) and membership;
   * platform: platform staff with an MFA-verified session (ADR-006). device: HTTP Basic with a device's
   * id and secret (ADR-041).
   */
  auth: 'public' | 'user' | 'tenant' | 'platform' | 'device';
  permission?: c.Permission | readonly c.Permission[] | c.PlatformPermission;
  /** The route refuses a request without an Idempotency-Key header. */
  idempotent?: boolean;
  /** The plan feature the route needs (ADR-019). */
  feature?: c.Feature;
  body?: z.ZodType;
  /** The body is a file of one of these types, not JSON. */
  upload?: readonly string[];
  query?: z.ZodType;
  response?: z.ZodType;
  /** The response is a file of one of these types, not JSON. */
  download?: readonly string[];
  status: number;
}

const ok = z.object({ status: z.string() });
const idParam = [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }];

export const ROUTES: RouteDoc[] = [
  {
    method: 'get',
    path: '/health',
    summary: 'Readiness check',
    tag: 'system',
    auth: 'public',
    response: ok,
    status: 200,
  },
  {
    method: 'get',
    path: '/openapi.json',
    summary: 'This document',
    tag: 'system',
    auth: 'public',
    status: 200,
  },
  {
    method: 'get',
    path: '/setup',
    summary: 'Whether first-run setup (the first super admin) is still needed',
    tag: 'system',
    auth: 'public',
    response: c.setupStatus,
    status: 200,
  },
  {
    method: 'post',
    path: '/setup',
    summary: 'Create the first super admin with the setup code; sends a verification email',
    tag: 'system',
    auth: 'public',
    body: c.setupRequest,
    response: ok,
    status: 202,
  },

  {
    method: 'post',
    path: '/auth/register',
    summary: 'Create an account and send a verification email',
    tag: 'auth',
    auth: 'public',
    body: c.registerRequest,
    response: ok,
    status: 202,
  },
  {
    method: 'post',
    path: '/auth/verify-email',
    summary: 'Confirm an email address with the emailed token',
    tag: 'auth',
    auth: 'public',
    body: c.verifyEmailRequest,
    status: 204,
  },
  {
    method: 'post',
    path: '/auth/resend-verification',
    summary: 'Send the verification email again',
    tag: 'auth',
    auth: 'user',
    status: 204,
  },
  {
    method: 'post',
    path: '/auth/login',
    summary: 'Sign in with email and password',
    tag: 'auth',
    auth: 'public',
    body: c.loginRequest,
    response: c.loginResponse,
    status: 200,
  },
  {
    method: 'post',
    path: '/auth/mfa/verify',
    summary: 'Complete sign-in with a TOTP or recovery code',
    tag: 'auth',
    auth: 'public',
    body: c.mfaVerifyRequest,
    response: c.loginResponse,
    status: 200,
  },
  {
    method: 'post',
    path: '/auth/refresh',
    summary: 'Rotate the refresh token and get a new access token',
    tag: 'auth',
    auth: 'public',
    body: c.refreshRequest,
    response: c.tokenResponse,
    status: 200,
  },
  {
    method: 'post',
    path: '/auth/logout',
    summary: 'End the current session',
    tag: 'auth',
    auth: 'user',
    status: 204,
  },
  {
    method: 'get',
    path: '/auth/me',
    summary: 'The signed-in user, session and memberships',
    tag: 'auth',
    auth: 'user',
    response: c.meResponse,
    status: 200,
  },
  {
    method: 'post',
    path: '/auth/password-reset/request',
    summary: 'Email a password reset link if the account exists',
    tag: 'auth',
    auth: 'public',
    body: c.passwordResetRequest,
    response: ok,
    status: 202,
  },
  {
    method: 'post',
    path: '/auth/password-reset/confirm',
    summary: 'Set a new password with the emailed token; ends all sessions',
    tag: 'auth',
    auth: 'public',
    body: c.passwordResetConfirm,
    status: 204,
  },
  {
    method: 'post',
    path: '/auth/password',
    summary: 'Change the password; ends other sessions',
    tag: 'auth',
    auth: 'user',
    body: c.changePasswordRequest,
    status: 204,
  },
  {
    method: 'post',
    path: '/auth/mfa/setup',
    summary: 'Start two-step verification setup',
    tag: 'auth',
    auth: 'user',
    response: c.mfaSetupResponse,
    status: 200,
  },
  {
    method: 'post',
    path: '/auth/mfa/enable',
    summary: 'Confirm setup with a code; returns recovery codes once',
    tag: 'auth',
    auth: 'user',
    body: c.mfaEnableRequest,
    response: c.mfaEnableResponse,
    status: 200,
  },
  {
    method: 'post',
    path: '/auth/mfa/disable',
    summary: 'Turn off two-step verification',
    tag: 'auth',
    auth: 'user',
    body: c.mfaDisableRequest,
    status: 204,
  },
  {
    method: 'get',
    path: '/auth/sessions',
    summary: 'Active sessions of the signed-in user',
    tag: 'auth',
    auth: 'user',
    response: c.sessionList,
    status: 200,
  },
  {
    method: 'delete',
    path: '/auth/sessions/{id}',
    summary: 'Sign out one session',
    tag: 'auth',
    auth: 'user',
    status: 204,
  },

  {
    method: 'get',
    path: '/tenants',
    summary: 'Businesses the user belongs to',
    tag: 'tenants',
    auth: 'user',
    response: c.tenantList,
    status: 200,
  },
  {
    method: 'post',
    path: '/tenants',
    summary: 'Create a business; the caller becomes its owner',
    tag: 'tenants',
    auth: 'user',
    body: c.createTenantRequest,
    response: c.tenant,
    status: 201,
  },
  {
    method: 'get',
    path: '/tenants/{id}',
    summary: "The caller's context in a business: permissions and branches",
    tag: 'tenants',
    auth: 'tenant',
    response: c.tenantContext,
    status: 200,
  },
  {
    method: 'patch',
    path: '/tenants/{id}/settings',
    summary: 'Change business settings',
    tag: 'tenants',
    auth: 'tenant',
    permission: 'tenant.settings.manage',
    body: c.updateTenantSettingsRequest,
    response: c.tenant,
    status: 200,
  },

  {
    method: 'get',
    path: '/branches',
    summary: 'Branches visible to the caller',
    tag: 'locations',
    auth: 'tenant',
    response: z.object({ items: z.array(c.branch) }),
    status: 200,
  },
  {
    method: 'post',
    path: '/branches',
    summary: 'Create a branch',
    tag: 'locations',
    auth: 'tenant',
    permission: 'branches.manage',
    body: c.createBranchRequest,
    response: c.branch,
    status: 201,
  },
  {
    method: 'patch',
    path: '/branches/{id}',
    summary: 'Edit or archive a branch',
    tag: 'locations',
    auth: 'tenant',
    permission: 'branches.manage',
    body: c.updateBranchRequest,
    response: c.branch,
    status: 200,
  },
  {
    method: 'get',
    path: '/warehouses',
    summary: 'Warehouses and stock locations visible to the caller',
    tag: 'locations',
    auth: 'tenant',
    response: z.object({ items: z.array(c.warehouse) }),
    status: 200,
  },
  {
    method: 'post',
    path: '/warehouses',
    summary: 'Create a warehouse or stock location',
    tag: 'locations',
    auth: 'tenant',
    permission: 'warehouses.manage',
    body: c.createWarehouseRequest,
    response: c.warehouse,
    status: 201,
  },
  {
    method: 'patch',
    path: '/warehouses/{id}',
    summary: 'Edit or archive a warehouse',
    tag: 'locations',
    auth: 'tenant',
    permission: 'warehouses.manage',
    body: c.updateWarehouseRequest,
    response: c.warehouse,
    status: 200,
  },

  {
    method: 'get',
    path: '/members',
    summary: 'People in the business',
    tag: 'members',
    auth: 'tenant',
    permission: ['members.read', 'members.manage'],
    response: c.memberList,
    status: 200,
  },
  {
    method: 'patch',
    path: '/members/{id}',
    summary: "Change a member's roles, branches or status",
    tag: 'members',
    auth: 'tenant',
    permission: 'members.manage',
    body: c.updateMemberRequest,
    response: c.member,
    status: 200,
  },
  {
    method: 'delete',
    path: '/members/{id}',
    summary: 'Remove a member',
    tag: 'members',
    auth: 'tenant',
    permission: 'members.manage',
    status: 204,
  },
  {
    method: 'get',
    path: '/invitations',
    summary: 'Invitations sent by the business',
    tag: 'members',
    auth: 'tenant',
    permission: 'members.manage',
    response: c.invitationList,
    status: 200,
  },
  {
    method: 'post',
    path: '/invitations',
    summary: 'Invite someone by email',
    tag: 'members',
    auth: 'tenant',
    permission: 'members.manage',
    body: c.createInvitationRequest,
    response: c.invitation,
    status: 201,
  },
  {
    method: 'post',
    path: '/invitations/{id}/revoke',
    summary: 'Revoke a pending invitation',
    tag: 'members',
    auth: 'tenant',
    permission: 'members.manage',
    status: 204,
  },
  {
    method: 'get',
    path: '/invitations/preview',
    summary: 'What an invitation link is for, before signing in',
    tag: 'members',
    auth: 'public',
    query: c.invitationTokenRequest,
    response: c.invitationPreview,
    status: 200,
  },
  {
    method: 'post',
    path: '/invitations/accept',
    summary: 'Join a business with an invitation token',
    tag: 'members',
    auth: 'user',
    body: c.invitationTokenRequest,
    response: c.acceptInvitationResponse,
    status: 200,
  },

  {
    method: 'get',
    path: '/permissions',
    summary: 'The permission catalog',
    tag: 'access',
    auth: 'user',
    response: c.permissionList,
    status: 200,
  },
  {
    method: 'get',
    path: '/roles',
    summary: 'Roles in the business with their permissions',
    tag: 'access',
    auth: 'tenant',
    response: c.roleList,
    status: 200,
  },
  {
    method: 'post',
    path: '/roles',
    summary: 'Create a custom role',
    tag: 'access',
    auth: 'tenant',
    permission: 'roles.manage',
    body: c.createRoleRequest,
    response: c.role,
    status: 201,
  },
  {
    method: 'patch',
    path: '/roles/{id}',
    summary: 'Edit a custom role',
    tag: 'access',
    auth: 'tenant',
    permission: 'roles.manage',
    body: c.updateRoleRequest,
    response: c.role,
    status: 200,
  },
  {
    method: 'delete',
    path: '/roles/{id}',
    summary: 'Delete an unused custom role',
    tag: 'access',
    auth: 'tenant',
    permission: 'roles.manage',
    status: 204,
  },

  {
    method: 'get',
    path: '/audit-logs',
    summary: 'The audit log, newest first',
    tag: 'audit',
    auth: 'tenant',
    permission: 'audit.read',
    query: c.auditQuery,
    response: c.auditPage,
    status: 200,
  },
  {
    method: 'get',
    path: '/subscription',
    summary: 'The plan, subscription state, features, limits and usage',
    tag: 'billing',
    auth: 'tenant',
    permission: 'billing.read',
    response: c.subscriptionView,
    status: 200,
  },
  {
    method: 'get',
    path: '/plans',
    summary: 'Public plans, for comparison',
    tag: 'billing',
    auth: 'user',
    response: c.planList,
    status: 200,
  },

  {
    method: 'get',
    path: '/product-categories',
    summary: 'Product categories',
    tag: 'catalog',
    auth: 'tenant',
    feature: 'inventory',
    response: c.categoryList,
    status: 200,
  },
  {
    method: 'post',
    path: '/product-categories',
    summary: 'Create a category',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    body: c.createCategoryRequest,
    response: c.category,
    status: 201,
  },
  {
    method: 'patch',
    path: '/product-categories/{id}',
    summary: 'Rename, move or archive a category',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    body: c.updateCategoryRequest,
    response: c.category,
    status: 200,
  },
  {
    method: 'get',
    path: '/products',
    summary: 'Search products by name, brand, SKU, barcode or category',
    tag: 'catalog',
    auth: 'tenant',
    feature: 'inventory',
    query: c.productQuery,
    response: c.productPage,
    status: 200,
  },
  {
    method: 'post',
    path: '/products',
    summary: 'Create a product with its variants and barcodes',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    body: c.createProductRequest,
    response: c.product,
    status: 201,
  },
  {
    method: 'get',
    path: '/products/{id}',
    summary: 'A product with variants, barcodes, branch prices and image links',
    tag: 'catalog',
    auth: 'tenant',
    feature: 'inventory',
    response: c.product,
    status: 200,
  },
  {
    method: 'patch',
    path: '/products/{id}',
    summary: 'Edit or archive a product',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    body: c.updateProductRequest,
    response: c.product,
    status: 200,
  },
  {
    method: 'post',
    path: '/products/{id}/variants',
    summary: 'Add a variant',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    body: c.createVariantRequest,
    response: c.product,
    status: 201,
  },
  {
    method: 'post',
    path: '/products/{id}/images',
    summary: 'Upload an image (the body is the file: JPEG, PNG or WebP, at most 5 MB)',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    upload: c.PRODUCT_IMAGE_TYPES,
    response: c.product,
    status: 201,
  },
  {
    method: 'delete',
    path: '/product-images/{id}',
    summary: 'Remove an image',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    response: c.product,
    status: 200,
  },
  {
    method: 'patch',
    path: '/product-variants/{id}',
    summary: 'Edit, reprice or archive a variant',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    body: c.updateVariantRequest,
    response: c.product,
    status: 200,
  },
  {
    method: 'post',
    path: '/product-variants/{id}/barcodes',
    summary: 'Add a barcode, or generate an in-store EAN-13',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    body: c.addBarcodeRequest,
    response: c.product,
    status: 201,
  },
  {
    method: 'post',
    path: '/product-variants/{id}/branch-prices',
    summary: "Set or clear a branch's own price for a variant",
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    body: c.setBranchPriceRequest,
    response: c.product,
    status: 200,
  },
  {
    method: 'delete',
    path: '/product-barcodes/{id}',
    summary: 'Remove a barcode',
    tag: 'catalog',
    auth: 'tenant',
    permission: 'catalog.manage',
    feature: 'inventory',
    response: c.product,
    status: 200,
  },

  {
    method: 'get',
    path: '/platform/me',
    summary: "The caller's platform role and permissions",
    tag: 'platform',
    auth: 'platform',
    response: c.platformMe,
    status: 200,
  },
  {
    method: 'get',
    path: '/platform/tenants',
    summary: 'Every tenant, with plan and subscription state',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.tenants.read',
    query: c.platformTenantQuery,
    response: c.platformTenantPage,
    status: 200,
  },
  {
    method: 'get',
    path: '/platform/tenants/{id}',
    summary: 'A tenant: subscription, features, usage and overrides',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.tenants.read',
    response: c.platformTenantDetail,
    status: 200,
  },
  {
    method: 'post',
    path: '/platform/tenants/{id}/suspend',
    summary: 'Suspend a tenant',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.tenants.manage',
    body: c.suspendTenantRequest,
    response: c.platformTenantDetail,
    status: 200,
  },
  {
    method: 'post',
    path: '/platform/tenants/{id}/reactivate',
    summary: 'Reactivate a suspended tenant',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.tenants.manage',
    response: c.platformTenantDetail,
    status: 200,
  },
  {
    method: 'patch',
    path: '/platform/tenants/{id}/subscription',
    summary: "Change a tenant's plan, status, billing cycle, trial end or paid-through date",
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.subscriptions.manage',
    body: c.updateSubscriptionRequest,
    response: c.platformTenantDetail,
    status: 200,
  },
  {
    method: 'post',
    path: '/platform/tenants/{id}/overrides',
    summary: 'Set a feature or limit override (add-on or exception) for a tenant',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.subscriptions.manage',
    body: c.createOverrideRequest,
    response: c.platformTenantDetail,
    status: 200,
  },
  {
    method: 'delete',
    path: '/platform/overrides/{id}',
    summary: 'Remove an override',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.subscriptions.manage',
    status: 204,
  },
  {
    method: 'post',
    path: '/platform/tenants/{id}/support-access',
    summary: 'Open a tenant read-only for support, with a reason, for at most 4 hours',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.support.access',
    body: c.createSupportAccessRequest,
    response: c.supportAccess,
    status: 201,
  },
  {
    method: 'get',
    path: '/platform/support-access',
    summary: "The caller's support access grants from the last day",
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.support.access',
    response: c.supportAccessList,
    status: 200,
  },
  {
    method: 'post',
    path: '/platform/support-access/{id}/revoke',
    summary: 'End a support access grant early',
    tag: 'platform',
    auth: 'platform',
    status: 204,
  },
  {
    method: 'get',
    path: '/platform/plans',
    summary: 'Every plan, with entitlements',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.tenants.read',
    response: c.planList,
    status: 200,
  },
  {
    method: 'post',
    path: '/platform/plans',
    summary: 'Create a plan',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.plans.manage',
    body: c.createPlanRequest,
    response: c.plan,
    status: 201,
  },
  {
    method: 'patch',
    path: '/platform/plans/{id}',
    summary: 'Edit a plan, its prices and entitlements, or make it the trial plan',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.plans.manage',
    body: c.updatePlanRequest,
    response: c.plan,
    status: 200,
  },
  {
    method: 'get',
    path: '/platform/audit-logs',
    summary: 'The platform audit log, newest first',
    tag: 'platform',
    auth: 'platform',
    permission: 'platform.audit.read',
    query: c.auditQuery,
    response: c.auditPage,
    status: 200,
  },
];

// Milestone 3: inventory, procurement and import ---------------------------------------------------
type M3 = Omit<RouteDoc, 'method' | 'path' | 'summary' | 'tag' | 'auth' | 'status'> & { status?: number };
const route =
  (tag: RouteDoc['tag'], feature: c.Feature) =>
  (method: RouteDoc['method'], path: string, summary: string, extra: M3): RouteDoc => ({
    method,
    path,
    summary,
    tag,
    auth: 'tenant',
    feature,
    status: method === 'post' ? 201 : 200,
    ...extra,
  });
const inv = route('inventory', 'inventory');
const proc = route('procurement', 'procurement');
const RECEIVE = 'procurement.receive' as const;
const MANAGE = 'procurement.manage' as const;
const READ = 'procurement.read' as const;

ROUTES.push(
  inv('get', '/inventory/stock', 'Stock levels per variant and warehouse', {
    permission: 'inventory.read',
    query: c.stockQuery,
    response: c.stockLevelPage,
  }),
  inv('get', '/inventory/products/{id}', "A product's stock by variant, warehouse and lot", {
    permission: 'inventory.read',
    response: c.productStock,
  }),
  inv('get', '/inventory/lots', 'Lots expiring within a number of days (expired included)', {
    permission: 'inventory.read',
    query: c.lotQuery,
    response: c.lotStockList,
  }),
  inv('get', '/inventory/valuation', 'Stock value at weighted average cost, by warehouse and category', {
    permission: 'inventory.read',
    query: c.valuationQuery,
    response: c.valuation,
  }),
  inv('get', '/inventory/movements', 'The stock ledger, newest first', {
    permission: 'inventory.read',
    query: c.movementQuery,
    response: c.movementPage,
  }),
  inv('post', '/inventory/reorder-levels', 'Set or clear a reorder level for a variant in a warehouse', {
    permission: 'inventory.adjust',
    body: c.setReorderLevelRequest,
    status: 204,
  }),
  inv('get', '/inventory/reorder-suggestions', 'What to order: variants at or below their reorder level', {
    permission: 'inventory.read',
    query: c.reorderQuery,
    response: c.reorderSuggestionList,
  }),
  inv('get', '/inventory/adjustments', 'Stock adjustments, newest first', {
    permission: 'inventory.read',
    query: c.documentQuery,
    response: c.adjustmentPage,
  }),
  inv('post', '/inventory/adjustments', 'Post a stock adjustment or opening stock', {
    permission: 'inventory.adjust',
    body: c.createAdjustmentRequest,
    response: c.adjustment,
  }),
  inv('get', '/inventory/adjustments/{id}', 'An adjustment and its movements', {
    permission: 'inventory.read',
    response: c.adjustment,
  }),
  inv('get', '/inventory/transfers', 'Stock transfers, newest first', {
    permission: 'inventory.read',
    query: c.documentQuery,
    response: c.transferPage,
  }),
  inv('post', '/inventory/transfers', 'Draft a transfer between two warehouses', {
    permission: 'inventory.transfer',
    body: c.createTransferRequest,
    response: c.transfer,
  }),
  inv('get', '/inventory/transfers/{id}', 'A transfer', {
    permission: 'inventory.read',
    response: c.transfer,
  }),
  inv('patch', '/inventory/transfers/{id}', 'Edit a draft transfer', {
    permission: 'inventory.transfer',
    body: c.updateTransferRequest,
    response: c.transfer,
  }),
  inv('post', '/inventory/transfers/{id}/dispatch', 'Send a draft transfer: stock leaves and is in transit', {
    permission: 'inventory.transfer',
    response: c.transfer,
    status: 200,
  }),
  inv('post', '/inventory/transfers/{id}/receive', 'Receive a transfer, recording any shortage', {
    permission: 'inventory.transfer',
    body: c.receiveTransferRequest,
    response: c.transfer,
    status: 200,
  }),
  inv('post', '/inventory/transfers/{id}/cancel', 'Cancel a draft transfer', {
    permission: 'inventory.transfer',
    response: c.transfer,
    status: 200,
  }),
  inv('get', '/inventory/counts', 'Stock counts, newest first', {
    permission: 'inventory.read',
    query: c.documentQuery,
    response: c.stockCountPage,
  }),
  inv('post', '/inventory/counts', 'Start a full or partial stock count', {
    permission: 'inventory.adjust',
    body: c.createCountRequest,
    response: c.stockCount,
  }),
  inv('get', '/inventory/counts/{id}', 'A stock count', {
    permission: 'inventory.read',
    response: c.stockCount,
  }),
  inv('patch', '/inventory/counts/{id}/lines', 'Add, remove or count lines of an open count', {
    permission: 'inventory.adjust',
    body: c.updateCountLinesRequest,
    response: c.stockCount,
  }),
  inv('post', '/inventory/counts/{id}/post', 'Post the differences of the counted lines', {
    permission: 'inventory.adjust',
    response: c.stockCount,
    status: 200,
  }),
  inv('post', '/inventory/counts/{id}/cancel', 'Cancel an open count', {
    permission: 'inventory.adjust',
    response: c.stockCount,
    status: 200,
  }),

  proc('get', '/suppliers', 'Suppliers', {
    permission: READ,
    query: c.supplierQuery,
    response: c.supplierList,
  }),
  proc('post', '/suppliers', 'Add a supplier', {
    permission: 'suppliers.manage',
    body: c.createSupplierRequest,
    response: c.supplier,
  }),
  proc('get', '/suppliers/{id}', 'A supplier', { permission: READ, response: c.supplier }),
  proc('patch', '/suppliers/{id}', 'Edit or archive a supplier', {
    permission: 'suppliers.manage',
    body: c.updateSupplierRequest,
    response: c.supplier,
  }),
  proc('get', '/suppliers/{id}/products', "A supplier's prices", {
    permission: READ,
    response: c.supplierProductList,
  }),
  proc('post', '/suppliers/{id}/products', "Set a supplier's price for a variant", {
    permission: 'suppliers.manage',
    body: c.setSupplierProductRequest,
    response: c.supplierProduct,
  }),
  proc('delete', '/suppliers/{id}/products/{variantId}', "Remove a supplier's price", {
    permission: 'suppliers.manage',
    status: 204,
  }),
  proc('get', '/suppliers/{id}/performance', 'On-time, fill, reject and return rates', {
    permission: READ,
    query: c.supplierPerformanceQuery,
    response: c.supplierPerformance,
  }),
  proc('get', '/supplier-products', 'Every supplier price for a variant', {
    permission: READ,
    query: c.supplierProductQuery,
    response: c.supplierProductList,
  }),
  proc('get', '/purchase-orders', 'Purchase orders, newest first', {
    permission: READ,
    query: c.purchaseOrderQuery,
    response: c.purchaseOrderPage,
  }),
  proc('post', '/purchase-orders', 'Draft a purchase order', {
    permission: MANAGE,
    body: c.createPurchaseOrderRequest,
    response: c.purchaseOrder,
  }),
  proc('get', '/purchase-orders/{id}', 'A purchase order', { permission: READ, response: c.purchaseOrder }),
  proc('patch', '/purchase-orders/{id}', 'Edit a draft purchase order', {
    permission: MANAGE,
    body: c.updatePurchaseOrderRequest,
    response: c.purchaseOrder,
  }),
  proc('post', '/purchase-orders/{id}/approve', 'Approve a draft purchase order', {
    permission: 'procurement.approve',
    response: c.purchaseOrder,
    status: 200,
  }),
  proc('post', '/purchase-orders/{id}/order', 'Mark an approved order as sent to the supplier', {
    permission: MANAGE,
    response: c.purchaseOrder,
    status: 200,
  }),
  proc('post', '/purchase-orders/{id}/close', 'Close an order short', {
    permission: MANAGE,
    body: c.reasonRequest,
    response: c.purchaseOrder,
    status: 200,
  }),
  proc('post', '/purchase-orders/{id}/cancel', 'Cancel an order with nothing received', {
    permission: MANAGE,
    body: c.reasonRequest,
    response: c.purchaseOrder,
    status: 200,
  }),
  proc('get', '/shipments', 'Inbound shipments, newest first', {
    permission: READ,
    query: c.shipmentQuery,
    response: c.shipmentPage,
  }),
  proc('post', '/shipments', 'Record an inbound shipment', {
    permission: [MANAGE, RECEIVE],
    body: c.createShipmentRequest,
    response: c.shipment,
  }),
  proc('get', '/shipments/{id}', 'A shipment and its documents', { permission: READ, response: c.shipment }),
  proc('patch', '/shipments/{id}', 'Edit a shipment or mark it arrived', {
    permission: [MANAGE, RECEIVE],
    body: c.updateShipmentRequest,
    response: c.shipment,
  }),
  proc(
    'post',
    '/shipments/{id}/documents',
    'Attach a document (the body is the file: PDF, JPEG or PNG, at most 10 MB)',
    {
      permission: [MANAGE, RECEIVE],
      query: c.shipmentDocumentQuery,
      upload: c.SHIPMENT_DOCUMENT_TYPES,
      response: c.shipment,
    },
  ),
  proc('delete', '/shipments/{id}/documents/{documentId}', 'Remove a document', {
    permission: [MANAGE, RECEIVE],
    response: c.shipment,
  }),
  proc('get', '/goods-receipts', 'Goods receipts, newest first', {
    permission: READ,
    query: c.receiptQuery,
    response: c.goodsReceiptPage,
  }),
  proc(
    'post',
    '/goods-receipts',
    'Start a goods receipt (from a purchase order, it lists what is still to come)',
    {
      permission: RECEIVE,
      body: c.createReceiptRequest,
      response: c.goodsReceipt,
    },
  ),
  proc('get', '/goods-receipts/{id}', 'A goods receipt', { permission: READ, response: c.goodsReceipt }),
  proc('patch', '/goods-receipts/{id}', 'Edit a draft receipt: lines, inspection, lots and landed costs', {
    permission: RECEIVE,
    body: c.updateReceiptRequest,
    response: c.goodsReceipt,
  }),
  proc(
    'post',
    '/goods-receipts/{id}/post',
    'Post a receipt: accepted goods go into stock with landed costs',
    {
      permission: RECEIVE,
      response: c.goodsReceipt,
      status: 200,
    },
  ),
  proc('post', '/goods-receipts/{id}/cancel', 'Cancel a draft receipt', {
    permission: RECEIVE,
    response: c.goodsReceipt,
    status: 200,
  }),
  proc('get', '/supplier-invoices', 'Supplier invoices, newest first', {
    permission: READ,
    query: c.supplierInvoiceQuery,
    response: c.supplierInvoicePage,
  }),
  proc('post', '/supplier-invoices', 'Record a supplier invoice against posted receipts', {
    permission: MANAGE,
    body: c.createSupplierInvoiceRequest,
    response: c.supplierInvoice,
  }),
  proc('get', '/supplier-invoices/{id}', 'A supplier invoice', {
    permission: READ,
    response: c.supplierInvoice,
  }),
  proc('post', '/supplier-invoices/{id}/void', 'Void a supplier invoice', {
    permission: MANAGE,
    body: c.reasonRequest,
    response: c.supplierInvoice,
    status: 200,
  }),
  proc('get', '/purchase-returns', 'Returns to suppliers, newest first', {
    permission: READ,
    query: c.purchaseReturnQuery,
    response: c.purchaseReturnPage,
  }),
  proc('post', '/purchase-returns', 'Return goods from a posted receipt to the supplier', {
    permission: RECEIVE,
    body: c.createPurchaseReturnRequest,
    response: c.purchaseReturn,
  }),
  proc('get', '/purchase-returns/{id}', 'A purchase return', {
    permission: READ,
    response: c.purchaseReturn,
  }),
  {
    method: 'get',
    path: '/imports/{kind}/template',
    summary: 'A CSV template for an import, with one example row',
    tag: 'imports',
    auth: 'user',
    status: 200,
  },
  {
    method: 'post',
    path: '/imports/{kind}',
    summary:
      'Import products, opening stock, suppliers, supplier prices, customers or species listings (the body is a CSV or XLSX file). ' +
      'Needs catalog.manage (products), inventory.adjust (opening stock), suppliers.manage (suppliers, prices), ' +
      'customers.manage (customers) or livestock.manage (species listings).',
    tag: 'imports',
    auth: 'tenant',
    permission: [
      'catalog.manage',
      'inventory.adjust',
      'suppliers.manage',
      'customers.manage',
      'livestock.manage',
    ],
    query: c.importQuery,
    upload: c.IMPORT_TYPES,
    response: c.importResult,
    status: 200,
  },
);

const errorSchema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', enum: [...c.ERROR_CODES] },
        message: { type: 'string' },
        details: {},
      },
    },
  },
};

function schema(s: z.ZodType, io: 'input' | 'output') {
  return z.toJSONSchema(s, { io, unrepresentable: 'any', target: 'openapi-3.0' });
}

// Milestone 4a: POS -------------------------------------------------------------------------------
const pos = route('pos', 'pos');
const SELL = 'pos.sell' as const;
const POS_READ = ['pos.read', 'pos.sell'] as const;
const POS_MANAGE = 'pos.manage' as const;
const once = { idempotent: true } as const;

ROUTES.push(
  pos('get', '/pos/settings', 'Tax and receipt settings (registered name, TIN, VAT, senior/PWD, methods)', {
    response: c.posSettings,
  }),
  pos('put', '/pos/settings', 'Change the tax and receipt settings', {
    permission: POS_MANAGE,
    body: c.updatePosSettingsRequest,
    response: c.posSettings,
  }),
  pos('get', '/pos/terminals', 'Terminals in the branches the caller can see', {
    response: z.object({ items: z.array(c.terminal) }),
  }),
  pos('post', '/pos/terminals', 'Add a terminal (BIR machine) to a branch', {
    permission: POS_MANAGE,
    body: c.createTerminalRequest,
    response: c.terminal,
  }),
  pos('get', '/pos/terminals/{id}', 'A terminal, with its last invoice, return and Z numbers', {
    response: c.terminal,
  }),
  pos('patch', '/pos/terminals/{id}', 'Edit or retire a terminal', {
    permission: POS_MANAGE,
    body: c.updateTerminalRequest,
    response: c.terminal,
  }),
  pos('get', '/pos/promotions', 'Promotions', { response: z.object({ items: z.array(c.promotion) }) }),
  pos('post', '/pos/promotions', 'Create a promotion', {
    permission: POS_MANAGE,
    body: c.promotionRequest,
    response: c.promotion,
  }),
  pos('patch', '/pos/promotions/{id}', 'Edit or archive a promotion', {
    permission: POS_MANAGE,
    body: c.promotionRequest,
    response: c.promotion,
  }),
  pos('get', '/pos/items', 'Find items to sell by barcode, SKU or name, with price and stock', {
    permission: SELL,
    query: c.posItemQuery,
    response: z.object({ items: z.array(c.posItem) }),
  }),
  pos('get', '/pos/livestock-batches', 'Saleable batches of a listing at the terminal, oldest first', {
    permission: 'pos.sell',
    query: c.saleableBatchQuery,
    response: c.saleableBatchList,
  }),
  pos('get', '/cash-sessions', 'Cash sessions, newest first', {
    permission: POS_READ,
    query: c.sessionQuery,
    response: c.page(c.cashSessionSummary),
  }),
  pos('post', '/cash-sessions', 'Open a cash session on a terminal with an opening float', {
    permission: SELL,
    body: c.openSessionRequest,
    response: c.cashSession,
    ...once,
  }),
  pos('get', '/cash-sessions/{id}', 'A cash session with its pay-ins, pay-outs and expected cash', {
    permission: POS_READ,
    response: c.cashSession,
  }),
  pos('post', '/cash-sessions/{id}/cash-movements', 'Record a pay-in or pay-out', {
    permission: SELL,
    body: c.cashMovementRequest,
    response: c.cashSession,
    ...once,
  }),
  pos('post', '/cash-sessions/{id}/close', 'Close a cash session with the counted cash', {
    permission: SELL,
    body: c.closeSessionRequest,
    response: c.cashSession,
    status: 200,
    ...once,
  }),
  pos('get', '/cash-sessions/{id}/x-reading', 'X reading: the totals of one cash session', {
    permission: POS_READ,
    response: c.xReading,
  }),
  pos('post', '/sales/quote', 'Price a cart without selling it', {
    permission: SELL,
    body: c.quoteRequest,
    response: c.quote,
    status: 200,
  }),
  pos('get', '/sales', 'Sales, newest first', {
    permission: POS_READ,
    query: c.saleQuery,
    response: c.page(c.saleSummary),
  }),
  pos('post', '/sales', 'Complete a sale: invoice number, stock out and payments in one step', {
    permission: SELL,
    body: c.createSaleRequest,
    response: c.sale,
    ...once,
  }),
  pos('get', '/sales/{id}', 'A sale with its lines, payments and returns', {
    permission: POS_READ,
    response: c.sale,
  }),
  pos('get', '/sales/{id}/receipt', 'What the printed sales invoice shows', {
    permission: POS_READ,
    response: c.receipt,
  }),
  pos('post', '/sales/{id}/void', 'Void a sale while its cash session is open', {
    permission: 'pos.void',
    body: c.voidSaleRequest,
    response: c.sale,
    status: 200,
    ...once,
  }),
  pos('post', '/sales/{id}/refund', 'Return goods from a sale and refund them', {
    permission: 'pos.refund',
    body: c.refundRequest,
    response: c.saleReturn,
    ...once,
  }),
  pos('get', '/sale-returns/{id}', 'A sales return', {
    permission: ['pos.read', 'pos.sell', 'pos.refund'],
    response: c.saleReturn,
  }),
  pos('get', '/sale-returns/{id}/receipt', 'What the printed return slip shows', {
    permission: ['pos.read', 'pos.sell', 'pos.refund'],
    response: c.receipt,
  }),
  pos('post', '/pos/z-readings', 'Post the Z reading for a terminal (no open session)', {
    permission: 'pos.z_reading',
    body: c.zReadingRequest,
    response: c.zReading,
    ...once,
  }),
  pos('get', '/pos/z-readings', 'Z readings, newest first', {
    permission: 'pos.read',
    query: c.zReadingQuery,
    response: c.page(c.zReading),
  }),
  pos('get', '/pos/z-readings/{id}', 'A Z reading', { permission: 'pos.read', response: c.zReading }),
  // Milestone 4b: offline selling, reconciliation and the electronic journal (ADR-023).
  pos('get', '/pos/terminals/{id}/invoice-blocks', 'Invoice number blocks of an offline terminal', {
    permission: POS_READ,
    response: c.invoiceBlocks,
  }),
  pos(
    'post',
    '/pos/terminals/{id}/invoice-blocks',
    'Issue a new block when fewer than 100 numbers are left',
    {
      permission: SELL,
      response: c.invoiceBlocks,
      status: 200,
    },
  ),
  pos('get', '/pos/terminals/{id}/number-cancellations', 'Invoice numbers cancelled on a terminal', {
    permission: ['pos.read', 'pos.manage'],
    response: z.object({ items: z.array(c.numberCancellation) }),
  }),
  pos(
    'post',
    '/pos/terminals/{id}/number-cancellations',
    'Cancel issued invoice numbers that will never be used',
    {
      permission: POS_MANAGE,
      body: c.cancelNumbersRequest,
      response: z.object({ cancellationId: c.uuid, blocks: c.invoiceBlocks }),
      ...once,
    },
  ),
  pos(
    'get',
    '/pos/terminals/{id}/offline-pack',
    'Prices, promotions, blocks and permissions for selling offline',
    {
      permission: SELL,
      response: c.offlinePack,
    },
  ),
  pos('post', '/pos/offline-sales', 'Send sales made offline (each recorded on its own)', {
    permission: SELL,
    body: c.syncSalesRequest,
    response: c.syncSalesResponse,
    status: 200,
    ...once,
  }),
  pos('get', '/pos/exceptions', 'Reconciliation queue: shortfalls, late sales, price differences', {
    permission: ['pos.reconcile', 'pos.read'],
    query: c.exceptionQuery,
    response: c.page(c.posException),
  }),
  pos('get', '/pos/exceptions/{id}', 'A reconciliation exception', {
    permission: ['pos.reconcile', 'pos.read'],
    response: c.posException,
  }),
  pos('post', '/pos/exceptions/{id}/resolve', 'Settle an exception', {
    permission: 'pos.reconcile',
    body: c.resolveExceptionRequest,
    response: c.posException,
    status: 200,
    ...once,
  }),
  pos('get', '/pos/terminals/{id}/e-journal', 'Electronic journal of a terminal for a business date', {
    permission: ['pos.read', 'pos.z_reading'],
    query: c.eJournalQuery,
    download: ['text/plain', 'text/csv'],
  }),
  pos('get', '/pos/terminals/{id}/e-journal-files', 'Archived journal copies (one per Z reading)', {
    permission: ['pos.read', 'pos.z_reading'],
    response: c.eJournalFiles,
  }),
  pos('post', '/pos/payment-intents', 'Take a payment through a gateway (none configured yet)', {
    permission: SELL,
    body: c.paymentIntentRequest,
    ...once,
  }),
);

// Milestone 5a: customers, loyalty, credit and price lists ------------------------------------------
const crm = route('customers', 'crm');
const wholesale = route('customers', 'wholesale');

ROUTES.push(
  crm('get', '/customers', 'Customers, searchable by name, code, email, phone or TIN', {
    permission: 'customers.read',
    query: c.customerQuery,
    response: c.page(c.customerSummary),
  }),
  crm('post', '/customers', 'Add a customer', {
    permission: 'customers.manage',
    body: c.createCustomerRequest,
    response: c.customer,
  }),
  crm('get', '/customers/{id}', 'A customer with addresses, credit, balances and purchase totals', {
    permission: 'customers.read',
    response: c.customer,
  }),
  crm('patch', '/customers/{id}', 'Edit, archive or move a customer to a price list', {
    permission: ['customers.manage', 'price_lists.manage'],
    body: c.updateCustomerRequest,
    response: c.customer,
  }),
  wholesale('put', '/customers/{id}/credit', 'Set the credit limit, payment terms and credit hold', {
    permission: 'customers.credit',
    body: c.setCreditRequest,
    response: c.customer,
    status: 200,
  }),
  crm('post', '/customers/{id}/addresses', 'Add an address', {
    permission: 'customers.manage',
    body: c.addressRequest,
    response: c.customer,
  }),
  crm('patch', '/customers/{id}/addresses/{addressId}', 'Edit an address or make it the default', {
    permission: 'customers.manage',
    body: c.updateAddressRequest,
    response: c.customer,
  }),
  crm('delete', '/customers/{id}/addresses/{addressId}', 'Remove an address', {
    permission: 'customers.manage',
    status: 204,
  }),
  crm(
    'get',
    '/pos/customers',
    'Find a customer at the till (by code, name, phone, email or a scanned customer-app member code), with points and available credit',
    {
      permission: ['pos.sell', 'customers.read'],
      query: c.posCustomerQuery,
      response: z.object({ items: z.array(c.posCustomer) }),
    },
  ),
  crm('post', '/pos/customers', 'Quickly add a customer at the till', {
    permission: ['pos.sell', 'customers.manage'],
    body: c.quickCustomerRequest,
    response: c.posCustomer,
  }),
  crm('get', '/loyalty/settings', 'Loyalty programme: amount per point, point value, expiry', {
    response: c.loyaltySettings,
  }),
  crm('put', '/loyalty/settings', 'Change the loyalty programme', {
    permission: 'loyalty.manage',
    body: c.updateLoyaltySettingsRequest,
    response: c.loyaltySettings,
  }),
  crm('get', '/customers/{id}/loyalty', 'Points balance and history', {
    permission: 'customers.read',
    query: c.cursorQuery,
    response: c.loyaltyAccount,
  }),
  crm('post', '/customers/{id}/loyalty/adjustments', 'Add or take away points by hand', {
    permission: 'loyalty.manage',
    body: c.loyaltyAdjustmentRequest,
    response: c.loyaltyAccount,
    status: 200,
    idempotent: true,
  }),
  wholesale('get', '/customers/{id}/account', 'Account balance, open items and aging', {
    permission: 'customers.read',
    query: c.agingQuery,
    response: c.customerAccount,
  }),
  wholesale('get', '/customers/{id}/account/statement', 'Statement of account for a period', {
    permission: 'customers.read',
    query: c.statementQuery,
    response: c.statement,
  }),
  wholesale(
    'post',
    '/customers/{id}/account/adjustments',
    'Opening balance, debit or write-off on an account',
    {
      permission: 'customers.credit',
      body: c.accountAdjustmentRequest,
      response: c.customerAccount,
      status: 200,
      idempotent: true,
    },
  ),
  wholesale('get', '/customer-payments', 'Collections, newest first', {
    permission: 'customers.read',
    query: c.customerPaymentQuery,
    response: c.page(c.customerPayment),
  }),
  wholesale(
    'post',
    '/customer-payments',
    'Record a collection against open charges (oldest first unless given)',
    {
      permission: 'customers.collect',
      body: c.customerPaymentRequest,
      response: c.customerPayment,
      idempotent: true,
    },
  ),
  wholesale('get', '/customer-payments/{id}', 'A collection with its allocations', {
    permission: 'customers.read',
    response: c.customerPayment,
  }),
  wholesale('post', '/customer-payments/{id}/void', 'Void a collection; the charges it paid open again', {
    permission: 'customers.credit',
    body: c.voidCustomerPaymentRequest,
    response: c.customerPayment,
    status: 200,
    idempotent: true,
  }),
  wholesale('get', '/receivables/aging', 'Receivables aging across customers', {
    permission: 'customers.read',
    query: c.agingQuery,
    response: c.agingReport,
  }),
  wholesale('get', '/price-lists', 'Wholesale price lists', {
    permission: ['customers.read', 'price_lists.manage'],
    query: z.object({ status: c.customerStatus.optional() }),
    response: z.object({ items: z.array(c.priceList) }),
  }),
  wholesale('post', '/price-lists', 'Create a price list', {
    permission: 'price_lists.manage',
    body: c.createPriceListRequest,
    response: c.priceListDetail,
  }),
  wholesale('get', '/price-lists/{id}', 'A price list with its prices and volume tiers', {
    permission: ['customers.read', 'price_lists.manage'],
    response: c.priceListDetail,
  }),
  wholesale('patch', '/price-lists/{id}', 'Rename or archive a price list', {
    permission: 'price_lists.manage',
    body: c.updatePriceListRequest,
    response: c.priceListDetail,
  }),
  wholesale('post', '/price-lists/{id}/items', 'Set the price of a variant at a minimum quantity', {
    permission: 'price_lists.manage',
    body: c.setPriceListItemRequest,
    response: c.priceListDetail,
  }),
  wholesale('delete', '/price-lists/{id}/items/{itemId}', 'Remove a price from a list', {
    permission: 'price_lists.manage',
    response: c.priceListDetail,
  }),
);

// Milestone 5b: finance, the books -------------------------------------------------------------------
const fin = route('finance', 'finance');
const CHART_READ = ['finance.read', 'accounts.manage', 'expenses.manage', 'payables.pay'] as const;
const PAYABLES_READ = ['finance.read', 'payables.pay', 'procurement.read'] as const;

ROUTES.push(
  fin('get', '/gl-accounts', 'Chart of accounts, with balances for finance.read', {
    permission: CHART_READ,
    query: c.glAccountQuery,
    response: z.object({ items: z.array(c.glAccount) }),
  }),
  fin('post', '/gl-accounts', 'Add an account', {
    permission: 'accounts.manage',
    body: c.createGlAccountRequest,
    response: c.glAccount,
  }),
  fin('patch', '/gl-accounts/{id}', 'Rename, renumber, regroup or archive an account', {
    permission: 'accounts.manage',
    body: c.updateGlAccountRequest,
    response: c.glAccount,
  }),
  fin('get', '/gl-accounts/{id}/ledger', 'An account ledger with running balance', {
    permission: 'finance.read',
    query: c.accountLedgerQuery,
    response: c.accountLedger,
  }),
  fin('get', '/finance/trial-balance', 'Trial balance for a period, optionally one branch', {
    permission: 'finance.read',
    query: c.trialBalanceQuery,
    response: c.trialBalance,
  }),
  fin('get', '/finance/settings', 'Month lock and fiscal year', { response: c.financeSettings }),
  fin('put', '/finance/settings', 'Set the first month of the fiscal year', {
    permission: 'accounts.manage',
    body: c.updateFinanceSettingsRequest,
    response: c.financeSettings,
  }),
  fin('put', '/finance/lock', 'Lock the books through a month end, or reopen months', {
    permission: 'periods.lock',
    body: c.lockPeriodRequest,
    response: c.financeSettings,
  }),
  fin('get', '/expense-categories', 'Expense categories and their accounts', {
    permission: CHART_READ,
    response: z.object({ items: z.array(c.expenseCategory) }),
  }),
  fin('post', '/expense-categories', 'Add an expense category', {
    permission: 'accounts.manage',
    body: c.createExpenseCategoryRequest,
    response: c.expenseCategory,
  }),
  fin('patch', '/expense-categories/{id}', 'Edit or archive an expense category', {
    permission: 'accounts.manage',
    body: c.updateExpenseCategoryRequest,
    response: c.expenseCategory,
  }),
  fin('get', '/journals', 'Journal entries, newest first', {
    permission: 'finance.read',
    query: c.journalQuery,
    response: c.page(c.journalEntry),
  }),
  fin('post', '/journals', 'Post a manual journal entry in an open month', {
    permission: 'journals.post',
    body: c.manualJournalRequest,
    response: c.journalEntry,
    idempotent: true,
  }),
  fin('get', '/journals/{id}', 'A journal entry with its lines', {
    permission: 'finance.read',
    response: c.journalEntry,
  }),
  fin('post', '/journals/{id}/reverse', 'Reverse a manual journal entry', {
    permission: 'journals.post',
    body: c.reverseJournalRequest,
    response: c.journalEntry,
    idempotent: true,
  }),
  fin('get', '/expenses', 'Expenses, newest first', {
    permission: ['finance.read', 'expenses.manage'],
    query: c.expenseQuery,
    response: c.page(c.expense),
  }),
  fin('post', '/expenses', 'Record an expense, paid now or as a bill', {
    permission: 'expenses.manage',
    body: c.createExpenseRequest,
    response: c.expense,
    idempotent: true,
  }),
  fin('get', '/expenses/{id}', 'An expense, with a link to its receipt photo', {
    permission: ['finance.read', 'expenses.manage'],
    response: c.expense,
  }),
  fin('post', '/expenses/{id}/pay', 'Pay a bill', {
    permission: 'expenses.manage',
    body: c.payExpenseRequest,
    response: c.expense,
    status: 200,
    idempotent: true,
  }),
  fin('post', '/expenses/{id}/void', 'Void an expense; its entries are reversed', {
    permission: 'expenses.manage',
    body: c.voidExpenseRequest,
    response: c.expense,
    status: 200,
    idempotent: true,
  }),
  fin(
    'post',
    '/expenses/{id}/receipt',
    'Attach the receipt photo (the body is the image: JPEG, PNG or WebP, at most 5 MB)',
    {
      permission: 'expenses.manage',
      upload: c.EXPENSE_RECEIPT_TYPES,
      response: c.expense,
    },
  ),
  fin('get', '/supplier-payments', 'Supplier payments, newest first', {
    permission: PAYABLES_READ,
    query: c.supplierPaymentQuery,
    response: c.page(c.supplierPayment),
  }),
  fin(
    'post',
    '/supplier-payments',
    'Pay a supplier (oldest invoices first unless chosen), using credits if given',
    {
      permission: 'payables.pay',
      body: c.supplierPaymentRequest,
      response: c.supplierPayment,
      idempotent: true,
    },
  ),
  fin('get', '/supplier-payments/{id}', 'A supplier payment with what it settled', {
    permission: PAYABLES_READ,
    response: c.supplierPayment,
  }),
  fin('post', '/supplier-payments/{id}/void', 'Void a supplier payment; its invoices open again', {
    permission: 'payables.pay',
    body: c.voidSupplierPaymentRequest,
    response: c.supplierPayment,
    status: 200,
    idempotent: true,
  }),
  fin('get', '/suppliers/{id}/payables', 'What is owed to a supplier: open invoices, credits and aging', {
    permission: PAYABLES_READ,
    query: c.payablesAgingQuery,
    response: c.supplierPayables,
  }),
  fin('get', '/payables/aging', 'Payables aging across suppliers, with unpaid bills', {
    permission: PAYABLES_READ,
    query: c.payablesAgingQuery,
    response: c.payablesAgingReport,
  }),
);

// Milestone 5c: finance reports ---------------------------------------------------------------------
const basic = route('finance', 'reports.basic');
const advanced = route('finance', 'reports.advanced');

ROUTES.push(
  basic('get', '/finance/reports/profit-loss', 'Profit and loss; comparison columns need reports.advanced', {
    permission: 'finance.read',
    query: c.profitLossQuery,
    response: c.profitLoss,
  }),
  basic(
    'get',
    '/finance/reports/balance-sheet',
    'Balance sheet at a date; comparison columns need reports.advanced',
    {
      permission: 'finance.read',
      query: c.balanceSheetQuery,
      response: c.balanceSheet,
    },
  ),
  advanced('get', '/finance/reports/cash-flow', 'Cash flow, direct method', {
    permission: 'finance.read',
    query: c.cashFlowQuery,
    response: c.cashFlow,
  }),
  advanced(
    'get',
    '/finance/reports/branch-profitability',
    'Profit per branch, overheads unassigned or spread by revenue',
    {
      permission: 'finance.read',
      query: c.branchProfitabilityQuery,
      response: c.branchProfitability,
    },
  ),
  basic(
    'get',
    '/finance/reports/sales-summary',
    'Sales by day, month, branch, category or product, with tenders',
    {
      permission: ['finance.read', 'pos.read'],
      query: c.salesSummaryQuery,
      response: c.salesSummary,
    },
  ),
  basic(
    'get',
    '/finance/reports/vat-summary',
    'Output and input VAT per month, with the ledger to reconcile',
    {
      permission: 'finance.read',
      query: c.vatSummaryQuery,
      response: c.vatSummary,
    },
  ),
);

// Milestone 6a: species knowledge, tanks and livestock -------------------------------------------------
const ls = route('livestock', 'livestock.basic');
const tk = route('livestock', 'tanks');
const L_READ = ['livestock.read', 'livestock.manage'] as const;
const plat = (
  method: RouteDoc['method'],
  path: string,
  summary: string,
  extra: Omit<RouteDoc, 'method' | 'path' | 'summary' | 'tag' | 'auth' | 'status'> & { status?: number },
): RouteDoc => ({
  method,
  path,
  summary,
  tag: 'platform',
  auth: 'platform',
  status: method === 'post' ? 201 : 200,
  ...extra,
});

ROUTES.push(
  ls('get', '/species', 'Published global species, by name', {
    permission: L_READ,
    query: c.speciesQuery,
    response: c.speciesPage,
  }),
  ls('get', '/species/{id}', 'The latest published version of a species, with its sources', {
    permission: L_READ,
    response: c.species,
  }),
  tk('get', '/tanks', 'Tanks, with the livestock in them', {
    permission: ['tanks.read', 'tanks.manage', 'tanks.maintain'],
    query: c.tankQuery,
    response: c.tankList,
  }),
  tk('post', '/tanks', 'Add a tank', {
    permission: 'tanks.manage',
    body: c.createTankRequest,
    response: c.tank,
  }),
  tk('get', '/tanks/{id}', 'A tank', {
    permission: ['tanks.read', 'tanks.manage', 'tanks.maintain'],
    response: c.tank,
  }),
  tk('patch', '/tanks/{id}', 'Edit or retire a tank (retired only when empty)', {
    permission: 'tanks.manage',
    body: c.updateTankRequest,
    response: c.tank,
  }),
  ls('get', '/livestock/settings', 'Mortality policy and quarantine policy per species group', {
    permission: ['livestock.read', 'livestock.manage', 'accounts.manage'],
    response: c.livestockSettings,
  }),
  ls(
    'patch',
    '/livestock/settings',
    'Change the mortality policy (accounts.manage) or quarantine policy (livestock.manage)',
    {
      permission: ['livestock.manage', 'accounts.manage'],
      body: c.updateLivestockSettingsRequest,
      response: c.livestockSettings,
    },
  ),
  ls('get', '/livestock/listings', 'Species listings, newest first', {
    permission: L_READ,
    query: c.listingQuery,
    response: c.speciesListingPage,
  }),
  ls('post', '/livestock/listings', 'Add a species listing', {
    permission: 'livestock.manage',
    body: c.createListingRequest,
    response: c.speciesListing,
  }),
  ls('get', '/livestock/listings/{id}', 'A species listing with its live heads', {
    permission: L_READ,
    response: c.speciesListing,
  }),
  ls('patch', '/livestock/listings/{id}', 'Edit, price or archive a species listing', {
    permission: 'livestock.manage',
    body: c.updateListingRequest,
    response: c.speciesListing,
  }),
  ls(
    'post',
    '/livestock/listings/{id}/images',
    'Upload a catalog picture (the body is the file: JPEG, PNG or WebP, at most 5 MB)',
    {
      permission: 'livestock.manage',
      upload: c.PRODUCT_IMAGE_TYPES,
      response: c.speciesListing,
      status: 201,
    },
  ),
  ls('delete', '/livestock/listings/images/{imageId}', 'Remove a catalog picture', {
    permission: 'livestock.manage',
    response: c.speciesListing,
  }),
  ls('get', '/livestock/batches', 'Livestock batches, newest first', {
    permission: L_READ,
    query: c.batchQuery,
    response: c.batchPage,
  }),
  ls('post', '/livestock/batches', 'Record opening livestock as a new batch', {
    permission: 'livestock.adjust',
    idempotent: true,
    body: c.createBatchRequest,
    response: c.batch,
  }),
  ls('get', '/livestock/batches/{id}', 'A batch with its movements, status history and animals', {
    permission: L_READ,
    response: c.batch,
  }),
  ls('post', '/livestock/batches/{id}/status', 'Quarantine, release, hold, mark sick or clear a batch', {
    permission: 'livestock.status',
    body: c.changeBatchStatusRequest,
    response: c.batch,
  }),
  ls('get', '/livestock/items', 'Individual animals', {
    permission: L_READ,
    query: c.itemQuery,
    response: c.livestockItemList,
  }),
  ls('get', '/livestock/items/{id}', 'An individual animal', {
    permission: L_READ,
    response: c.livestockItem,
  }),
  ls('patch', '/livestock/items/{id}', 'Edit an animal: tag, name, sex, hatch date, parentage, notes', {
    permission: 'livestock.manage',
    body: c.updateItemRequest,
    response: c.livestockItem,
  }),
  ls('get', '/livestock/mortality', 'Mortality records, newest first, with totals', {
    permission: L_READ,
    query: c.mortalityQuery,
    response: c.mortalityPage,
  }),
  ls('post', '/livestock/mortality', 'Record animals that died; lowers the head count and books the cost', {
    permission: 'livestock.mortality.record',
    idempotent: true,
    body: c.recordMortalityRequest,
    response: c.mortality,
  }),
  ls('get', '/livestock/mortality/{id}', 'A mortality record', { permission: L_READ, response: c.mortality }),
  ls('post', '/livestock/mortality/{id}/void', 'Void a mortality record entered by mistake', {
    permission: 'livestock.adjust',
    idempotent: true,
    body: c.voidMortalityRequest,
    response: c.mortality,
  }),
  // Milestone 6b: livestock trade
  ls('get', '/livestock/transfers', 'Moves of animals between tanks, newest first', {
    permission: [...L_READ, 'tanks.read'],
    query: c.tankTransferQuery,
    response: c.livestockTransferPage,
  }),
  ls('post', '/livestock/transfers', 'Move animals of a batch from one tank to another', {
    permission: 'livestock.transfer',
    idempotent: true,
    body: c.createTankTransferRequest,
    response: c.livestockTransfer,
  }),
  ls('get', '/livestock/transfers/{id}', 'A tank transfer', {
    permission: [...L_READ, 'tanks.read'],
    response: c.livestockTransfer,
  }),
  ls('get', '/livestock/write-downs', 'Write-downs of batch value, newest first', {
    permission: L_READ,
    query: c.writeDownQuery,
    response: c.livestockWriteDownPage,
  }),
  ls('post', '/livestock/write-downs', 'Lower the value of a batch without changing its heads', {
    permission: 'livestock.adjust',
    idempotent: true,
    body: c.createWriteDownRequest,
    response: c.livestockWriteDown,
  }),
  ls('get', '/livestock/write-downs/{id}', 'A write-down', {
    permission: L_READ,
    response: c.livestockWriteDown,
  }),
  plat('get', '/platform/species', 'Species knowledge records, drafts included', {
    permission: 'platform.knowledge.manage',
    query: c.platformSpeciesQuery,
    response: c.speciesRecordPage,
  }),
  plat('post', '/platform/species', 'Add a species (a draft)', {
    permission: 'platform.knowledge.manage',
    body: c.createSpeciesRequest,
    response: c.speciesRecord,
  }),
  plat('get', '/platform/species/{id}', 'A species working copy, its citations and uncited facts', {
    permission: 'platform.knowledge.manage',
    response: c.speciesRecord,
  }),
  plat('patch', '/platform/species/{id}', 'Edit a species working copy and its citations', {
    permission: 'platform.knowledge.manage',
    body: c.updateSpeciesRequest,
    response: c.speciesRecord,
  }),
  plat(
    'post',
    '/platform/species/{id}/publish',
    'Publish the working copy as the next version (every fact cited)',
    {
      permission: 'platform.knowledge.publish',
      body: c.publishSpeciesRequest,
      response: c.speciesRecord,
    },
  ),
  plat('post', '/platform/species/{id}/archive', 'Withdraw a published species from new listings', {
    permission: 'platform.knowledge.publish',
    response: c.speciesRecord,
  }),
  plat('get', '/platform/species/{id}/versions', 'Published versions of a species', {
    permission: 'platform.knowledge.manage',
    response: c.knowledgeVersionList,
  }),
  plat('get', '/platform/knowledge-sources', 'Knowledge sources', {
    permission: 'platform.knowledge.manage',
    response: c.knowledgeSourceList,
  }),
  plat('post', '/platform/knowledge-sources', 'Add a knowledge source', {
    permission: 'platform.knowledge.manage',
    body: c.createKnowledgeSourceRequest,
    response: c.knowledgeSource,
  }),
  plat('patch', '/platform/knowledge-sources/{id}', 'Edit a knowledge source', {
    permission: 'platform.knowledge.manage',
    body: c.updateKnowledgeSourceRequest,
    response: c.knowledgeSource,
  }),
);

// Milestone 7a: aquatic care -------------------------------------------------------------------------
const care = route('care', 'tanks');
const hl = route('care', 'health');
const T_READ = ['tanks.read', 'tanks.manage', 'tanks.maintain'] as const;
const H_READ = ['health.read', 'health.record', 'health.treat'] as const;

ROUTES.push(
  care('get', '/water-profiles', 'Published aquarium-type water profiles', {
    permission: T_READ,
    response: c.waterProfileList,
  }),
  care('get', '/water-profiles/{id}', 'A published water profile, with its sources', {
    permission: T_READ,
    response: c.waterProfile,
  }),
  care(
    'get',
    '/tanks/{id}/water',
    "A tank's effective safe ranges, where they come from, and the latest values",
    {
      permission: T_READ,
      response: c.tankWater,
    },
  ),
  care('put', '/tanks/{id}/water-ranges', "Replace the tank's own safe ranges (overrides)", {
    permission: 'tanks.manage',
    body: c.setTankRangesRequest,
    response: c.tankWater,
  }),
  care(
    'post',
    '/tanks/{id}/water-tests',
    'Record a water test (optionally on every tank of its system group)',
    {
      permission: 'tanks.maintain',
      body: c.recordWaterTestRequest,
      response: c.waterTestList,
    },
  ),
  care('get', '/tanks/{id}/water-tests', 'Water tests of a tank, newest first', {
    permission: T_READ,
    query: c.waterTestQuery,
    response: c.waterTestPage,
  }),
  care('get', '/water-tests/{id}', 'A water test', { permission: T_READ, response: c.waterTest }),
  care('post', '/water-tests/{id}/void', 'Void a water test entered by mistake', {
    permission: 'tanks.maintain',
    body: c.voidRequest,
    response: c.waterTest,
  }),
  care('get', '/tanks/{id}/maintenance-schedules', 'Maintenance schedules of a tank', {
    permission: T_READ,
    response: c.maintenanceScheduleList,
  }),
  care('post', '/tanks/{id}/maintenance-schedules', 'Plan a recurring maintenance task', {
    permission: 'tanks.manage',
    body: c.createMaintenanceScheduleRequest,
    response: c.maintenanceSchedule,
  }),
  care('get', '/maintenance-schedules/due', 'Maintenance due within a number of days, overdue first', {
    permission: T_READ,
    query: c.maintenanceDueQuery,
    response: c.maintenanceScheduleList,
  }),
  care('patch', '/maintenance-schedules/{id}', 'Edit, pause or resume a maintenance schedule', {
    permission: 'tanks.manage',
    body: c.updateMaintenanceScheduleRequest,
    response: c.maintenanceSchedule,
  }),
  care('post', '/tanks/{id}/maintenance', 'Record maintenance done (completes a schedule when named)', {
    permission: 'tanks.maintain',
    body: c.recordMaintenanceRequest,
    response: c.maintenanceLog,
  }),
  care('get', '/tanks/{id}/maintenance', 'Maintenance history of a tank, newest first', {
    permission: T_READ,
    query: c.maintenanceLogQuery,
    response: c.maintenanceLogPage,
  }),
  care('post', '/tank-maintenance/{id}/void', 'Void maintenance entered by mistake', {
    permission: 'tanks.maintain',
    body: c.voidRequest,
    response: c.maintenanceLog,
  }),
  care('get', '/care/overview', 'Tanks out of range, maintenance due, treatments and sick batches', {
    permission: [...T_READ, ...H_READ],
    query: c.careOverviewQuery,
    response: c.careOverview,
  }),
  hl(
    'post',
    '/health/observations',
    'Record health signs seen on a batch (an observation, not a diagnosis)',
    {
      permission: 'health.record',
      body: c.recordObservationRequest,
      response: c.observation,
    },
  ),
  hl('get', '/health/observations', 'Health observations, newest first', {
    permission: H_READ,
    query: c.observationQuery,
    response: c.observationPage,
  }),
  hl('get', '/health/observations/{id}', 'A health observation', {
    permission: H_READ,
    response: c.observation,
  }),
  hl('post', '/health/treatments', 'Start a treatment of batches or a whole tank (puts them in sick)', {
    permission: 'health.treat',
    idempotent: true,
    body: c.startTreatmentRequest,
    response: c.treatment,
  }),
  hl('get', '/health/treatments', 'Treatments, newest first', {
    permission: H_READ,
    query: c.treatmentQuery,
    response: c.treatmentPage,
  }),
  hl('get', '/health/treatments/{id}', 'A treatment with its batches and doses', {
    permission: H_READ,
    response: c.treatment,
  }),
  hl(
    'post',
    '/health/treatments/{id}/doses',
    'Record a dose; from stock, its cost goes into the treated batches',
    {
      permission: 'health.treat',
      idempotent: true,
      body: c.addDoseRequest,
      response: c.treatment,
    },
  ),
  hl('post', '/health/treatments/{id}/close', 'Close a treatment with its outcome', {
    permission: 'health.treat',
    idempotent: true,
    body: c.closeTreatmentRequest,
    response: c.treatment,
  }),
  hl('get', '/health/mortality-analysis', 'Deaths and their cost by cause, listing and tank', {
    permission: [...H_READ, 'livestock.read'],
    query: c.mortalityAnalysisQuery,
    response: c.mortalityAnalysis,
  }),
  plat('get', '/platform/water-profiles', 'Water profiles, drafts included', {
    permission: 'platform.knowledge.manage',
    response: c.waterProfileRecordList,
  }),
  plat('post', '/platform/water-profiles', 'Create a water profile (draft)', {
    permission: 'platform.knowledge.manage',
    body: c.createWaterProfileRequest,
    response: c.waterProfileRecord,
  }),
  plat('get', '/platform/water-profiles/{id}', 'A water profile, working copy', {
    permission: 'platform.knowledge.manage',
    response: c.waterProfileRecord,
  }),
  plat('patch', '/platform/water-profiles/{id}', 'Edit a water profile', {
    permission: 'platform.knowledge.manage',
    body: c.updateWaterProfileRequest,
    response: c.waterProfileRecord,
  }),
  plat(
    'post',
    '/platform/water-profiles/{id}/publish',
    'Publish a water profile (every range needs a source)',
    {
      permission: 'platform.knowledge.publish',
      body: c.publishSpeciesRequest,
      response: c.waterProfileRecord,
    },
  ),
  plat('post', '/platform/water-profiles/{id}/archive', 'Archive a published water profile', {
    permission: 'platform.knowledge.publish',
    response: c.waterProfileRecord,
  }),
);

// Milestone 7b: breeding ---------------------------------------------------------------------------
const br = route('breeding', 'breeding');
const B_READ = ['breeding.read', 'breeding.manage', 'breeding.costs', 'breeding.release'] as const;

ROUTES.push(
  br('post', '/breeding/broodstock', 'Set part of a batch aside as a new broodstock batch', {
    permission: 'breeding.manage',
    idempotent: true,
    body: c.setAsideBroodstockRequest,
    response: c.batch,
  }),
  br('post', '/breeding/pairs', 'Register a breeding pair or spawning group of broodstock', {
    permission: 'breeding.manage',
    body: c.createPairRequest,
    response: c.breedingPair,
  }),
  br('get', '/breeding/pairs', 'Breeding pairs with their performance', {
    permission: B_READ,
    query: c.pairQuery,
    response: c.breedingPairList,
  }),
  br('get', '/breeding/pairs/{id}', 'A breeding pair, its parents and performance', {
    permission: B_READ,
    response: c.breedingPair,
  }),
  br('patch', '/breeding/pairs/{id}', 'Edit a pair (name, offspring listing, tank, notes)', {
    permission: 'breeding.manage',
    body: c.updatePairRequest,
    response: c.breedingPair,
  }),
  br('post', '/breeding/pairs/{id}/retire', 'Retire a breeding pair', {
    permission: 'breeding.manage',
    body: c.retirePairRequest,
    response: c.breedingPair,
  }),
  br('post', '/breeding/events', 'Record a spawn (or a live birth); starts its fry batch', {
    permission: 'breeding.manage',
    idempotent: true,
    body: c.createSpawnRequest,
    response: c.fryBatch,
  }),
  br('get', '/breeding/batches', 'Fry batches, newest first', {
    permission: B_READ,
    query: c.fryBatchQuery,
    response: c.fryBatchPage,
  }),
  br('get', '/breeding/batches/{id}', 'A fry batch with its ledger, growth, feedings, costs and releases', {
    permission: B_READ,
    response: c.fryBatch,
  }),
  br('post', '/breeding/batches/{id}/stage', 'Record hatching (eggs to fry) or the next growth stage', {
    permission: 'breeding.manage',
    body: c.advanceStageRequest,
    response: c.fryBatch,
  }),
  br('post', '/breeding/batches/{id}/losses', 'Record fry lost (the pool stays with the survivors)', {
    permission: 'breeding.manage',
    idempotent: true,
    body: c.recordFryLossRequest,
    response: c.fryBatch,
  }),
  br('post', '/breeding/batches/{id}/recount', 'Correct the count after counting again', {
    permission: 'breeding.manage',
    body: c.recountFryRequest,
    response: c.fryBatch,
  }),
  br('post', '/breeding/batches/{id}/move', 'Move a fry batch to another tank', {
    permission: 'breeding.manage',
    body: c.moveFryRequest,
    response: c.fryBatch,
  }),
  br('post', '/breeding/batches/{id}/growth-records', 'Record sample growth measurements', {
    permission: 'breeding.manage',
    body: c.growthRecordRequest,
    response: c.fryBatch,
  }),
  br(
    'post',
    '/breeding/batches/{id}/feedings',
    'Record a feeding; food from stock adds its cost to the pool',
    {
      permission: 'breeding.manage',
      idempotent: true,
      body: c.feedingRequest,
      response: c.fryBatch,
    },
  ),
  br(
    'post',
    '/breeding/batches/{id}/costs',
    'Add a direct cost to the pool (paid now, or allocated from an expense)',
    {
      permission: 'breeding.costs',
      idempotent: true,
      body: c.fryCostRequest,
      response: c.fryBatch,
    },
  ),
  br('post', '/breeding/batches/{id}/costs/{costId}/void', 'Void a direct cost', {
    permission: 'breeding.costs',
    body: c.voidFryCostRequest,
    response: c.fryBatch,
  }),
  br('post', '/breeding/batches/{id}/releases', 'Release offspring into stock as a new livestock batch', {
    permission: 'breeding.release',
    idempotent: true,
    body: c.releaseFryRequest,
    response: c.fryBatch,
  }),
  br(
    'post',
    '/breeding/batches/{id}/close',
    'Close a fry batch (heads left are losses, the pool a breeding loss)',
    {
      permission: 'breeding.manage',
      body: c.closeFryBatchRequest,
      response: c.fryBatch,
    },
  ),
  br('get', '/breeding/report', 'Breeding performance, costs and offspring sales for spawns in a period', {
    permission: B_READ,
    query: c.breedingReportQuery,
    response: c.breedingReport,
  }),
);

const aiRoute = (
  method: RouteDoc['method'],
  path: string,
  summary: string,
  extra: Omit<RouteDoc, 'method' | 'path' | 'summary' | 'tag' | 'auth' | 'status'> & { status?: number },
): RouteDoc => ({
  method,
  path,
  summary,
  tag: 'ai',
  auth: 'tenant',
  status: method === 'post' ? 201 : 200,
  ...extra,
});
const kn = route('knowledge', 'ai.documents');
const K_READ = ['knowledge.documents.read', 'knowledge.documents.manage'] as const;

ROUTES.push(
  aiRoute('get', '/ai/usage', "This month's AI credits, usage by feature, and provider status", {
    permission: ['ai.usage.read', 'ai.settings.manage', 'billing.read'],
    response: c.aiUsage,
  }),
  aiRoute('get', '/ai/settings', "The business's AI switch", { response: c.aiSettings }),
  aiRoute('patch', '/ai/settings', 'Turn AI on or off for the business', {
    permission: 'ai.settings.manage',
    body: c.updateAiSettingsRequest,
    response: c.aiSettings,
  }),
  aiRoute('get', '/ai/requests', "The AI request log (everyone's with ai.usage.read, otherwise your own)", {
    query: c.aiRequestQuery,
    response: c.aiRequestPage,
  }),
  aiRoute('post', '/ai/requests/{id}/feedback', 'Rate an AI answer', {
    body: c.aiFeedbackRequest,
    response: c.aiRequestView,
  }),
  aiRoute('get', '/ai/proposals', 'Actions AI proposed (all with ai.proposals.read, otherwise your own)', {
    query: c.proposalQuery,
    response: c.proposalPage,
  }),
  aiRoute('get', '/ai/proposals/{id}', 'A proposal', { response: c.proposalView }),
  aiRoute(
    'post',
    '/ai/proposals/{id}/confirm',
    "Confirm a proposal, optionally corrected; the owning module does the work with that action's permission",
    { body: c.confirmProposalRequest, response: c.proposalView, status: 200 },
  ),
  aiRoute('post', '/ai/proposals/{id}/reject', 'Reject a proposal', {
    body: c.rejectProposalRequest,
    response: c.proposalView,
    status: 200,
  }),
  kn('get', '/knowledge/documents', "The business's knowledge documents", {
    permission: K_READ,
    query: c.knowledgeDocumentQuery,
    response: c.knowledgeDocumentPage,
  }),
  kn('post', '/knowledge/documents', 'Add a knowledge document (cut into searchable chunks)', {
    permission: 'knowledge.documents.manage',
    body: c.createKnowledgeDocumentRequest,
    response: c.knowledgeDocument,
  }),
  kn('get', '/knowledge/documents/{id}', 'A knowledge document', {
    permission: K_READ,
    response: c.knowledgeDocument,
  }),
  kn('patch', '/knowledge/documents/{id}', 'Edit or archive a knowledge document', {
    permission: 'knowledge.documents.manage',
    body: c.updateKnowledgeDocumentRequest,
    response: c.knowledgeDocument,
  }),
  kn(
    'get',
    '/knowledge/search',
    "Search global knowledge and the business's documents by words, and by meaning when embeddings are available",
    { permission: K_READ, query: c.knowledgeSearchQuery, response: c.knowledgeSearchResult },
  ),
  ls(
    'post',
    '/livestock/compatibility',
    'Check species (and a tank with its livestock) for compatibility, by rules on published species knowledge',
    {
      permission: ['livestock.read', 'livestock.manage', 'tanks.read'],
      body: c.compatibilityRequest,
      response: c.compatibilityResult,
      status: 200,
    },
  ),
  ls(
    'post',
    '/livestock/compatibility/explain',
    'The same check with the verdict worded by a language model (uses AI credits; the rules decide the verdict)',
    {
      permission: ['livestock.read', 'livestock.manage', 'tanks.read'],
      body: c.compatibilityExplanationRequest,
      response: c.compatibilityExplanation,
      status: 200,
    },
  ),
  aiRoute(
    'post',
    '/identification-photos',
    'Upload a photo for identification (the body is the file: JPEG, PNG or WebP, at most 10 MB); it is re-encoded without metadata and deleted after 24 hours unless used',
    {
      permission: 'ai.identify',
      feature: 'ai.identification',
      upload: c.AI_PHOTO_TYPES,
      response: c.aiPhoto,
    },
  ),
  aiRoute(
    'post',
    '/species/identify',
    'Identify the species in up to four uploaded photos: ranked candidates with look-alikes, published knowledge and limitations (uses AI credits)',
    {
      permission: 'ai.identify',
      feature: 'ai.identification',
      body: c.identifyRequest,
      response: c.identification,
    },
  ),
  aiRoute('get', '/identifications', 'Identifications: your own, or the whole business with ai.usage.read', {
    permission: ['ai.identify', 'ai.usage.read'],
    query: c.identificationQuery,
    response: c.identificationPage,
  }),
  aiRoute('get', '/identifications/{id}', 'An identification with its photos (until they expire)', {
    permission: ['ai.identify', 'ai.usage.read'],
    response: c.identification,
  }),
  ls('get', '/livestock/batches/{id}/photos', "A batch's photo history", {
    permission: L_READ,
    response: c.livestockPhotoList,
  }),
  ls(
    'post',
    '/livestock/batches/{id}/photos',
    'Add a photo to a batch (the body is the file: JPEG, PNG or WebP, at most 10 MB; re-encoded without metadata)',
    {
      permission: 'livestock.manage',
      query: c.livestockPhotoUploadQuery,
      upload: c.AI_PHOTO_TYPES,
      response: c.livestockPhoto,
    },
  ),
  ls(
    'post',
    '/livestock/batches/{id}/photos/from-identification',
    "Keep a photo from an identification in a batch's photo history (a copy that does not expire)",
    {
      permission: 'livestock.manage',
      body: c.attachIdentificationPhotoRequest,
      response: c.livestockPhoto,
    },
  ),
  ls('delete', '/livestock-photos/{id}', 'Delete a batch photo', {
    permission: 'livestock.manage',
    status: 204,
  }),
  aiRoute(
    'post',
    '/assistant-photos',
    'Upload a photo for the health assistant (the body is the file: JPEG, PNG or WebP, at most 10 MB); it is re-encoded without metadata and deleted after 24 hours unless used',
    {
      permission: 'ai.assist',
      feature: 'ai.assistants',
      upload: c.AI_PHOTO_TYPES,
      response: c.aiPhoto,
    },
  ),
  aiRoute(
    'post',
    '/assistant/conversations',
    'Ask an assistant a first question (uses AI credits): care or health, optionally about a tank, batch or species; the aquarium consultant, optionally for a branch, plans from the catalog with prices, totals, stock and compatibility worked out by ABOS; the business assistant runs fixed read-only reports your role and plan allow (two model calls). Answers cite numbered sources and never give medication advice',
    {
      permission: 'ai.assist',
      feature: 'ai.assistants',
      body: c.startConversationRequest,
      response: c.conversation,
    },
  ),
  aiRoute('get', '/assistant/conversations', 'Your own assistant threads, most recent first', {
    query: c.conversationQuery,
    response: c.conversationPage,
  }),
  aiRoute(
    'get',
    '/assistant/conversations/{id}',
    'One of your assistant threads with its messages and sources',
    {
      response: c.conversation,
    },
  ),
  aiRoute(
    'post',
    '/assistant/conversations/{id}/messages',
    'Ask a follow-up question in your thread (uses AI credits); the consultant answers with a revised plan; the health assistant may propose a health observation for a person to confirm',
    {
      permission: 'ai.assist',
      feature: 'ai.assistants',
      body: c.sendAssistantMessageRequest,
      response: c.conversation,
    },
  ),
  aiRoute(
    'delete',
    '/assistant/conversations/{id}',
    'Delete your thread now (threads are otherwise deleted 180 days after their last message)',
    {
      status: 204,
    },
  ),
  plat(
    'get',
    '/platform/ai',
    'AI providers, feature switches and models, usage this month, and the knowledge index',
    {
      permission: 'platform.ai.manage',
      response: c.platformAiOverview,
    },
  ),
  plat(
    'patch',
    '/platform/ai/features/{feature}',
    'Switch an AI feature on or off, or choose its model and effort',
    {
      permission: 'platform.ai.manage',
      body: c.updatePlatformAiFeatureRequest,
      response: c.platformAiFeature,
    },
  ),
  plat('get', '/platform/ai/evaluations', 'Recorded evaluation runs', {
    permission: 'platform.ai.manage',
    response: c.aiEvaluationRunList,
  }),
  plat(
    'post',
    '/platform/ai/knowledge/reindex',
    'Rebuild the global knowledge documents from published species',
    {
      permission: 'platform.ai.manage',
      response: c.reindexResult,
      status: 200,
    },
  ),
);

// Milestone 10a: the customer app (ADR-036). /me routes are the signed-in customer's own data.
const me = (
  method: RouteDoc['method'],
  path: string,
  summary: string,
  extra: Omit<RouteDoc, 'method' | 'path' | 'summary' | 'tag' | 'auth' | 'status'> & { status?: number },
): RouteDoc => ({
  method,
  path,
  summary,
  tag: 'customer-app',
  auth: 'user',
  status: method === 'post' ? 201 : method === 'delete' ? 204 : 200,
  ...extra,
});
const shopApp = (
  method: RouteDoc['method'],
  path: string,
  summary: string,
  extra: Omit<RouteDoc, 'method' | 'path' | 'summary' | 'tag' | 'auth' | 'status'> & { status?: number },
): RouteDoc => ({
  method,
  path,
  summary,
  tag: 'customer-app',
  auth: 'tenant',
  feature: 'customer_aquariums',
  status: method === 'post' ? 201 : method === 'delete' ? 204 : 200,
  ...extra,
});
const SHOP_READ = ['customer_aquariums.read', 'customer_app.manage'] as const;

ROUTES.push(
  me('get', '/me/aquariums', 'Your aquariums, with counts and how many values are out of range', {
    response: c.aquariumList,
  }),
  me('post', '/me/aquariums', 'Register an aquarium (up to 20)', {
    body: c.createAquariumRequest,
    response: c.aquariumDetail,
  }),
  me(
    'get',
    '/me/aquariums/{id}',
    'One of your aquariums: equipment, livestock and plants, water ranges and latest values, shares',
    {
      response: c.aquariumDetail,
    },
  ),
  me('patch', '/me/aquariums/{id}', 'Change an aquarium', {
    body: c.updateAquariumRequest,
    response: c.aquariumDetail,
  }),
  me(
    'delete',
    '/me/aquariums/{id}',
    'Delete an aquarium with everything recorded under it; its shares end',
    {},
  ),
  me('post', '/me/aquariums/{id}/equipment', 'Add equipment', {
    body: c.equipmentFields,
    response: c.equipmentView,
  }),
  me('patch', '/me/aquariums/{id}/equipment/{itemId}', 'Change equipment', {
    body: c.updateEquipmentRequest,
    response: c.equipmentView,
  }),
  me('delete', '/me/aquariums/{id}/equipment/{itemId}', 'Remove equipment', {}),
  me(
    'post',
    '/me/aquariums/{id}/inhabitants',
    'Add fish, invertebrates, plants or corals, optionally a published species',
    {
      body: c.inhabitantFields,
      response: c.inhabitantView,
    },
  ),
  me('patch', '/me/aquariums/{id}/inhabitants/{itemId}', 'Change an inhabitant, or mark it removed', {
    body: c.updateInhabitantRequest,
    response: c.inhabitantView,
  }),
  me('delete', '/me/aquariums/{id}/inhabitants/{itemId}', 'Delete an inhabitant entered by mistake', {}),
  me('get', '/me/aquariums/{id}/tests', 'Water tests, newest first, judged against the ranges now', {
    query: c.cursorQuery,
    response: c.customerTestPage,
  }),
  me('post', '/me/aquariums/{id}/tests', 'Record a water test', {
    body: c.recordCustomerTestRequest,
    response: c.customerTest,
  }),
  me('delete', '/me/aquariums/{id}/tests/{testId}', 'Delete a water test', {}),
  me('get', '/me/aquariums/{id}/maintenance', 'Maintenance history, newest first', {
    query: c.cursorQuery,
    response: c.customerMaintenancePage,
  }),
  me('post', '/me/aquariums/{id}/maintenance', 'Record maintenance', {
    body: c.recordCustomerMaintenanceRequest,
    response: c.customerMaintenance,
  }),
  me('delete', '/me/aquariums/{id}/maintenance/{logId}', 'Delete a maintenance entry', {}),
  me(
    'post',
    '/me/aquariums/{id}/shares',
    'Share the aquarium, read-only, with a shop you are linked to (needs a confirmed email)',
    {
      body: c.shareAquariumRequest,
      response: c.aquariumShareView,
    },
  ),
  me('delete', '/me/aquariums/{id}/shares/{shareId}', 'Stop sharing the aquarium with a shop', {}),
  me('get', '/me/shops/lookup', 'The shop behind a link code, before you link', {
    query: c.shopLookupQuery,
    response: c.shopPreview,
  }),
  me(
    'get',
    '/me/shops',
    'Your shop links, with the aquariums shared with each, your customer record there and whether its AI is open to you',
    { response: c.myShopList },
  ),
  me(
    'post',
    '/me/shops',
    'Link to a shop with its code (needs a confirmed email); nothing is shared until you share an aquarium',
    {
      body: c.linkShopRequest,
      response: c.shopLink,
    },
  ),
  me('delete', '/me/shops/{id}', 'End a shop link; its shares end with it', {}),
  me(
    'post',
    '/me/crm-links/{id}/decision',
    "Approve or decline a shop's request to link your customer record there",
    { status: 200, body: c.decideCrmLinkRequest, response: c.crmDecisionResult },
  ),
  me('delete', '/me/crm-links/{id}', 'End the link to your customer record at a shop', {}),
  me('get', '/me/shops/{linkId}/member-card', 'Your member card at a shop: the code the cashier scans', {
    response: c.memberCard,
  }),
  me('post', '/me/shops/{linkId}/member-card', 'Replace your member code (the old one stops working)', {
    status: 200,
    response: c.memberCard,
  }),
  me('get', '/me/shops/{linkId}/purchases', 'Your purchases at a shop, newest first', {
    query: c.purchaseQuery,
    response: c.purchasePage,
  }),
  me('get', '/me/shops/{linkId}/purchases/{saleId}', 'One purchase with its lines, payments and returns', {
    response: c.purchaseDetail,
  }),
  me('get', '/me/shops/{linkId}/loyalty', 'Your points at a shop, with their history', {
    query: c.cursorQuery,
    response: c.myLoyalty,
  }),
  me(
    'post',
    '/me/identification-photos',
    'Upload a photo for identification (the body is the file: JPEG, PNG or WebP, at most 10 MB); it is re-encoded without metadata and deleted after 24 hours unless used',
    { upload: c.AI_PHOTO_TYPES, response: c.aiPhoto },
  ),
  me('post', '/me/identifications', "Identify a fish or plant from photos, on a linked shop's AI credits", {
    body: c.customerIdentifyRequest,
    response: c.customerIdentification,
  }),
  me('get', '/me/identifications', 'Your identifications, newest first', {
    query: c.cursorQuery,
    response: c.customerIdentificationPage,
  }),
  me('get', '/me/identifications/{id}', 'An identification with its photos', {
    response: c.customerIdentification,
  }),
  me('delete', '/me/identifications/{id}', 'Delete an identification and its photos', {}),
  me('get', '/me/care/threads', 'Your care assistant conversations, newest first', {
    query: c.cursorQuery,
    response: c.customerThreadPage,
  }),
  me('post', '/me/care/threads', "Ask the care assistant a new question, on a linked shop's AI credits", {
    body: c.customerCareStartRequest,
    response: c.customerThread,
  }),
  me('get', '/me/care/threads/{id}', 'A care conversation with its sources', { response: c.customerThread }),
  me('post', '/me/care/threads/{id}/messages', 'Ask a follow-up question in a conversation', {
    body: c.customerCareFollowUpRequest,
    response: c.customerThread,
  }),
  me('delete', '/me/care/threads/{id}', 'Delete a care conversation', {}),
  me(
    'post',
    '/me/aquariums/{id}/compatibility',
    "Check the aquarium's livestock, and species you might add, with the compatibility rules (free)",
    { status: 200, body: c.aquariumCompatibilityRequest, response: c.aquariumCompatibility },
  ),
  me(
    'post',
    '/me/aquariums/{id}/compatibility/explain',
    "The same check worded in plain language, on a linked shop's AI credits",
    {
      status: 200,
      body: c.aquariumCompatibilityExplainRequest,
      response: c.aquariumCompatibilityExplanation,
    },
  ),
  me('get', '/me/share-access', 'Every time a shop opened one of your shared aquariums', {
    query: c.cursorQuery,
    response: c.shareAccessPage,
  }),
  me('get', '/me/species', 'Search published species', { query: c.speciesQuery, response: c.speciesPage }),
  me('get', '/me/species/{id}', 'A published species with its cited facts', { response: c.species }),
  me('get', '/me/reminders', 'Your feeding, maintenance and water-test reminders', {
    response: c.reminderList,
  }),
  me('post', '/me/reminders', 'Create a reminder (local times in your time zone)', {
    body: c.createReminderRequest,
    response: c.reminderView,
  }),
  me('patch', '/me/reminders/{id}', 'Change a reminder, or switch it off', {
    body: c.updateReminderRequest,
    response: c.reminderView,
  }),
  me('delete', '/me/reminders/{id}', 'Delete a reminder', {}),
  me(
    'post',
    '/me/reminders/{id}/done',
    'Mark a reminder done; a maintenance reminder records its task on the aquarium',
    {
      body: c.reminderDoneRequest,
      response: c.reminderView,
      status: 200,
    },
  ),
  me('get', '/me/notifications', 'Your notifications (kept 90 days), newest first, with the unread count', {
    query: c.cursorQuery,
    response: c.notificationPage,
  }),
  me('post', '/me/notifications/read', 'Mark notifications read (some or all)', {
    body: c.markNotificationsRequest,
    status: 204,
  }),
  me(
    'post',
    '/me/push-devices',
    "Register this device's Expo push token; says whether the server sends push",
    {
      body: c.registerPushDeviceRequest,
      response: c.pushDeviceResult,
    },
  ),
  me('delete', '/me/push-devices/{id}', 'Stop push notifications to a device', {}),
  shopApp(
    'get',
    '/customer-app/settings',
    "The shop's customer app link code, counts and customer AI settings",
    {
      permission: SHOP_READ,
      response: c.customerAppSettingsView,
    },
  ),
  shopApp(
    'patch',
    '/customer-app/settings',
    "Switch customer AI on or off and set each customer's monthly cap in AI credits",
    {
      permission: 'customer_app.manage',
      body: c.updateCustomerAppSettingsRequest,
      response: c.customerAppSettingsView,
    },
  ),
  shopApp(
    'post',
    '/customer-app/customers/{linkId}/crm-link',
    'Propose one of your customer records to a linked customer; they approve or decline it in the app',
    {
      permission: ['customer_app.manage', 'customers.read'],
      body: c.proposeCrmLinkRequest,
      response: c.shopCrmLink,
    },
  ),
  shopApp(
    'delete',
    '/customer-app/crm-links/{id}',
    'Withdraw an unanswered request or end a customer record link (the customer is told)',
    { permission: 'customer_app.manage', status: 200, response: c.shopCrmLink },
  ),
  shopApp(
    'post',
    '/customer-app/settings/code',
    'Create or replace the link code (the old code stops working; links stay)',
    {
      permission: 'customer_app.manage',
      response: c.customerAppSettingsView,
    },
  ),
  shopApp('get', '/customer-app/customers', 'Customers linked to the shop, with the aquariums each shares', {
    permission: SHOP_READ,
    query: c.linkedCustomerQuery,
    response: c.linkedCustomerViewPage,
  }),
  shopApp(
    'delete',
    '/customer-app/customers/{linkId}',
    "End a customer's link; their shares end and they are told",
    {
      permission: 'customer_app.manage',
    },
  ),
  shopApp(
    'get',
    '/customer-app/aquariums/{id}',
    'A shared aquarium, read-only; the opening is logged for its owner',
    {
      permission: 'customer_aquariums.read',
      response: c.sharedAquariumView,
    },
  ),
);

// Milestone 11a: aquarium services (ADR-038) -------------------------------------------------------
const sv = route('services', 'services');
const S_READ = ['services.read', 'services.manage', 'services.perform'] as const;
const S_WORK = ['services.perform', 'services.manage'] as const;

ROUTES.push(
  sv('get', '/service-aquariums', "Clients' aquariums the shop services", {
    permission: S_READ,
    query: c.serviceAquariumQuery,
    response: c.page(c.serviceAquarium),
  }),
  sv('get', '/service-aquariums/{id}', "A client's aquarium", {
    permission: S_READ,
    response: c.serviceAquarium,
  }),
  sv(
    'post',
    '/service-aquariums',
    "Record a client's aquarium (optionally linked to one they share in the app)",
    {
      permission: 'services.manage',
      body: c.createServiceAquariumRequest,
      response: c.serviceAquarium,
    },
  ),
  sv('patch', '/service-aquariums/{id}', "Change or retire a client's aquarium", {
    permission: 'services.manage',
    body: c.updateServiceAquariumRequest,
    response: c.serviceAquarium,
  }),
  sv('get', '/service-requests', 'Service requests from staff and the customer app, newest first', {
    permission: S_READ,
    query: c.serviceRequestQuery,
    response: c.page(c.serviceRequest),
  }),
  sv('get', '/service-requests/{id}', 'A service request with its quotations and jobs', {
    permission: S_READ,
    response: c.serviceRequest,
  }),
  sv('post', '/service-requests', 'Take a service request for a customer', {
    permission: 'services.manage',
    body: c.createServiceRequest,
    response: c.serviceRequest,
  }),
  sv('post', '/service-requests/{id}/close', 'Close a request that will not go ahead', {
    permission: 'services.manage',
    status: 200,
    body: c.closeRequest,
    response: c.serviceRequest,
  }),
  sv('get', '/service-quotations', 'Quotations, newest first (a sent one past its date shows as expired)', {
    permission: S_READ,
    query: c.quotationQuery,
    response: c.page(c.serviceQuotation),
  }),
  sv('get', '/service-quotations/{id}', 'A quotation with its lines', {
    permission: S_READ,
    response: c.serviceQuotation,
  }),
  sv('post', '/service-quotations', 'Draft a quotation (lines default to the branch shelf price)', {
    permission: 'services.manage',
    body: c.createQuotationRequest,
    response: c.serviceQuotation,
  }),
  sv('patch', '/service-quotations/{id}', 'Change a draft quotation', {
    permission: 'services.manage',
    body: c.updateQuotationRequest,
    response: c.serviceQuotation,
  }),
  sv(
    'post',
    '/service-quotations/{id}/send',
    'Send a draft to the customer (a linked app customer is notified)',
    {
      permission: 'services.manage',
      status: 200,
      response: c.serviceQuotation,
    },
  ),
  sv('post', '/service-quotations/{id}/withdraw', 'Withdraw a draft or sent quotation', {
    permission: 'services.manage',
    status: 200,
    response: c.serviceQuotation,
  }),
  sv(
    'post',
    '/service-quotations/{id}/decision',
    "Record the customer's answer given in person, by phone or in writing",
    {
      permission: 'services.manage',
      status: 200,
      body: c.recordQuotationDecisionRequest,
      response: c.serviceQuotation,
    },
  ),
  sv('get', '/service-jobs', 'Jobs, newest first, by status, dates, technician, customer or branch', {
    permission: S_READ,
    query: c.jobQuery,
    response: c.page(c.serviceJobSummary),
  }),
  sv('get', '/service-jobs/{id}', 'A job with its work record, photos, materials, report and bill', {
    permission: S_READ,
    response: c.serviceJob,
  }),
  sv(
    'post',
    '/service-jobs',
    'Schedule a job from an approved quotation, or for a customer (materials only)',
    {
      permission: 'services.manage',
      body: c.scheduleJobRequest,
      response: c.serviceJob,
    },
  ),
  sv('patch', '/service-jobs/{id}', 'Reschedule an open job, change its technicians or stock location', {
    permission: 'services.manage',
    body: c.updateJobRequest,
    response: c.serviceJob,
  }),
  sv('post', '/service-jobs/{id}/cancel', 'Cancel an open job (no materials taken from stock yet)', {
    permission: 'services.manage',
    status: 200,
    body: c.cancelJobRequest,
    response: c.serviceJob,
  }),
  sv(
    'post',
    '/service-jobs/{id}/photos',
    'Add a photo to a job (the body is the file: JPEG, PNG or WebP); re-encoded without metadata, stored once per client UUID',
    { permission: S_WORK, query: c.servicePhotoQuery, upload: c.AI_PHOTO_TYPES, response: c.servicePhoto },
  ),
  sv(
    'get',
    '/technician/jobs',
    "The caller's open jobs for the coming days, with ranges and stock, for offline work",
    {
      permission: S_WORK,
      query: c.technicianPackQuery,
      response: c.technicianPack,
    },
  ),
  sv(
    'post',
    '/technician/sync',
    'Send work records from the staff app; each is applied, a duplicate, kept as a conflict, or rejected',
    { permission: S_WORK, status: 200, body: c.syncWorkRequest, response: c.syncWorkResult },
  ),
  sv('get', '/service-sync-issues', 'Work records that conflicted and materials stock could not cover', {
    permission: S_READ,
    query: c.syncIssueQuery,
    response: c.page(c.syncIssue),
  }),
  sv(
    'post',
    '/service-sync-issues/{id}/resolve',
    'Apply or discard a conflicting record; take a short material from stock or write it off',
    { permission: 'services.manage', status: 200, body: c.resolveSyncIssueRequest, response: c.syncIssue },
  ),
  sv('get', '/service-reports/{id}', "A finished job's report (by report id or job id) with photo links", {
    permission: S_READ,
    response: c.serviceReport,
  }),
  sv('get', '/service-contracts', 'Maintenance contracts, newest first', {
    permission: S_READ,
    query: c.contractQuery,
    response: c.page(c.serviceContract),
  }),
  sv('get', '/service-contracts/{id}', 'A contract with its lines and upcoming visits', {
    permission: S_READ,
    response: c.serviceContract,
  }),
  sv(
    'post',
    '/service-contracts',
    'Start a recurring maintenance contract (visits are created 14 days ahead)',
    {
      permission: 'services.manage',
      body: c.createContractRequest,
      response: c.serviceContract,
    },
  ),
  sv(
    'patch',
    '/service-contracts/{id}',
    'Change, pause, resume or end a contract (pausing or ending cancels unstarted visits)',
    {
      permission: 'services.manage',
      body: c.updateContractRequest,
      response: c.serviceContract,
    },
  ),
  sv('get', '/service-bills', 'Service bills; open ones wait at the till', {
    permission: [...S_READ, 'pos.sell'],
    query: c.billQuery,
    response: c.page(c.serviceBill),
  }),
  sv('get', '/service-bills/{id}', 'A service bill with its lines', {
    permission: [...S_READ, 'pos.sell'],
    response: c.serviceBill,
  }),
  sv('patch', '/service-bills/{id}', "Replace an open bill's lines", {
    permission: 'services.manage',
    body: c.updateBillRequest,
    response: c.serviceBill,
  }),
  sv('post', '/service-bills/{id}/cancel', 'Cancel an open bill', {
    permission: 'services.manage',
    status: 200,
    body: c.cancelBillRequest,
    response: c.serviceBill,
  }),
  me(
    'get',
    '/me/shops/{linkId}/services',
    'Your service requests, quotations, reports and upcoming visits at a shop',
    {
      response: c.myServices,
    },
  ),
  me(
    'post',
    '/me/shops/{linkId}/service-requests',
    'Ask a shop for a service (needs a linked customer record)',
    {
      body: c.myServiceRequestCreate,
      response: c.myServices,
    },
  ),
  me('post', '/me/service-quotations/{id}/decision', 'Approve or decline a quotation from a shop', {
    status: 200,
    body: c.myQuotationDecision,
    response: z.object({ status: z.enum(['approved', 'declined']) }),
  }),
  me('get', '/me/service-reports/{id}', 'A service report from a shop, with photo links', {
    response: c.serviceReport,
  }),
);

// Milestone 11b: online store, orders and payments (ADR-039) ------------------------------------------
const shop = route('commerce', 'ecommerce');
const wholesaleShop = route('commerce', 'wholesale');
const SF_READ = ['storefront.manage', 'orders.read', 'orders.manage'] as const;
const O_READ = ['orders.read', 'orders.manage'] as const;
const store = (
  method: RouteDoc['method'],
  path: string,
  summary: string,
  auth: 'public' | 'user',
  extra: Omit<RouteDoc, 'method' | 'path' | 'summary' | 'tag' | 'auth' | 'status'> & { status?: number },
): RouteDoc => ({ method, path, summary, tag: 'commerce', auth, status: 200, ...extra });
const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

ROUTES.push(
  shop('get', '/storefront/settings', 'Online store settings and PayMongo connection', {
    permission: SF_READ,
    response: c.storefrontSettings,
  }),
  shop('patch', '/storefront/settings', 'Change the online store settings', {
    permission: 'storefront.manage',
    body: c.updateStorefrontSettingsRequest,
    response: c.storefrontSettings,
  }),
  shop(
    'put',
    '/storefront/gateway',
    "Connect the shop's own PayMongo account (keys checked, stored encrypted)",
    {
      permission: 'storefront.manage',
      body: c.connectGatewayRequest,
      response: c.storefrontSettings,
    },
  ),
  shop('patch', '/storefront/gateway', 'Choose the online payment methods offered', {
    permission: 'storefront.manage',
    body: c.gatewayMethodsRequest,
    response: c.storefrontSettings,
  }),
  shop('delete', '/storefront/gateway', 'Disconnect PayMongo', {
    permission: 'storefront.manage',
    response: c.storefrontSettings,
  }),
  shop('get', '/storefront/branches', 'Branches and their online store settings', {
    permission: SF_READ,
    response: z.array(c.storefrontBranch),
  }),
  shop('put', '/storefront/branches/{branchId}', 'Set whether a branch sells online, and how', {
    permission: 'storefront.manage',
    body: c.upsertStorefrontBranchRequest,
    response: c.storefrontBranch,
  }),
  shop('get', '/storefront/zones', 'Delivery and courier zones', {
    permission: SF_READ,
    query: z.object({ branchId: c.uuid.optional() }),
    response: z.array(c.deliveryZone),
  }),
  shop('post', '/storefront/zones', 'Add a delivery or courier zone (livestock never by courier)', {
    permission: 'storefront.manage',
    body: c.createZoneRequest,
    response: c.deliveryZone,
  }),
  shop('patch', '/storefront/zones/{id}', 'Change a zone', {
    permission: 'storefront.manage',
    body: c.updateZoneRequest,
    response: c.deliveryZone,
  }),
  shop('get', '/storefront/items', 'Products and livestock listings, and whether each is sold online', {
    permission: SF_READ,
    query: c.storefrontItemQuery,
    response: page(c.storefrontItem),
  }),
  shop('put', '/storefront/items/{kind}/{id}', 'Publish or withdraw a product or livestock listing online', {
    permission: 'storefront.manage',
    body: c.publishItemRequest,
    response: c.storefrontItem,
  }),
  shop(
    'post',
    '/storefront/items/bulk',
    'Publish or withdraw many items at once: the chosen ones, or all matching a filter',
    {
      permission: 'storefront.manage',
      body: c.bulkPublishRequest,
      response: c.bulkPublishResult,
      status: 200,
    },
  ),
  store('get', '/store/{slug}', "A shop's online store: name, branches, pickup and delivery", 'public', {
    response: c.storeInfo,
  }),
  store('get', '/store/{slug}/catalog', 'What a branch sells online, with availability', 'public', {
    query: c.catalogQuery,
    response: c.catalogPage,
  }),
  store('get', '/store/{slug}/items/{kind}/{id}', 'One product or livestock listing at a branch', 'public', {
    query: z.object({ branchId: c.uuid, wholesale: z.enum(['true', 'false']).optional() }),
    response: c.storeItemDetail,
  }),
  store(
    'get',
    '/store/{slug}/viewer',
    'Whether the signed-in person may order for a business here, and its credit left',
    'public',
    { response: c.storeViewer },
  ),
  store('post', '/store/{slug}/quote', 'Price a cart: lines, fee, total and any problems', 'public', {
    body: c.quoteCartRequest,
    response: c.cartQuote,
  }),
  store(
    'post',
    '/store/{slug}/orders',
    'Place an order (verified email; online payment opens a PayMongo checkout)',
    'user',
    {
      status: 201,
      body: c.placeOrderRequest,
      response: c.placeOrderResponse,
    },
  ),
  store('get', '/me/orders', 'Your online orders, newest first', 'user', {
    query: c.myOrdersQuery,
    response: page(c.myOrderSummary),
  }),
  store('get', '/me/orders/{id}', 'One of your orders, with its tracking', 'user', { response: c.myOrder }),
  store('post', '/me/orders/{id}/pay', 'A PayMongo checkout link for an order awaiting payment', 'user', {
    idempotent: true,
    response: c.checkoutLinkResponse,
  }),
  store('post', '/me/orders/{id}/refresh', 'Ask PayMongo again whether the order is paid', 'user', {
    response: c.myOrder,
  }),
  store('post', '/me/orders/{id}/cancel', 'Cancel an order that is not paid yet', 'user', {
    response: c.myOrder,
  }),
  store(
    'post',
    '/webhooks/paymongo/{tenantId}',
    'PayMongo events for one shop (signature checked; the checkout is read again)',
    'public',
    {
      response: z.object({ received: z.literal(true) }),
    },
  ),
  shop('get', '/orders', 'Online orders', {
    permission: O_READ,
    query: c.orderQuery,
    response: page(c.orderSummary),
  }),
  shop('get', '/orders/{id}', 'An online order with lines, payments and events', {
    permission: O_READ,
    response: c.order,
  }),
  shop('post', '/orders/{id}/status', 'Move an order along (preparing, ready, delivered)', {
    status: 200,
    permission: 'orders.manage',
    body: c.moveOrderRequest,
    response: c.order,
  }),
  shop('post', '/orders/{id}/confirm', 'Confirm a submitted wholesale order (quantities may be lowered)', {
    status: 200,
    permission: 'orders.manage',
    idempotent: true,
    body: c.confirmOrderRequest,
    response: c.order,
  }),
  shop('post', '/orders/{id}/tracking', 'Add a tracking note the buyer sees', {
    status: 200,
    permission: 'orders.manage',
    body: c.trackingRequest,
    response: c.order,
  }),
  shop('post', '/orders/{id}/cancel', 'Cancel an order (a paid order is refunded through PayMongo first)', {
    status: 200,
    permission: 'orders.manage',
    idempotent: true,
    body: c.cancelOrderRequest,
    response: c.order,
  }),
  shop(
    'post',
    '/orders/{id}/payments/{paymentId}/refund',
    'Refund a payment that arrived after its order closed',
    {
      status: 200,
      permission: 'orders.manage',
      idempotent: true,
      response: c.order,
    },
  ),
  wholesaleShop('get', '/wholesale-buyers', 'People invited to order online for wholesale customers', {
    permission: ['wholesale_buyers.manage', 'customers.read'],
    query: c.wholesaleBuyerQuery,
    response: page(c.wholesaleBuyer),
  }),
  wholesaleShop('post', '/wholesale-buyers', 'Invite someone by email to order for a wholesale customer', {
    status: 201,
    permission: 'wholesale_buyers.manage',
    body: c.inviteBuyerRequest,
    response: c.wholesaleBuyer,
  }),
  wholesaleShop('post', '/wholesale-buyers/{id}/resend', 'Send an open invitation again with a new link', {
    status: 200,
    permission: 'wholesale_buyers.manage',
    response: c.wholesaleBuyer,
  }),
  wholesaleShop('post', '/wholesale-buyers/{id}/revoke', 'Remove a buyer or withdraw an invitation', {
    status: 200,
    permission: 'wholesale_buyers.manage',
    response: c.wholesaleBuyer,
  }),
  store('get', '/buyer-invitations/{token}', 'What a wholesale buyer invitation link is for', 'public', {
    response: c.buyerInvitation,
  }),
  store(
    'post',
    '/buyer-invitations/{token}/accept',
    'Accept an invitation sent to your confirmed email',
    'user',
    { response: z.object({ status: z.string(), slug: z.string().nullable() }) },
  ),
  store('post', '/buyer-invitations/{token}/decline', 'Decline an invitation', 'user', {
    response: z.object({ status: z.string(), slug: z.string().nullable() }),
  }),
  store('get', '/me/stores', 'Your linked shops that sell online', 'user', { response: c.myStoreList }),
  shop('get', '/pos/orders', "Online orders waiting at this till's warehouse", {
    permission: 'pos.sell',
    query: c.tillOrderQuery,
    response: z.array(c.tillOrder),
  }),
);

// Aquarium devices (Milestone 12a, ADR-041) ---------------------------------------------------------
const iot = route('iot', 'iot');
const IOT_READ = ['iot.read', 'iot.manage', 'iot.calibrate', 'iot.alerts.manage'] as const;
ROUTES.push(
  iot('get', '/devices', 'Devices of the business (retired ones only when asked)', {
    permission: IOT_READ,
    query: c.deviceQuery,
    response: page(c.deviceSummary),
  }),
  iot('post', '/devices', 'Register a device, optionally on a tank', {
    permission: 'iot.manage',
    body: c.createDeviceRequest,
    response: c.device,
  }),
  iot(
    'get',
    '/devices/{id}',
    'A device: its tank, credential, calibrations, latest readings and connection details',
    {
      permission: IOT_READ,
      response: c.device,
    },
  ),
  iot('patch', '/devices/{id}', 'Edit a device, disable it, or retire it (final)', {
    permission: 'iot.manage',
    body: c.updateDeviceRequest,
    response: c.device,
  }),
  iot('get', '/devices/{id}/status', 'Whether a device is online, its last status message and firmware', {
    permission: IOT_READ,
    response: c.deviceStatusView,
  }),
  iot('post', '/devices/{id}/credentials', 'Issue a new secret (shown once); any earlier one stops working', {
    permission: 'iot.manage',
    response: c.issuedCredential,
  }),
  iot('post', '/devices/{id}/credentials/revoke', "Revoke the device's secret", {
    permission: 'iot.manage',
    response: c.device,
  }),
  iot('put', '/devices/{id}/tank', 'Place the device on a tank, or take it off (tankId null)', {
    permission: 'iot.manage',
    body: c.assignDeviceRequest,
    response: c.device,
  }),
  iot('get', '/devices/{id}/calibrations', "A device's calibrations, newest first", {
    permission: IOT_READ,
    response: z.object({ items: z.array(c.calibrationView) }),
  }),
  iot('post', '/devices/{id}/calibrations', 'Record a calibration; its offset applies to later readings', {
    permission: ['iot.calibrate', 'iot.manage'],
    body: c.recordCalibrationRequest,
    response: c.calibrationView,
  }),
  iot('get', '/devices/{id}/telemetry', 'Readings of one metric as raw, hourly or daily points', {
    permission: IOT_READ,
    query: c.telemetryQuery,
    response: c.telemetrySeries,
  }),
  {
    method: 'post',
    path: '/devices/{id}/telemetry',
    summary: 'A device sends readings over HTTP (same validation as MQTT)',
    tag: 'iot',
    auth: 'device',
    body: c.telemetryMessage,
    response: c.telemetryResult,
    status: 200,
  },
  iot('get', '/device-alerts', 'Device alerts: out of range, leak, no data', {
    permission: IOT_READ,
    query: c.alertQuery,
    response: page(c.deviceAlert),
  }),
  iot('get', '/device-alerts/{id}', 'One device alert', { permission: IOT_READ, response: c.deviceAlert }),
  iot('post', '/device-alerts/{id}/acknowledge', 'Acknowledge an open alert', {
    permission: 'iot.alerts.manage',
    response: c.deviceAlert,
  }),
  iot('post', '/device-alerts/{id}/resolve', 'Resolve an alert with the action taken', {
    permission: 'iot.alerts.manage',
    body: c.resolveAlertRequest,
    response: c.deviceAlert,
  }),
  iot(
    'get',
    '/tanks/{id}/sensors',
    "The tank's devices with their latest readings, its sensor limits and open alerts",
    {
      permission: IOT_READ,
      response: c.tankSensors,
    },
  ),
  iot('put', '/tanks/{id}/sensor-limits', "Replace the tank's limits for water level, flow and pump power", {
    permission: 'iot.manage',
    body: c.setSensorLimitsRequest,
    response: c.tankSensors,
  }),
  iot('get', '/iot/settings', 'How device alerts are confirmed', {
    permission: IOT_READ,
    response: c.iotSettings,
  }),
  iot('put', '/iot/settings', 'Change how device alerts are confirmed', {
    permission: 'iot.manage',
    body: c.updateIotSettingsRequest,
    response: c.iotSettings,
  }),
  // Equipment control (Milestone 12b, ADR-042)
  iot(
    'post',
    '/devices/{id}/outputs',
    'Add a light, feeder or pump the device controls, with its safety limits',
    {
      permission: 'iot.manage',
      body: c.createOutputRequest,
      response: c.deviceOutput,
    },
  ),
  iot(
    'patch',
    '/devices/{id}/outputs/{outputId}',
    'Rename an output, change its safety limits, or remove it',
    {
      permission: 'iot.manage',
      body: c.updateOutputRequest,
      response: c.deviceOutput.nullable(),
    },
  ),
  iot(
    'post',
    '/devices/{id}/commands',
    "Switch a light or pump, or run a feeder, within the output's safety limits; the device must acknowledge",
    {
      permission: 'iot.command.send',
      body: c.sendCommandRequest,
      response: c.deviceCommand,
      idempotent: true,
    },
  ),
  iot('get', '/devices/{id}/commands', "A device's commands, newest first", {
    permission: IOT_READ,
    query: c.commandQuery,
    response: page(c.deviceCommand),
  }),
  iot('get', '/device-commands/{id}', 'One command and its delivery', {
    permission: IOT_READ,
    response: c.deviceCommand,
  }),
  iot(
    'get',
    '/devices/{id}/config',
    "The device's latest light and feeding schedule and the version it runs",
    {
      permission: IOT_READ,
      response: c.deviceConfig,
    },
  ),
  iot('put', '/devices/{id}/config', 'Save a new schedule version and send it to the device, which runs it', {
    permission: 'iot.command.send',
    body: c.scheduleRequest,
    response: c.deviceConfig,
    idempotent: true,
  }),
  iot('get', '/tanks/{id}/automation', "Whether a confirmed leak switches the tank's pumps off", {
    permission: IOT_READ,
    response: c.tankAutomation,
  }),
  iot('put', '/tanks/{id}/automation', 'Turn the leak rule on or off for a tank', {
    permission: 'iot.manage',
    body: c.setTankAutomationRequest,
    response: c.tankAutomation,
  }),
  iot('get', '/iot/firmware', 'Approved firmware versions per manufacturer and model', {
    permission: IOT_READ,
    response: z.object({ items: z.array(c.firmwareApproval) }),
  }),
  iot('put', '/iot/firmware', "Set a model's approved firmware version", {
    permission: 'iot.manage',
    body: c.setFirmwareApprovalRequest,
    response: z.object({ items: z.array(c.firmwareApproval) }),
  }),
  iot('delete', '/iot/firmware/{id}', 'Remove an approved version', {
    permission: 'iot.manage',
    response: z.object({ items: z.array(c.firmwareApproval) }),
  }),
  {
    method: 'post',
    path: '/devices/{id}/status',
    summary: 'A device reports its status, output states and manual overrides over HTTP',
    tag: 'iot',
    auth: 'device',
    body: c.deviceStatusMessage,
    response: z.object({ accepted: z.boolean() }),
    status: 200,
  },
  {
    method: 'get',
    path: '/devices/{id}/commands/pending',
    summary: 'An HTTP device fetches its commands; each is handed out once',
    tag: 'iot',
    auth: 'device',
    response: z.object({ items: z.array(c.commandMessage) }),
    status: 200,
  },
  {
    method: 'post',
    path: '/devices/{id}/commands/{commandId}/ack',
    summary: 'A device answers a command: done or refused, with the output state',
    tag: 'iot',
    auth: 'device',
    body: c.commandAck.omit({ id: true }),
    response: c.ackResult,
    status: 200,
  },
);

function queryParams(s: z.ZodType) {
  const json = schema(s, 'input') as { properties?: Record<string, unknown>; required?: string[] };
  return Object.entries(json.properties ?? {}).map(([name, sch]) => ({
    name,
    in: 'query',
    required: json.required?.includes(name) ?? false,
    schema: sch,
  }));
}

export function buildOpenApiDocument() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of ROUTES) {
    const parameters: unknown[] = [];
    for (const m of r.path.matchAll(/\{(\w+)\}/g)) {
      const name = m[1]!;
      parameters.push(
        name === 'id'
          ? idParam[0]
          : name === 'slug' || name === 'token'
            ? { name, in: 'path', required: true, schema: { type: 'string' } }
            : name === 'kind' && r.path.startsWith('/store')
              ? {
                  name,
                  in: 'path',
                  required: true,
                  schema: { type: 'string', enum: [...c.storefrontItemKind.options] },
                }
              : name === 'kind'
                ? { name, in: 'path', required: true, schema: { type: 'string', enum: [...c.IMPORT_KINDS] } }
                : name === 'feature'
                  ? {
                      name,
                      in: 'path',
                      required: true,
                      schema: { type: 'string', enum: [...c.AI_FEATURE_KEYS] },
                    }
                  : { name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      );
    }
    if (r.auth === 'tenant' && !r.path.startsWith('/tenants/')) {
      parameters.push({
        name: 'X-Tenant-Id',
        in: 'header',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      });
    }
    if (r.auth !== 'public' && r.auth !== 'device' && r.method !== 'get') {
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: r.idempotent ?? false,
        schema: { type: 'string', minLength: 8, maxLength: 200 },
      });
    }
    if (r.query) parameters.push(...queryParams(r.query));
    const permission =
      r.permission === undefined
        ? undefined
        : typeof r.permission === 'string'
          ? [r.permission]
          : r.permission;
    const notes = [
      r.auth === 'platform' ? 'Platform staff only, signed in with two-step verification.' : null,
      r.auth === 'device'
        ? 'A device signs in with HTTP Basic: its id as the user name and its secret as the password.'
        : null,
      permission ? `Requires any of: ${permission.map((p) => `\`${p}\``).join(', ')}.` : null,
      r.feature ? `Needs the plan feature \`${r.feature}\`.` : null,
    ].filter(Boolean);
    (paths[r.path] ??= {})[r.method] = {
      tags: [r.tag],
      summary: r.summary,
      ...(notes.length > 0 && { description: notes.join(' ') }),
      ...(permission && { 'x-permissions': permission }),
      ...(r.feature && { 'x-feature': r.feature }),
      security: r.auth === 'public' ? [] : r.auth === 'device' ? [{ deviceBasic: [] }] : [{ bearer: [] }],
      ...(parameters.length > 0 && { parameters }),
      ...(r.body && {
        requestBody: { required: true, content: { 'application/json': { schema: schema(r.body, 'input') } } },
      }),
      ...(r.upload && {
        requestBody: {
          required: true,
          content: Object.fromEntries(
            r.upload.map((t) => [t, { schema: { type: 'string', format: 'binary' } }]),
          ),
        },
      }),
      responses: {
        [String(r.status)]:
          r.status === 204
            ? { description: 'No content' }
            : {
                description: 'Success',
                ...(r.response && {
                  content: { 'application/json': { schema: schema(r.response, 'output') } },
                }),
                ...(r.download && {
                  content: Object.fromEntries(r.download.map((t) => [t, { schema: { type: 'string' } }])),
                }),
              },
        default: { description: 'Error', content: { 'application/json': { schema: errorSchema } } },
      },
    };
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'ABOS API',
      version: '1.0.0',
      description: 'Aquatic Business Operating System. Milestone 7a: aquatic care.',
    },
    servers: [{ url: '/api/v1' }],
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        deviceBasic: { type: 'http', scheme: 'basic' },
      },
    },
    paths,
  };
}
