import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  emailedToken,
  type Harness,
  lastEvent,
  PASSWORD,
  signIn,
  signUp,
  startHarness,
  totpFor,
  uniqueEmail,
} from './helpers.js';

/** First-run setup of the first super admin (platform_admin), with a confirmed email. */
const CODE = 'test-setup-code-1234';
let h: Harness;
const api = (p: string) => `/api/v1${p}`;

beforeAll(async () => {
  h = await startHarness({ SETUP_TOKEN: CODE });
  // Other suites add platform staff to the shared test database; start from a fresh installation.
  await h.owner.db.execute(sql`delete from platform_staff`);
});
afterAll(async () => {
  await h.close();
});

const setup = (body: Record<string, unknown>, status: number) =>
  h
    .http()
    .post(api('/setup'))
    .send({ name: 'Super Admin', password: PASSWORD, ...body })
    .expect(status);

async function withMfa(email: string) {
  const user = await signIn(h, email);
  const s = await h.http().post(api('/auth/mfa/setup')).set(user.auth).expect(200);
  await h
    .http()
    .post(api('/auth/mfa/enable'))
    .set(user.auth)
    .send({ code: totpFor(s.body.secret) })
    .expect(200);
  const login = await h
    .http()
    .post(api('/auth/login'))
    .send({ email, password: PASSWORD, tokenDelivery: 'body' })
    .expect(200);
  const verified = await h
    .http()
    .post(api('/auth/mfa/verify'))
    .send({ mfaToken: login.body.mfaToken, code: totpFor(s.body.secret, 30), tokenDelivery: 'body' })
    .expect(200);
  return { Authorization: `Bearer ${verified.body.accessToken}` };
}

describe('first-run setup', () => {
  const first = uniqueEmail('admin-a');
  const second = uniqueEmail('admin-b');

  it('is open on a new installation and needs the setup code', async () => {
    expect((await h.http().get(api('/setup')).expect(200)).body).toEqual({ needed: true });
    expect((await setup({ code: 'wrong-code-0000', email: first }, 403)).body.error.code).toBe(
      'setup_code_invalid',
    );
    const taken = await signUp(h, 'taken');
    expect((await setup({ code: CODE, email: taken.email }, 409)).body.error.code).toBe('email_taken');
  });

  it('creates the super admin unverified; the control plane waits for the confirmed email', async () => {
    await setup({ code: CODE, email: first }, 202);
    const staff = await h.owner.db.execute<{ role: string; verified: boolean }>(sql`
      select s.role, u.email_verified_at is not null as verified
      from platform_staff s join users u on u.id = s.user_id where u.email = ${first}`);
    expect(staff[0]).toEqual({ role: 'platform_admin', verified: false });
    // Still needed: nobody has confirmed an email yet.
    expect((await h.http().get(api('/setup')).expect(200)).body).toEqual({ needed: true });

    const auth = await withMfa(first);
    const blocked = await h.http().get(api('/platform/tenants')).set(auth).expect(403);
    expect(blocked.body.error.code).toBe('email_not_verified');
  });

  it('replaces an attempt whose email was never confirmed, then closes once confirmed', async () => {
    await setup({ code: CODE, email: second }, 202);
    const roles = await h.owner.db.execute<{ email: string }>(sql`
      select u.email from platform_staff s join users u on u.id = s.user_id`);
    expect(roles.map((r) => r.email)).toEqual([second]);

    const event = await lastEvent(h, 'user.registered', second);
    await h
      .http()
      .post(api('/auth/verify-email'))
      .send({ token: emailedToken('email_verification', event.tokenId!) })
      .expect(204);
    expect((await h.http().get(api('/setup')).expect(200)).body).toEqual({ needed: false });
    expect((await setup({ code: CODE, email: uniqueEmail('late') }, 409)).body.error.code).toBe(
      'setup_complete',
    );

    const auth = await withMfa(second);
    await h.http().get(api('/platform/tenants')).set(auth).expect(200);
    const audit = await h.owner.db.execute<{ action: string }>(sql`
      select action from audit_logs where action in ('platform.setup_completed', 'platform.staff_revoked')
      order by created_at`);
    expect(audit.map((a) => a.action)).toEqual([
      'platform.setup_completed',
      'platform.staff_revoked',
      'platform.setup_completed',
    ]);
  });
});
