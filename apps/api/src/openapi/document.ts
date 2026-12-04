import * as c from '@abos/contracts';
import { z } from 'zod';

/**
 * Every API route, documented from the same Zod schemas the API validates with.
 * A test fails if a registered route is missing here or a listed route does not exist.
 */
export interface RouteDoc {
  method: 'get' | 'post' | 'patch' | 'delete';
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
    | 'platform'
    | 'system';
  /**
   * public: no token; user: signed in; tenant: signed in, X-Tenant-Id (or the path id) and membership;
   * platform: platform staff with an MFA-verified session (ADR-006).
   */
  auth: 'public' | 'user' | 'tenant' | 'platform';
  permission?: c.Permission | readonly c.Permission[] | c.PlatformPermission;
  /** The plan feature the route needs (ADR-019). */
  feature?: c.Feature;
  body?: z.ZodType;
  /** The body is a file of one of these types, not JSON. */
  upload?: readonly string[];
  query?: z.ZodType;
  response?: z.ZodType;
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
    if (r.path.includes('{id}')) parameters.push(...idParam);
    if (r.auth === 'tenant' && !r.path.startsWith('/tenants/')) {
      parameters.push({
        name: 'X-Tenant-Id',
        in: 'header',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      });
    }
    if (r.auth !== 'public' && r.method !== 'get') {
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: false,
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
      permission ? `Requires any of: ${permission.map((p) => `\`${p}\``).join(', ')}.` : null,
      r.feature ? `Needs the plan feature \`${r.feature}\`.` : null,
    ].filter(Boolean);
    (paths[r.path] ??= {})[r.method] = {
      tags: [r.tag],
      summary: r.summary,
      ...(notes.length > 0 && { description: notes.join(' ') }),
      ...(permission && { 'x-permissions': permission }),
      ...(r.feature && { 'x-feature': r.feature }),
      security: r.auth === 'public' ? [] : [{ bearer: [] }],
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
      description:
        'Aquatic Business Operating System. Milestone 2: subscriptions, entitlements, control plane and catalog.',
    },
    servers: [{ url: '/api/v1' }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    paths,
  };
}
