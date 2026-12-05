import { Inject, Injectable } from '@nestjs/common';
import type { LoginResponse, MeResponse, SessionItem } from '@abos/contracts';
import {
  appendAudit,
  platformStaff,
  type Database,
  emitEvent,
  memberships,
  mfaRecoveryCodes,
  refreshTokens,
  sessions,
  tenants,
  type Tx,
  users,
  userTokens,
  withUser,
} from '@abos/database';
import {
  decryptSecret,
  deriveToken,
  encryptSecret,
  hashToken,
  normalizeRecoveryCode,
  randomToken,
  recoveryCodes,
} from '@abos/security';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { and, desc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import * as OTPAuth from 'otpauth';
import type { AppConfig } from '../config.js';
import { AppError } from '../common/errors.js';
import type { AuthContext } from '../common/request.js';
import { CONFIG, DB } from '../common/tokens.js';
import { JwtService } from './jwt.service.js';

export interface ClientMeta {
  ip: string | null;
  userAgent: string | null;
}

export interface IssuedTokens {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

const SESSION_DAYS = 30;
const EMAIL_TOKEN_HOURS = 24;
const RESET_TOKEN_MINUTES = 60;
/** Two tabs refreshing at once present the same token; within this window that is not treated as theft. */
const REFRESH_GRACE_SECONDS = 10;
/** A valid Argon2id hash of a random string, verified when the email is unknown so timing does not reveal it. */
let dummyHash: Promise<string> | undefined;

@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(JwtService) private readonly jwt: JwtService,
  ) {}

  // Registration and email verification --------------------------------------------------------

  /** Always succeeds the same way, so the response does not reveal whether an account exists. */
  async register(input: { email: string; password: string; name: string }, meta: ClientMeta): Promise<void> {
    const passwordHash = await argonHash(input.password);
    await this.db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(eq(users.email, input.email));
      if (existing[0]) {
        await emitEvent(tx, null, 'user.registration_existing', {
          userId: existing[0].id,
          email: input.email,
          name: existing[0].name,
        });
        return;
      }
      await this.createAccount(tx, input.email, input.name, passwordHash, meta);
    });
  }

  /**
   * Inserts an unverified account and queues the confirmation email. Null when the email is taken
   * (including a race with an identical sign-up). Also used by first-run setup.
   */
  async createAccount(
    tx: Tx,
    email: string,
    name: string,
    passwordHash: string,
    meta: ClientMeta,
  ): Promise<string | null> {
    const inserted = await tx
      .insert(users)
      .values({ email, name, passwordHash })
      .onConflictDoNothing()
      .returning({ id: users.id });
    const userId = inserted[0]?.id;
    if (!userId) return null;
    const tokenId = await this.createUserToken(tx, userId, 'email_verification', EMAIL_TOKEN_HOURS * 60);
    await emitEvent(tx, null, 'user.registered', { userId, email, name, tokenId });
    await appendAudit(tx, {
      tenantId: null,
      actorUserId: userId,
      action: 'user.registered',
      entityType: 'user',
      entityId: userId,
      ip: meta.ip,
    });
    return userId;
  }

  async verifyEmail(token: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const userId = await this.consumeUserToken(tx, token, 'email_verification');
      await tx
        .update(users)
        .set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
        .where(eq(users.id, userId));
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: userId,
        action: 'user.email_verified',
        entityType: 'user',
        entityId: userId,
      });
    });
  }

  async resendVerification(auth: AuthContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const user = await this.getUser(tx, auth.userId);
      if (user.emailVerifiedAt) return;
      const tokenId = await this.createUserToken(tx, user.id, 'email_verification', EMAIL_TOKEN_HOURS * 60);
      await emitEvent(tx, null, 'user.verification_requested', {
        userId: user.id,
        email: user.email,
        name: user.name,
        tokenId,
      });
    });
  }

  // Sign-in ----------------------------------------------------------------------------------------

  async login(
    input: { email: string; password: string },
    meta: ClientMeta,
  ): Promise<LoginResponse | IssuedTokens> {
    const rows = await this.db.select().from(users).where(eq(users.email, input.email));
    const user = rows[0];
    dummyHash ??= argonHash(randomToken());
    const ok = await argonVerify(user?.passwordHash ?? (await dummyHash), input.password).catch(() => false);
    if (!user || !ok || user.status !== 'active') {
      await this.db.transaction((tx) =>
        appendAudit(tx, {
          tenantId: null,
          actorUserId: user?.id ?? null,
          action: 'auth.sign_in_failed',
          entityType: 'user',
          entityId: user?.id ?? null,
          metadata: { reason: !user ? 'unknown_email' : !ok ? 'wrong_password' : 'disabled' },
          ip: meta.ip,
        }),
      );
      throw new AppError('invalid_credentials');
    }
    if (user.mfaEnabled) {
      return { mfaRequired: true, mfaToken: await this.jwt.signMfaChallenge(user.id, meta) };
    }
    return this.db.transaction((tx) => this.createSession(tx, user.id, false, meta));
  }

  async verifyMfaLogin(
    input: { mfaToken: string; code?: string | undefined; recoveryCode?: string | undefined },
    meta: ClientMeta,
  ): Promise<IssuedTokens> {
    const userId = await this.jwt.verifyMfaChallenge(input.mfaToken);
    return this.db.transaction(async (tx) => {
      const user = await this.getUser(tx, userId);
      if (!user.mfaEnabled || user.status !== 'active') throw new AppError('token_invalid');
      if (input.code) await this.checkTotp(tx, user, input.code);
      else await this.useRecoveryCode(tx, user.id, input.recoveryCode ?? '');
      return this.createSession(tx, user.id, true, meta, input.recoveryCode ? 'recovery_code' : 'totp');
    });
  }

  async refresh(token: string): Promise<IssuedTokens> {
    const tokenHash = hashToken(token);
    return this.db
      .transaction(async (tx) => {
        const rows = await tx
          .select({
            id: refreshTokens.id,
            usedAt: refreshTokens.usedAt,
            sessionId: sessions.id,
            userId: sessions.userId,
            mfaVerified: sessions.mfaVerified,
            revokedAt: sessions.revokedAt,
            expiresAt: sessions.expiresAt,
            recentlyUsed: sql<boolean>`${refreshTokens.usedAt} > now() - make_interval(secs => ${REFRESH_GRACE_SECONDS})`,
            userStatus: users.status,
          })
          .from(refreshTokens)
          .innerJoin(sessions, eq(sessions.id, refreshTokens.sessionId))
          .innerJoin(users, eq(users.id, sessions.userId))
          .where(eq(refreshTokens.tokenHash, tokenHash))
          .for('update', { of: refreshTokens });
        const row = rows[0];
        if (!row || row.revokedAt || row.expiresAt <= new Date() || row.userStatus !== 'active') {
          throw new AppError('session_expired');
        }
        if (row.usedAt && !row.recentlyUsed) {
          // A refresh token was replayed after rotation: assume it was stolen and end the session.
          await tx
            .update(sessions)
            .set({ revokedAt: sql`now()`, revokeReason: 'refresh_token_reuse' })
            .where(eq(sessions.id, row.sessionId));
          await appendAudit(tx, {
            tenantId: null,
            actorUserId: row.userId,
            action: 'auth.refresh_token_reused',
            entityType: 'session',
            entityId: row.sessionId,
          });
          return null;
        }
        if (!row.usedAt)
          await tx
            .update(refreshTokens)
            .set({ usedAt: sql`now()` })
            .where(eq(refreshTokens.id, row.id));
        return this.issueTokens(tx, row.userId, row.sessionId, row.mfaVerified, row.expiresAt);
      })
      .then((issued) => {
        // Thrown outside the transaction so the revocation above is committed.
        if (!issued) throw new AppError('session_expired');
        return issued;
      });
  }

  async logout(auth: AuthContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(sessions)
        .set({ revokedAt: sql`now()`, revokeReason: 'signed_out' })
        .where(and(eq(sessions.id, auth.sessionId), isNull(sessions.revokedAt)));
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: auth.userId,
        action: 'auth.signed_out',
        entityType: 'session',
        entityId: auth.sessionId,
      });
    });
  }

  async me(auth: AuthContext): Promise<MeResponse> {
    const user = await this.getUser(this.db, auth.userId);
    const [rows, staff] = await withUser(this.db, auth.userId, async (tx) => [
      await tx
        .select({
          tenantId: tenants.id,
          tenantName: tenants.name,
          tenantSlug: tenants.slug,
          tenantStatus: tenants.status,
          isOwner: memberships.isOwner,
        })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.userId, auth.userId), eq(memberships.status, 'active')))
        .orderBy(tenants.name),
      await tx
        .select({ role: platformStaff.role })
        .from(platformStaff)
        .where(eq(platformStaff.userId, auth.userId)),
    ]);
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerifiedAt !== null,
        mfaEnabled: user.mfaEnabled,
      },
      session: { id: auth.sessionId, mfaVerified: auth.mfaVerified },
      memberships: rows.map((r) => ({ ...r, tenantStatus: r.tenantStatus as 'active' | 'suspended' })),
      platformRole: staff[0]?.role ?? null,
    };
  }

  // Passwords --------------------------------------------------------------------------------------

  async requestPasswordReset(email: string, meta: ClientMeta): Promise<void> {
    await this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(users)
        .where(and(eq(users.email, email), eq(users.status, 'active')));
      const user = rows[0];
      if (!user) return;
      const tokenId = await this.createUserToken(tx, user.id, 'password_reset', RESET_TOKEN_MINUTES);
      await emitEvent(tx, null, 'user.password_reset_requested', {
        userId: user.id,
        email: user.email,
        name: user.name,
        tokenId,
      });
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: user.id,
        action: 'auth.password_reset_requested',
        entityType: 'user',
        entityId: user.id,
        ip: meta.ip,
      });
    });
  }

  async confirmPasswordReset(token: string, password: string, meta: ClientMeta): Promise<void> {
    const passwordHash = await argonHash(password);
    await this.db.transaction(async (tx) => {
      const userId = await this.consumeUserToken(tx, token, 'password_reset');
      // The link proved control of the mailbox, so the address counts as verified.
      await tx
        .update(users)
        .set({ passwordHash, emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
        .where(eq(users.id, userId));
      await this.revokeAllSessions(tx, userId, 'password_reset');
      await this.passwordChanged(tx, userId, meta, 'auth.password_reset');
    });
  }

  async changePassword(auth: AuthContext, current: string, next: string, meta: ClientMeta): Promise<void> {
    const user = await this.getUser(this.db, auth.userId);
    if (!(await argonVerify(user.passwordHash, current).catch(() => false)))
      throw new AppError('invalid_credentials');
    const passwordHash = await argonHash(next);
    await this.db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, auth.userId));
      await this.revokeAllSessions(tx, auth.userId, 'password_changed', auth.sessionId);
      await this.passwordChanged(tx, auth.userId, meta, 'auth.password_changed');
    });
  }

  // Two-step verification --------------------------------------------------------------------------

  async mfaSetup(auth: AuthContext): Promise<{ otpauthUrl: string; secret: string }> {
    const user = await this.getUser(this.db, auth.userId);
    if (user.mfaEnabled) throw new AppError('mfa_already_enabled');
    const secret = new OTPAuth.Secret({ size: 20 });
    await this.db
      .update(users)
      .set({ mfaPendingSecretEnc: encryptSecret(this.config.MFA_ENCRYPTION_KEY, secret.base32) })
      .where(eq(users.id, user.id));
    return { otpauthUrl: this.totp(user.email, secret.base32).toString(), secret: secret.base32 };
  }

  async mfaEnable(auth: AuthContext, code: string): Promise<{ recoveryCodes: string[] }> {
    return this.db.transaction(async (tx) => {
      const user = await this.getUser(tx, auth.userId);
      if (user.mfaEnabled) throw new AppError('mfa_already_enabled');
      if (!user.mfaPendingSecretEnc) throw new AppError('mfa_setup_not_started');
      const secret = decryptSecret(this.config.MFA_ENCRYPTION_KEY, user.mfaPendingSecretEnc);
      const step = this.matchStep(user.email, secret, code);
      if (step === null) throw new AppError('mfa_invalid_code');
      await tx
        .update(users)
        .set({
          mfaEnabled: true,
          mfaSecretEnc: user.mfaPendingSecretEnc,
          mfaPendingSecretEnc: null,
          mfaLastStep: step,
        })
        .where(eq(users.id, user.id));
      const codes = recoveryCodes();
      await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, user.id));
      await tx
        .insert(mfaRecoveryCodes)
        .values(codes.map((c) => ({ userId: user.id, codeHash: hashToken(c) })));
      // This session just proved the second factor.
      await tx.update(sessions).set({ mfaVerified: true }).where(eq(sessions.id, auth.sessionId));
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: user.id,
        action: 'auth.mfa_enabled',
        entityType: 'user',
        entityId: user.id,
      });
      return { recoveryCodes: codes };
    });
  }

  async mfaDisable(auth: AuthContext, password: string, code: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const user = await this.getUser(tx, auth.userId);
      if (!user.mfaEnabled) throw new AppError('mfa_not_enabled');
      if (!(await argonVerify(user.passwordHash, password).catch(() => false)))
        throw new AppError('invalid_credentials');
      await this.checkTotp(tx, user, code);
      await tx
        .update(users)
        .set({ mfaEnabled: false, mfaSecretEnc: null, mfaPendingSecretEnc: null, mfaLastStep: null })
        .where(eq(users.id, user.id));
      await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, user.id));
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: user.id,
        action: 'auth.mfa_disabled',
        entityType: 'user',
        entityId: user.id,
      });
    });
  }

  // Sessions ---------------------------------------------------------------------------------------

  async listSessions(auth: AuthContext): Promise<SessionItem[]> {
    const rows = await this.db
      .select()
      .from(sessions)
      .where(
        and(eq(sessions.userId, auth.userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, sql`now()`)),
      )
      .orderBy(desc(sessions.lastUsedAt));
    return rows.map((s) => ({
      id: s.id,
      current: s.id === auth.sessionId,
      createdAt: s.createdAt.toISOString(),
      lastUsedAt: s.lastUsedAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      userAgent: s.userAgent,
      ip: s.ip,
    }));
  }

  async revokeSession(auth: AuthContext, sessionId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const rows = await tx
        .update(sessions)
        .set({ revokedAt: sql`now()`, revokeReason: 'revoked_by_user' })
        .where(and(eq(sessions.id, sessionId), eq(sessions.userId, auth.userId), isNull(sessions.revokedAt)))
        .returning({ id: sessions.id });
      if (rows.length === 0) throw new AppError('not_found');
      await appendAudit(tx, {
        tenantId: null,
        actorUserId: auth.userId,
        action: 'auth.session_revoked',
        entityType: 'session',
        entityId: sessionId,
      });
    });
  }

  // Internals --------------------------------------------------------------------------------------

  private async createSession(
    tx: Tx,
    userId: string,
    mfaVerified: boolean,
    meta: ClientMeta,
    method: 'password' | 'totp' | 'recovery_code' = 'password',
  ): Promise<IssuedTokens> {
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
    const rows = await tx
      .insert(sessions)
      .values({ userId, mfaVerified, expiresAt, ip: meta.ip, userAgent: meta.userAgent })
      .returning({ id: sessions.id });
    const sessionId = rows[0]!.id;
    await appendAudit(tx, {
      tenantId: null,
      actorUserId: userId,
      action: 'auth.signed_in',
      entityType: 'session',
      entityId: sessionId,
      metadata: { method },
      ip: meta.ip,
    });
    return this.issueTokens(tx, userId, sessionId, mfaVerified, expiresAt);
  }

  private async issueTokens(
    tx: Tx,
    userId: string,
    sessionId: string,
    mfaVerified: boolean,
    sessionExpiresAt: Date,
  ): Promise<IssuedTokens> {
    const refreshToken = randomToken();
    await tx.insert(refreshTokens).values({ sessionId, tokenHash: hashToken(refreshToken) });
    const access = await this.jwt.signAccess({ userId, sessionId, mfaVerified });
    return {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt.toISOString(),
      refreshToken,
      refreshExpiresAt: sessionExpiresAt,
    };
  }

  private async createUserToken(
    tx: Tx,
    userId: string,
    purpose: 'email_verification' | 'password_reset',
    minutes: number,
  ): Promise<string> {
    // Earlier unused links of the same kind stop working.
    await tx
      .update(userTokens)
      .set({ usedAt: sql`now()` })
      .where(and(eq(userTokens.userId, userId), eq(userTokens.purpose, purpose), isNull(userTokens.usedAt)));
    const idRows = await tx.execute<{ id: string }>(sql`select app_uuid_v7() as id`);
    const id = idRows[0]!.id;
    await tx.insert(userTokens).values({
      id,
      userId,
      purpose,
      tokenHash: hashToken(deriveToken(this.config.TOKEN_SECRET, purpose, id)),
      expiresAt: new Date(Date.now() + minutes * 60_000),
    });
    return id;
  }

  private async consumeUserToken(
    tx: Tx,
    token: string,
    purpose: 'email_verification' | 'password_reset',
  ): Promise<string> {
    const rows = await tx
      .update(userTokens)
      .set({ usedAt: sql`now()` })
      .where(
        and(
          eq(userTokens.tokenHash, hashToken(token)),
          eq(userTokens.purpose, purpose),
          isNull(userTokens.usedAt),
          gt(userTokens.expiresAt, sql`now()`),
        ),
      )
      .returning({ userId: userTokens.userId });
    if (!rows[0]) throw new AppError('token_invalid');
    return rows[0].userId;
  }

  private async revokeAllSessions(tx: Tx, userId: string, reason: string, except?: string): Promise<void> {
    await tx
      .update(sessions)
      .set({ revokedAt: sql`now()`, revokeReason: reason })
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          except ? ne(sessions.id, except) : undefined,
        ),
      );
  }

  private async passwordChanged(tx: Tx, userId: string, meta: ClientMeta, action: string): Promise<void> {
    const user = await this.getUser(tx, userId);
    await emitEvent(tx, null, 'user.password_changed', { userId, email: user.email, name: user.name });
    await appendAudit(tx, {
      tenantId: null,
      actorUserId: userId,
      action,
      entityType: 'user',
      entityId: userId,
      ip: meta.ip,
    });
  }

  private async getUser(tx: Tx | Database, userId: string) {
    const rows = await tx.select().from(users).where(eq(users.id, userId));
    if (!rows[0]) throw new AppError('session_expired');
    return rows[0];
  }

  private totp(email: string, secretBase32: string): OTPAuth.TOTP {
    return new OTPAuth.TOTP({
      issuer: 'ABOS',
      label: email,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    });
  }

  /** The time step a code belongs to, allowing one step of clock drift either way, or null. */
  private matchStep(email: string, secretBase32: string, code: string): number | null {
    const delta = this.totp(email, secretBase32).validate({ token: code, window: 1 });
    if (delta === null) return null;
    return Math.floor(Date.now() / 30_000) + delta;
  }

  private async checkTotp(tx: Tx, user: typeof users.$inferSelect, code: string): Promise<void> {
    if (!user.mfaSecretEnc) throw new AppError('mfa_not_enabled');
    const secret = decryptSecret(this.config.MFA_ENCRYPTION_KEY, user.mfaSecretEnc);
    const step = this.matchStep(user.email, secret, code);
    // A code is accepted once: a step at or before the last accepted one is a replay.
    if (step === null || (user.mfaLastStep !== null && step <= user.mfaLastStep))
      throw new AppError('mfa_invalid_code');
    await tx.update(users).set({ mfaLastStep: step }).where(eq(users.id, user.id));
  }

  private async useRecoveryCode(tx: Tx, userId: string, code: string): Promise<void> {
    const rows = await tx
      .update(mfaRecoveryCodes)
      .set({ usedAt: sql`now()` })
      .where(
        and(
          eq(mfaRecoveryCodes.userId, userId),
          eq(mfaRecoveryCodes.codeHash, hashToken(normalizeRecoveryCode(code))),
          isNull(mfaRecoveryCodes.usedAt),
        ),
      )
      .returning({ id: mfaRecoveryCodes.id });
    if (!rows[0]) throw new AppError('mfa_invalid_code');
    await appendAudit(tx, {
      tenantId: null,
      actorUserId: userId,
      action: 'auth.recovery_code_used',
      entityType: 'user',
      entityId: userId,
    });
  }
}
