import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  roleIdByKey,
  setPlan,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

let h: Harness;
let owner: SignedIn;
let tenant: string;

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Aqua Trial');
});
afterAll(async () => {
  await h.close();
});

describe('subscription and entitlements', () => {
  it('starts a new business on a 14-day trial of the Business plan and says so', async () => {
    const res = await h.http().get('/api/v1/subscription').set(asTenant(owner, tenant)).expect(200);
    expect(res.body).toMatchObject({ plan: { code: 'business' }, status: 'trialing', state: 'trialing' });
    const days = (Date.parse(res.body.trialEndsAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThanOrEqual(14.001); // the database clock may run slightly ahead
    const features = Object.fromEntries(
      res.body.features.map((f: { key: string; enabled: boolean }) => [f.key, f.enabled]),
    );
    expect(features).toMatchObject({ inventory: true, breeding: true, 'access.custom_roles': false });
    expect(res.body.usage).toEqual(
      expect.arrayContaining([
        { key: 'branches', name: 'Branches', used: 1, limit: 10 },
        { key: 'members', name: 'Users', used: 1, limit: 50 },
      ]),
    );
    const ctx = await h.http().get(`/api/v1/tenants/${tenant}`).set(owner.auth).expect(200);
    expect(ctx.body.access).toBe('member');
    expect(ctx.body.features).toContain('inventory');
    expect(ctx.body.features).not.toContain('access.custom_roles');
  });

  it('records the trial start as an event', async () => {
    const rows = await h.owner.db.execute<{ payload: { planCode: string } }>(
      sql`select payload from outbox_events where tenant_id = ${tenant} and type = 'subscription.trial_started'`,
    );
    expect(rows[0]?.payload.planCode).toBe('business');
  });

  it('lists public plans for comparison', async () => {
    const res = await h.http().get('/api/v1/plans').set(owner.auth).expect(200);
    expect(res.body.items.map((p: { code: string }) => p.code)).toEqual([
      'starter',
      'professional',
      'business',
      'enterprise',
    ]);
    const starter = res.body.items[0];
    expect(starter.monthlyPrice).toBeNull(); // prices wait for the owner (D-10)
    expect(starter.entitlements).toEqual(
      expect.arrayContaining([{ key: 'branches', enabled: true, limitValue: 1 }]),
    );
  });

  it('refuses a feature the plan lacks with feature_not_in_plan', async () => {
    const res = await h
      .http()
      .post('/api/v1/roles')
      .set(asTenant(owner, tenant))
      .send({ name: 'Weekend staff', permissions: [] })
      .expect(403);
    expect(res.body.error.code).toBe('feature_not_in_plan');
    expect(res.body.error.details).toEqual({ feature: 'access.custom_roles' });
  });

  it('keeps billing details to people with billing.read', async () => {
    const cashier = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    });
    await h.http().get('/api/v1/subscription').set(asTenant(cashier, tenant)).expect(403);
    const accountant = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'accountant')],
    });
    await h.http().get('/api/v1/subscription').set(asTenant(accountant, tenant)).expect(200);
  });
});

describe('limits through the API', () => {
  it('stops a Starter business at one branch, with the limit named', async () => {
    const o = await signUp(h, 'starter');
    const t = await createTenant(h, o, 'Small Shop');
    await setPlan(h, t, 'starter');
    const res = await h
      .http()
      .post('/api/v1/branches')
      .set(asTenant(o, t))
      .send({ code: 'SECOND', name: 'Second branch' })
      .expect(409);
    expect(res.body.error).toMatchObject({ code: 'plan_limit_reached', details: { subject: 'branches' } });
    // Starter allows 3 users: the owner and two invitations, then no more.
    await h
      .http()
      .post('/api/v1/invitations')
      .set(asTenant(o, t))
      .send({ email: 'a@example.test' })
      .expect(201);
    await h
      .http()
      .post('/api/v1/invitations')
      .set(asTenant(o, t))
      .send({ email: 'b@example.test' })
      .expect(201);
    const third = await h
      .http()
      .post('/api/v1/invitations')
      .set(asTenant(o, t))
      .send({ email: 'c@example.test' })
      .expect(409);
    expect(third.body.error.code).toBe('plan_limit_reached');
  });

  it('lets parallel branch requests take only the places that are left', async () => {
    const o = await signUp(h, 'parallel');
    const t = await createTenant(h, o, 'Busy Shop');
    await setPlan(h, t, 'professional'); // 2 branches: MAIN plus one
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        h
          .http()
          .post('/api/v1/branches')
          .set(asTenant(o, t))
          .send({ code: `P${i}`, name: `Branch ${i}` }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(
      results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'plan_limit_reached'),
    ).toBe(true);
  });
});

describe('subscription state', () => {
  it('answers subscription_inactive after the trial, but keeps settings and billing reachable', async () => {
    const o = await signUp(h, 'expired');
    const t = await createTenant(h, o, 'Lapsed Shop');
    await h.owner.db.execute(
      sql`update tenant_subscriptions set trial_ends_at = now() - interval '1 hour' where tenant_id = ${t}`,
    );
    const res = await h.http().get('/api/v1/products').set(asTenant(o, t)).expect(402);
    expect(res.body.error.code).toBe('subscription_inactive');
    const sub = await h.http().get('/api/v1/subscription').set(asTenant(o, t)).expect(200);
    expect(sub.body.state).toBe('expired');
    expect(sub.body.features.every((f: { enabled: boolean }) => !f.enabled)).toBe(true);
    await h.http().get('/api/v1/members').set(asTenant(o, t)).expect(200);
    const ctx = await h.http().get(`/api/v1/tenants/${t}`).set(o.auth).expect(200);
    expect(ctx.body.features).toEqual([]);
  });
});
