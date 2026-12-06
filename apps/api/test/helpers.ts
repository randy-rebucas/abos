import { randomUUID } from 'node:crypto';
import { ModelGateway } from '@abos/ai-sdk';
import { type PaymentGateway, PayMongoGateway } from '@abos/payments';
import { createDatabase, type DatabaseHandle } from '@abos/database';
import { deriveToken, type TokenPurpose } from '@abos/security';
import { sql } from 'drizzle-orm';
import * as OTPAuth from 'otpauth';
import request from 'supertest';
import { createApp, type RunningApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

export const PASSWORD = 'correct horse battery staple';

export function testConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    REDIS_URL: process.env.TEST_REDIS_URL,
    RATE_LIMIT_MULTIPLIER: '1000',
    S3_BUCKET: 'abos-test',
    ...overrides,
  });
}

export interface Harness {
  running: RunningApp;
  owner: DatabaseHandle;
  http: () => ReturnType<typeof request>;
  close(): Promise<void>;
}

/** `aiGateway` replaces the providers from the environment (tests use a fake; none means not configured). */
export async function startHarness(
  overrides: Record<string, string> = {},
  opts: { aiGateway?: ModelGateway; payments?: PaymentGateway } = {},
): Promise<Harness> {
  const running = await createApp(testConfig(overrides), {
    logger: false,
    // Tests never reach a real provider, whatever keys the environment has.
    aiGateway: opts.aiGateway ?? new ModelGateway({}),
    // And never reach PayMongo: without a fake, every gateway call fails as unreachable.
    payments:
      opts.payments ??
      new PayMongoGateway('http://127.0.0.1:9', () => Promise.reject(new Error('no network in tests'))),
  });
  const owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
  return {
    running,
    owner,
    http: () => request(running.app.getHttpServer()),
    async close() {
      await running.close();
      await owner.close();
    },
  };
}

export const uniqueEmail = (label = 'user') => `${label}-${randomUUID().slice(0, 8)}@example.test`;
export const uniqueSlug = (label = 'shop') => `${label}-${randomUUID().slice(0, 8)}`;

/** The latest outbox event of a type whose payload has this email. */
export async function lastEvent(h: Harness, type: string, email: string): Promise<Record<string, string>> {
  const rows = await h.owner.db.execute<{ payload: Record<string, string> }>(
    sql`select payload from outbox_events where type = ${type} and payload->>'email' = ${email} order by id desc limit 1`,
  );
  if (!rows[0]) throw new Error(`No ${type} event for ${email}`);
  return rows[0].payload;
}

/** Rebuilds the emailed token the way the worker does. */
export function emailedToken(purpose: TokenPurpose, id: string): string {
  return deriveToken(process.env.TOKEN_SECRET!, purpose, id);
}

export interface SignedIn {
  email: string;
  userId: string;
  token: string;
  refreshToken: string;
  auth: { Authorization: string };
}

export async function signUp(h: Harness, label = 'user', verify = true): Promise<SignedIn> {
  const email = uniqueEmail(label);
  await h
    .http()
    .post('/api/v1/auth/register')
    .send({ email, password: PASSWORD, name: `Test ${label}` })
    .expect(202);
  if (verify) {
    const event = await lastEvent(h, 'user.registered', email);
    await h
      .http()
      .post('/api/v1/auth/verify-email')
      .send({ token: emailedToken('email_verification', event.tokenId!) })
      .expect(204);
  }
  return signIn(h, email);
}

export async function signIn(h: Harness, email: string): Promise<SignedIn> {
  const res = await h
    .http()
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD, tokenDelivery: 'body' })
    .expect(200);
  const me = await h
    .http()
    .get('/api/v1/auth/me')
    .set('Authorization', `Bearer ${res.body.accessToken}`)
    .expect(200);
  return {
    email,
    userId: me.body.user.id,
    token: res.body.accessToken,
    refreshToken: res.body.refreshToken,
    auth: { Authorization: `Bearer ${res.body.accessToken}` },
  };
}

export async function createTenant(h: Harness, user: SignedIn, name = 'Reef Corner'): Promise<string> {
  const res = await h
    .http()
    .post('/api/v1/tenants')
    .set(user.auth)
    .send({ name, slug: uniqueSlug() })
    .expect(201);
  return res.body.id;
}

export function asTenant(user: SignedIn, tenantId: string) {
  return { ...user.auth, 'X-Tenant-Id': tenantId };
}

/** Invites, accepts, and returns the new member signed in. */
export async function addMember(
  h: Harness,
  owner: SignedIn,
  tenantId: string,
  body: { roleIds?: string[]; allBranches?: boolean; branchIds?: string[] } = {},
): Promise<SignedIn & { membershipId: string }> {
  const member = await signUp(h, 'member');
  const inv = await h
    .http()
    .post('/api/v1/invitations')
    .set(asTenant(owner, tenantId))
    .send({ email: member.email, ...body })
    .expect(201);
  await h
    .http()
    .post('/api/v1/invitations/accept')
    .set(member.auth)
    .send({ token: emailedToken('invitation', inv.body.id) })
    .expect(200);
  const members = await h.http().get('/api/v1/members').set(asTenant(owner, tenantId)).expect(200);
  const m = members.body.items.find((x: { userId: string }) => x.userId === member.userId);
  return { ...member, membershipId: m.id };
}

export async function roleIdByKey(
  h: Harness,
  user: SignedIn,
  tenantId: string,
  key: string,
): Promise<string> {
  const res = await h.http().get('/api/v1/roles').set(asTenant(user, tenantId)).expect(200);
  return res.body.items.find((r: { key: string | null }) => r.key === key).id;
}

export function totpFor(secret: string, offsetSeconds = 0): string {
  const totp = new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
  return totp.generate({ timestamp: Date.now() + offsetSeconds * 1000 });
}

/** Moves a tenant to a plan, as the control plane would (through the owner role, for setup). */
export async function setPlan(h: Harness, tenantId: string, code: string, status = 'active'): Promise<void> {
  await h.owner.db.execute(sql`
    update tenant_subscriptions
    set plan_id = (select id from subscription_plans where code = ${code}), status = ${status},
        current_period_end = case when ${status} = 'active' then now() + interval '30 days' else current_period_end end
    where tenant_id = ${tenantId}`);
}

/**
 * A platform staff member signed in with two-step verification, as the control plane requires.
 * `mfa: false` returns them signed in with a password only.
 */
export async function platformStaff(
  h: Harness,
  role: 'platform_admin' | 'support' | 'billing' | 'knowledge',
  opts: { mfa?: boolean } = {},
): Promise<SignedIn> {
  const user = await signUp(h, role);
  await h.owner.db.execute(sql`insert into platform_staff (user_id, role) values (${user.userId}, ${role})`);
  if (opts.mfa === false) return user;
  const setup = await h.http().post('/api/v1/auth/mfa/setup').set(user.auth).expect(200);
  const secret: string = setup.body.secret;
  await h
    .http()
    .post('/api/v1/auth/mfa/enable')
    .set(user.auth)
    .send({ code: totpFor(secret) })
    .expect(200);
  const login = await h
    .http()
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: PASSWORD, tokenDelivery: 'body' })
    .expect(200);
  const verified = await h
    .http()
    .post('/api/v1/auth/mfa/verify')
    .send({ mfaToken: login.body.mfaToken, code: totpFor(secret, 30), tokenDelivery: 'body' })
    .expect(200);
  return {
    ...user,
    token: verified.body.accessToken,
    refreshToken: verified.body.refreshToken,
    auth: { Authorization: `Bearer ${verified.body.accessToken}` },
  };
}
