import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asTenant,
  createTenant,
  type Harness,
  type SignedIn,
  signUp,
  startHarness,
  uniqueSlug,
} from './helpers.js';

let h: Harness;
let alice: SignedIn;
let bob: SignedIn;
let tenantA: string;
let tenantB: string;

beforeAll(async () => {
  h = await startHarness();
  alice = await signUp(h, 'alice');
  bob = await signUp(h, 'bob');
  tenantA = await createTenant(h, alice, 'Alice Aquatics');
  tenantB = await createTenant(h, bob, 'Bob Breeders');
});
afterAll(async () => {
  await h.close();
});

describe('creating a business', () => {
  it('needs a verified email', async () => {
    const unverified = await signUp(h, 'unverified', false);
    const res = await h
      .http()
      .post('/api/v1/tenants')
      .set(unverified.auth)
      .send({ name: 'X', slug: uniqueSlug() })
      .expect(403);
    expect(res.body.error.code).toBe('email_not_verified');
  });

  it('applies Philippine defaults and refuses a taken slug', async () => {
    const slug = uniqueSlug();
    const res = await h
      .http()
      .post('/api/v1/tenants')
      .set(alice.auth)
      .send({ name: 'Second shop', slug })
      .expect(201);
    expect(res.body).toMatchObject({
      country: 'PH',
      baseCurrency: 'PHP',
      timezone: 'Asia/Manila',
      status: 'active',
    });
    const dup = await h.http().post('/api/v1/tenants').set(bob.auth).send({ name: 'Copy', slug }).expect(409);
    expect(dup.body.error.code).toBe('slug_taken');
  });

  it('gives the owner every permission and the first branch', async () => {
    const ctx = await h.http().get(`/api/v1/tenants/${tenantA}`).set(alice.auth).expect(200);
    expect(ctx.body.membership.isOwner).toBe(true);
    expect(ctx.body.permissions).toEqual(
      expect.arrayContaining(['members.manage', 'roles.manage', 'audit.read']),
    );
    expect(ctx.body.branches).toEqual([expect.objectContaining({ code: 'MAIN' })]);
    const wh = await h.http().get('/api/v1/warehouses').set(asTenant(alice, tenantA)).expect(200);
    expect(wh.body.items).toHaveLength(1);
  });

  it('lists only the businesses the user belongs to', async () => {
    const res = await h.http().get('/api/v1/tenants').set(bob.auth).expect(200);
    expect(res.body.items.map((t: { id: string }) => t.id)).toEqual([tenantB]);
  });

  it('updates settings and records it in the audit log', async () => {
    await h
      .http()
      .patch(`/api/v1/tenants/${tenantA}/settings`)
      .set(alice.auth)
      .send({ name: 'Alice Aquatics Inc.' })
      .expect(200);
    const audit = await h.http().get('/api/v1/audit-logs').set(asTenant(alice, tenantA)).expect(200);
    const actions = audit.body.items.map((a: { action: string }) => a.action);
    expect(actions).toContain('tenant.settings_updated');
    expect(actions).toContain('tenant.created');
    expect(audit.body.items[0].actor.email).toBe(alice.email);
  });
});

describe('tenant isolation through the API', () => {
  it("refuses another business's context, data and settings", async () => {
    for (const path of [
      '/api/v1/branches',
      '/api/v1/warehouses',
      '/api/v1/roles',
      '/api/v1/members',
      '/api/v1/audit-logs',
    ]) {
      const res = await h.http().get(path).set(asTenant(alice, tenantB)).expect(403);
      expect(res.body.error.code).toBe('tenant_not_member');
    }
    await h.http().get(`/api/v1/tenants/${tenantB}`).set(alice.auth).expect(403);
    await h
      .http()
      .patch(`/api/v1/tenants/${tenantB}/settings`)
      .set(alice.auth)
      .send({ name: 'Mine now' })
      .expect(403);
  });

  it("cannot reach another business's records by id from its own context", async () => {
    const bBranches = await h.http().get('/api/v1/branches').set(asTenant(bob, tenantB)).expect(200);
    const bBranch = bBranches.body.items[0].id;
    const res = await h
      .http()
      .patch(`/api/v1/branches/${bBranch}`)
      .set(asTenant(alice, tenantA))
      .send({ name: 'Hijacked' })
      .expect(404);
    expect(res.body.error.code).toBe('not_found');
    // A warehouse in A cannot point at B's branch.
    await h
      .http()
      .post('/api/v1/warehouses')
      .set(asTenant(alice, tenantA))
      .send({ code: 'X1', name: 'X', branchId: bBranch })
      .expect(400);
  });

  it('requires the tenant header on tenant routes', async () => {
    const res = await h.http().get('/api/v1/branches').set(alice.auth).expect(400);
    expect(res.body.error.code).toBe('tenant_required');
  });
});

describe('branches and warehouses', () => {
  it('creates, edits and archives a branch with a unique code', async () => {
    const created = await h
      .http()
      .post('/api/v1/branches')
      .set(asTenant(alice, tenantA))
      .send({ code: 'qc-01', name: 'Quezon City', tinBranchCode: '00001' })
      .expect(201);
    expect(created.body).toMatchObject({ code: 'QC-01', timezone: 'Asia/Manila', status: 'active' });
    const dup = await h
      .http()
      .post('/api/v1/branches')
      .set(asTenant(alice, tenantA))
      .send({ code: 'QC-01', name: 'Again' })
      .expect(409);
    expect(dup.body.error.code).toBe('code_taken');
    const archived = await h
      .http()
      .patch(`/api/v1/branches/${created.body.id}`)
      .set(asTenant(alice, tenantA))
      .send({ status: 'archived' })
      .expect(200);
    expect(archived.body.status).toBe('archived');
  });

  it('creates a van stock location without a branch', async () => {
    const res = await h
      .http()
      .post('/api/v1/warehouses')
      .set(asTenant(alice, tenantA))
      .send({ code: 'VAN-1', name: 'Service van', kind: 'van' })
      .expect(201);
    expect(res.body).toMatchObject({ branchId: null, kind: 'van' });
  });

  it('rejects a working branch the caller cannot see', async () => {
    const bBranches = await h.http().get('/api/v1/branches').set(asTenant(bob, tenantB)).expect(200);
    const res = await h
      .http()
      .get('/api/v1/branches')
      .set({ ...asTenant(alice, tenantA), 'X-Branch-Id': bBranches.body.items[0].id })
      .expect(403);
    expect(res.body.error.code).toBe('branch_not_visible');
  });
});
