import { z } from 'zod';
import { email, isoDateTime, password, personName, uuid } from './common.js';

/** Web clients get the refresh token as an httpOnly cookie; native clients ask for it in the body. */
export const tokenDelivery = z.enum(['cookie', 'body']).default('cookie');

export const registerRequest = z.object({ email, password, name: personName });

export const loginRequest = z.object({
  email,
  password: z.string().min(1).max(128),
  tokenDelivery,
});

export const tokenResponse = z.object({
  accessToken: z.string(),
  accessTokenExpiresAt: isoDateTime,
  refreshToken: z.string().optional(),
});

export const loginResponse = z.union([
  tokenResponse.extend({ mfaRequired: z.literal(false) }),
  z.object({ mfaRequired: z.literal(true), mfaToken: z.string() }),
]);

export const mfaVerifyRequest = z
  .object({
    mfaToken: z.string().min(1),
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    recoveryCode: z.string().trim().min(8).max(32).optional(),
    tokenDelivery,
  })
  .refine((v) => Boolean(v.code) !== Boolean(v.recoveryCode), 'Give either a code or a recovery code');

export const refreshRequest = z.object({ refreshToken: z.string().optional(), tokenDelivery });

export const verifyEmailRequest = z.object({ token: z.string().min(16).max(200) });
export const passwordResetRequest = z.object({ email });
export const passwordResetConfirm = z.object({ token: z.string().min(16).max(200), password });
export const changePasswordRequest = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: password,
});

export const mfaSetupResponse = z.object({ otpauthUrl: z.string(), secret: z.string() });
export const mfaEnableRequest = z.object({ code: z.string().regex(/^\d{6}$/) });
export const mfaEnableResponse = z.object({ recoveryCodes: z.array(z.string()) });
export const mfaDisableRequest = z.object({
  password: z.string().min(1).max(128),
  code: z.string().regex(/^\d{6}$/),
});

export const membershipSummary = z.object({
  tenantId: uuid,
  tenantName: z.string(),
  tenantSlug: z.string(),
  tenantStatus: z.enum(['active', 'suspended']),
  isOwner: z.boolean(),
});

export const meResponse = z.object({
  user: z.object({
    id: uuid,
    email: z.string(),
    name: z.string(),
    emailVerified: z.boolean(),
    mfaEnabled: z.boolean(),
  }),
  session: z.object({ id: uuid, mfaVerified: z.boolean() }),
  memberships: z.array(membershipSummary),
  /** Set for platform staff (ADR-006); the control plane also needs an MFA-verified session. */
  platformRole: z.string().nullable(),
});

export const sessionItem = z.object({
  id: uuid,
  current: z.boolean(),
  createdAt: isoDateTime,
  lastUsedAt: isoDateTime,
  expiresAt: isoDateTime,
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
});
export const sessionList = z.object({ items: z.array(sessionItem) });

/**
 * First-run setup: the first super admin (platform_admin). The setup code is printed by the API at
 * start-up in development, or set as SETUP_TOKEN in production.
 */
export const setupStatus = z.object({ needed: z.boolean() });
export const setupRequest = z.object({
  code: z.string().trim().min(6).max(200),
  email,
  password,
  name: personName,
});

export type RegisterRequest = z.infer<typeof registerRequest>;
export type LoginRequest = z.infer<typeof loginRequest>;
export type LoginResponse = z.infer<typeof loginResponse>;
export type TokenResponse = z.infer<typeof tokenResponse>;
export type MeResponse = z.infer<typeof meResponse>;
export type SessionItem = z.infer<typeof sessionItem>;
