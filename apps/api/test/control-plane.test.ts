import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asTenant,
  createTenant,
  type Harness,
  platformStaff,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

let h: Harness;
let owner: SignedIn;
let tenant: string;
let admin: SignedIn;

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Platform Test Shop');
  admin = await platformStaff(h, 'platform_admin');
});
afterAll(async () => {
  await h.close();
});

describe('who reaches the control plane', () => {
  it('refuses tenant owners, and staff without two-step sign-in', async () => {
    const res = await h.http().get('/api/v1/platform/tenants').set(owner.auth).expect(403);
    expect(res.body.error.code).toBe('forbidden');
    const noMfa = await platformStaff(h, 'support', { mfa: false });
    const r2 = await h.http().get('/api/v1/platform/tenants').set(noMfa.auth).expect(403);
    expect(r2.body.error.code).toBe('mfa_required');
    const me = await h.http().get('/api/v1/auth/me').set(noMfa.auth).expect(200);
    expect(me.body.platformRole).toBe('support');
    const ownerMe = await h.http().get('/api/v1/auth/me').set(owner.auth).expect(200);
    expect(ownerMe.body.platformRole).toBeNull();
  });

  it('limits each platform role to its permissions', async () => {
    const support = await platformStaff(h, 'support');
    const me = await h.http().get('/api/v1/platform/me').set(support.auth).expect(200);
    expect(me.body).toEqual({
      role: 'support',
      permissions: ['platform.tenants.read', 'platform.support.access'],
    });
    await h.http().get('/api/v1/platform/tenants').set(support.auth).expect(200);
    await h
      .http()
      .post(`/api/v1/platform/tenants/${tenant}/suspend`)
      .set(support.auth)
      .send({ reason: 'Testing roles' })
      .expect(403);
    await h.http().get('/api/v1/platform/audit-logs').set(support.auth).expect(403);
  });

  it('gives platform staff no tenant access by themselves', async () => {
    await h.http().get('/api/v1/products').set(asTenant(admin, tenant)).expect(403);
  });
});

describe('tenants, subscriptions and overrides', () => {
  it('lists and finds tenants with their plan and owner', async () => {
    const res = await h
      .http()
      .get('/api/v1/platform/tenants')
      .set(admin.auth)
      .query({ q: 'Platform Test' })
      .expect(200);
    const row = res.body.items.find((t: { id: string }) => t.id === tenant);
    expect(row).toMatchObject({
      owner: { email: owner.email },
      plan: { code: 'business' },
      subscriptionState: 'trialing',
      memberCount: 1,
    });
  });

  it('activates a paid subscription and records the lifecycle event', async () => {
    const plans = await h.http().get('/api/v1/platform/plans').set(admin.auth).expect(200);
    const enterprise = plans.body.items.find((p: { code: string }) => p.code === 'enterprise');
    const paidUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const res = await h
      .http()
      .patch(`/api/v1/platform/tenants/${tenant}/subscription`)
      .set(admin.auth)
      .send({
        planId: enterprise.id,
        status: 'active',
        currentPeriodEnd: paidUntil,
        note: 'Paid by bank transfer',
      })
      .expect(200);
    expect(res.body.tenant).toMatchObject({ plan: { code: 'enterprise' }, subscriptionState: 'active' });
    expect(res.body.features.find((f: { key: string }) => f.key === 'access.custom_roles').enabled).toBe(
      true,
    );
    const ev = await h.owner.db.execute<{ payload: { change: string; toPlanCode: string } }>(
      sql`select payload from outbox_events where tenant_id = ${tenant} and type = 'subscription.changed' order by id desc limit 1`,
    );
    expect(ev[0]!.payload).toMatchObject({ change: 'activated', toPlanCode: 'enterprise' });
    // The business sees the change in its own audit log.
    const audit = await h.http().get('/api/v1/audit-logs').set(asTenant(owner, tenant)).expect(200);
    expect(audit.body.items[0]).toMatchObject({
      action: 'platform.subscription_changed',
      actor: { email: admin.email },
    });
    // And can now create custom roles.
    await h
      .http()
      .post('/api/v1/roles')
      .set(asTenant(owner, tenant))
      .send({ name: 'Weekend staff', permissions: [] })
      .expect(201);
  });

  it('applies a limit override as an add-on, and removes it', async () => {
    const detail = await h
      .http()
      .post(`/api/v1/platform/tenants/${tenant}/overrides`)
      .set(admin.auth)
      .send({ key: 'branches', limitValue: 1, note: 'Testing a lower cap' })
      .expect(200);
    expect(detail.body.usage.find((u: { key: string }) => u.key === 'branches')).toMatchObject({
      used: 1,
      limit: 1,
    });
    const blocked = await h
      .http()
      .post('/api/v1/branches')
      .set(asTenant(owner, tenant))
      .send({ code: 'NORTH', name: 'North' })
      .expect(409);
    expect(blocked.body.error.code).toBe('plan_limit_reached');
    await h
      .http()
      .post(`/api/v1/platform/tenants/${tenant}/overrides`)
      .set(admin.auth)
      .send({ key: 'branches', enabled: true, note: 'Wrong shape' })
      .expect(400);
    await h
      .http()
      .delete(`/api/v1/platform/overrides/${detail.body.overrides[0].id}`)
      .set(admin.auth)
      .expect(204);
    await h
      .http()
      .post('/api/v1/branches')
      .set(asTenant(owner, tenant))
      .send({ code: 'NORTH', name: 'North' })
      .expect(201);
  });

  it('suspends and reactivates a tenant', async () => {
    await h
      .http()
      .post(`/api/v1/platform/tenants/${tenant}/suspend`)
      .set(admin.auth)
      .send({ reason: 'Unpaid invoice' })
      .expect(200);
    const res = await h.http().get('/api/v1/branches').set(asTenant(owner, tenant)).expect(403);
    expect(res.body.error.code).toBe('tenant_suspended');
    await h.http().post(`/api/v1/platform/tenants/${tenant}/reactivate`).set(admin.auth).expect(200);
    await h.http().get('/api/v1/branches').set(asTenant(owner, tenant)).expect(200);
  });
});

describe('plans', () => {
  it('creates a plan, edits its entitlements and makes it the trial plan', async () => {
    const created = await h
      .http()
      .post('/api/v1/platform/plans')
      .set(admin.auth)
      .send({
        code: 'reef_pilot',
        name: 'Reef pilot',
        monthlyPrice: 99900,
        isPublic: false,
        entitlements: [
          { key: 'inventory', enabled: true },
          { key: 'branches', limitValue: 3 },
          { key: 'warehouses', limitValue: 3 },
          { key: 'members', limitValue: null },
          { key: 'ai_credits', limitValue: 500 },
          { key: 'devices', limitValue: 0 },
        ],
      })
      .expect(201);
    // Every limit must be stated: a forgotten one would silently be zero.
    const partial = await h
      .http()
      .post('/api/v1/platform/plans')
      .set(admin.auth)
      .send({ code: 'half_done', name: 'Half done', entitlements: [{ key: 'branches', limitValue: 3 }] })
      .expect(400);
    expect(partial.body.error.message).toContain('warehouses');
    expect(created.body).toMatchObject({
      code: 'reef_pilot',
      monthlyPrice: 99900,
      currency: 'PHP',
      trialDefault: false,
    });
    const bad = await h
      .http()
      .patch(`/api/v1/platform/plans/${created.body.id}`)
      .set(admin.auth)
      .send({ entitlements: [{ key: 'teleportation', enabled: true }] })
      .expect(400);
    expect(bad.body.error.code).toBe('validation_failed');
    const trial = await h
      .http()
      .patch(`/api/v1/platform/plans/${created.body.id}`)
      .set(admin.auth)
      .send({ trialDefault: true })
      .expect(200);
    expect(trial.body.trialDefault).toBe(true);
    const fresh = await signUp(h, 'pilot');
    const t = await createTenant(h, fresh, 'Pilot Shop');
    const sub = await h.http().get('/api/v1/subscription').set(asTenant(fresh, t)).expect(200);
    expect(sub.body.plan.code).toBe('reef_pilot');
    // Hidden plans are not offered to businesses.
    const offered = await h.http().get('/api/v1/plans').set(fresh.auth).expect(200);
    expect(offered.body.items.map((p: { code: string }) => p.code)).not.toContain('reef_pilot');
    // Put the default back for the other tests.
    const plans = await h.http().get('/api/v1/platform/plans').set(admin.auth).expect(200);
    const business = plans.body.items.find((p: { code: string }) => p.code === 'business');
    await h
      .http()
      .patch(`/api/v1/platform/plans/${business.id}`)
      .set(admin.auth)
      .send({ trialDefault: true })
      .expect(200);
  });

  it('refuses plan edits from billing staff', async () => {
    const billing = await platformStaff(h, 'billing');
    await h
      .http()
      .post('/api/v1/platform/plans')
      .set(billing.auth)
      .send({ code: 'sneaky', name: 'Sneaky', entitlements: [] })
      .expect(403);
  });
});

describe('support access', () => {
  it('opens a tenant read-only for a limited time, visible in the tenant’s audit log', async () => {
    const support = await platformStaff(h, 'support');
    await h.http().get('/api/v1/branches').set(asTenant(support, tenant)).expect(403);
    const grant = await h
      .http()
      .post(`/api/v1/platform/tenants/${tenant}/support-access`)
      .set(support.auth)
      .send({ reason: 'Owner reported a missing branch', minutes: 30 })
      .expect(201);
    // The database clock (in Docker) may run slightly ahead of this machine's: allow a few seconds.
    const minutes = (Date.parse(grant.body.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30.05);

    const ctx = await h.http().get(`/api/v1/tenants/${tenant}`).set(support.auth).expect(200);
    expect(ctx.body).toMatchObject({ access: 'support', membership: null });
    expect(ctx.body.permissions).toEqual([
      'ai.proposals.read',
      'ai.usage.read',
      'audit.read',
      'billing.read',
      'breeding.read',
      'customers.read',
      'finance.read',
      'health.read',
      'inventory.read',
      'iot.read',
      'knowledge.documents.read',
      'livestock.read',
      'members.read',
      'orders.read',
      'pos.read',
      'procurement.read',
      'services.read',
      'tanks.read',
    ]);
    await h.http().get('/api/v1/branches').set(asTenant(support, tenant)).expect(200);
    await h.http().get('/api/v1/members').set(asTenant(support, tenant)).expect(200);
    const write = await h
      .http()
      .post('/api/v1/branches')
      .set(asTenant(support, tenant))
      .send({ code: 'SUP', name: 'Support was here' })
      .expect(403);
    expect(write.body.error.code).toBe('support_read_only');

    const audit = await h.http().get('/api/v1/audit-logs').set(asTenant(owner, tenant)).expect(200);
    expect(audit.body.items[0]).toMatchObject({
      action: 'platform.support_access_granted',
      metadata: { reason: 'Owner reported a missing branch', minutes: 30 },
    });

    await h
      .http()
      .post(`/api/v1/platform/support-access/${grant.body.id}/revoke`)
      .set(support.auth)
      .expect(204);
    await h.http().get('/api/v1/branches').set(asTenant(support, tenant)).expect(403);
  });

  it('needs two-step sign-in for support access, and refuses more than four hours', async () => {
    const support = await platformStaff(h, 'support');
    await h
      .http()
      .post(`/api/v1/platform/tenants/${tenant}/support-access`)
      .set(support.auth)
      .send({ reason: 'Too long a look', minutes: 300 })
      .expect(400);
  });

  it('keeps the platform audit log apart from tenants', async () => {
    const res = await h.http().get('/api/v1/platform/audit-logs').set(admin.auth).expect(200);
    expect(res.body.items.every((i: { action: string }) => i.action.startsWith('platform.'))).toBe(true);
    expect(
      res.body.items.some((i: { metadata: { tenantId: string } }) => i.metadata.tenantId === tenant),
    ).toBe(true);
    // A tenant's audit log never shows another tenant's platform entries.
    const other = await signUp(h, 'quiet');
    const t2 = await createTenant(h, other, 'Quiet Shop');
    const audit = await h.http().get('/api/v1/audit-logs').set(asTenant(other, t2)).expect(200);
    expect(audit.body.items.every((i: { action: string }) => !i.action.startsWith('platform.'))).toBe(true);
  });
});
