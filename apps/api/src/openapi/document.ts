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
  tag: 'auth' | 'tenants' | 'locations' | 'members' | 'access' | 'audit' | 'system';
  /** public: no token; user: signed in; tenant: signed in, X-Tenant-Id (or the path id) and membership. */
  auth: 'public' | 'user' | 'tenant';
  permission?: c.Permission | readonly c.Permission[];
  body?: z.ZodType;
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
    (paths[r.path] ??= {})[r.method] = {
      tags: [r.tag],
      summary: r.summary,
      ...(permission && { description: `Requires any of: ${permission.map((p) => `\`${p}\``).join(', ')}.` }),
      ...(permission && { 'x-permissions': permission }),
      security: r.auth === 'public' ? [] : [{ bearer: [] }],
      ...(parameters.length > 0 && { parameters }),
      ...(r.body && {
        requestBody: { required: true, content: { 'application/json': { schema: schema(r.body, 'input') } } },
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
      description: 'Aquatic Business Operating System. Milestone 1: platform foundation.',
    },
    servers: [{ url: '/api/v1' }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    paths,
  };
}
