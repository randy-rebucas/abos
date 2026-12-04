import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asTenant,
  createTenant,
  emailedToken,
  type Harness,
  lastEvent,
  roleIdByKey,
  setPlan,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

let h: Harness;
let owner: SignedIn;
let tenant: string;
let mainBranch: string;

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Coral Bay');
  // Custom roles are an Enterprise feature (spec §14).
  await setPlan(h, tenant, 'enterprise');
  const b = await h.http().get('/api/v1/branches').set(asTenant(owner, tenant)).expect(200);
  mainBranch = b.body.items[0].id;
});
afterAll(async () => {
  await h.close();
});

describe('invitations', () => {
  it('emails an invitation, previews it, and lets only the invited address accept', async () => {
    const invitee = await signUp(h, 'invitee');
    const stranger = await signUp(h, 'stranger');
    const cashier = await roleIdByKey(h, owner, tenant, 'cashier');
    const inv = await h
      .http()
      .post('/api/v1/invitations')
      .set(asTenant(owner, tenant))
      .send({ email: invitee.email, roleIds: [cashier], branchIds: [mainBranch] })
      .expect(201);
    const event = await lastEvent(h, 'invitation.created', invitee.email);
    expect(event).toMatchObject({ invitationId: inv.body.id, tenantName: 'Coral Bay' });

    const token = emailedToken('invitation', inv.body.id);
    const preview = await h.http().get('/api/v1/invitations/preview').query({ token }).expect(200);
    expect(preview.body).toMatchObject({ tenantName: 'Coral Bay', email: invitee.email });

    const wrong = await h
      .http()
      .post('/api/v1/invitations/accept')
      .set(stranger.auth)
      .send({ token })
      .expect(403);
    expect(wrong.body.error.code).toBe('invitation_email_mismatch');
    const accepted = await h
      .http()
      .post('/api/v1/invitations/accept')
      .set(invitee.auth)
      .send({ token })
      .expect(200);
    expect(accepted.body.tenantId).toBe(tenant);
    await h.http().post('/api/v1/invitations/accept').set(invitee.auth).send({ token }).expect(400);

    const ctx = await h.http().get(`/api/v1/tenants/${tenant}`).set(invitee.auth).expect(200);
    expect(ctx.body.membership.isOwner).toBe(false);
    expect(ctx.body.branches.map((b: { id: string }) => b.id)).toEqual([mainBranch]);
  });

  it('refuses a second pending invitation and an existing member', async () => {
    const person = await signUp(h, 'twice');
    await h
      .http()
      .post('/api/v1/invitations')
      .set(asTenant(owner, tenant))
      .send({ email: person.email })
      .expect(201);
    const again = await h
      .http()
      .post('/api/v1/invitations')
      .set(asTenant(owner, tenant))
      .send({ email: person.email })
      .expect(409);
    expect(again.body.error.code).toBe('invitation_pending');
    const self = await h
      .http()
      .post('/api/v1/invitations')
      .set(asTenant(owner, tenant))
      .send({ email: owner.email })
      .expect(409);
    expect(self.body.error.code).toBe('already_member');
  });

  it('revokes an invitation so its link stops working', async () => {
    const person = await signUp(h, 'revoked');
    const inv = await h
      .http()
      .post('/api/v1/invitations')
      .set(asTenant(owner, tenant))
      .send({ email: person.email })
      .expect(201);
    await h.http().post(`/api/v1/invitations/${inv.body.id}/revoke`).set(asTenant(owner, tenant)).expect(204);
    const token = emailedToken('invitation', inv.body.id);
    await h.http().get('/api/v1/invitations/preview').query({ token }).expect(400);
    await h.http().post('/api/v1/invitations/accept').set(person.auth).send({ token }).expect(400);
  });
});

describe('permissions', () => {
  it('limits a cashier to what the role allows', async () => {
    const cashierRole = await roleIdByKey(h, owner, tenant, 'cashier');
    const cashier = await addMember(h, owner, tenant, { roleIds: [cashierRole], branchIds: [mainBranch] });
    const headers = asTenant(cashier, tenant);
    expect(
      (await h.http().post('/api/v1/branches').set(headers).send({ code: 'NOPE', name: 'Nope' }).expect(403))
        .body.error.code,
    ).toBe('forbidden');
    await h.http().get('/api/v1/members').set(headers).expect(403);
    await h.http().get('/api/v1/audit-logs').set(headers).expect(403);
    await h.http().post('/api/v1/invitations').set(headers).send({ email: 'x@example.test' }).expect(403);
    // Reading what they are allowed to see still works.
    const branches = await h.http().get('/api/v1/branches').set(headers).expect(200);
    expect(branches.body.items.map((b: { id: string }) => b.id)).toEqual([mainBranch]);
  });

  it('shows a member only their branches', async () => {
    const second = await h
      .http()
      .post('/api/v1/branches')
      .set(asTenant(owner, tenant))
      .send({ code: 'CEBU', name: 'Cebu' })
      .expect(201);
    const member = await addMember(h, owner, tenant, { branchIds: [second.body.id] });
    const res = await h.http().get('/api/v1/branches').set(asTenant(member, tenant)).expect(200);
    expect(res.body.items.map((b: { id: string }) => b.id)).toEqual([second.body.id]);
    const wh = await h.http().get('/api/v1/warehouses').set(asTenant(member, tenant)).expect(200);
    expect(
      wh.body.items.every(
        (w: { branchId: string | null }) => w.branchId === second.body.id || w.branchId === null,
      ),
    ).toBe(true);
  });

  it('stops a people manager from granting roles above their own', async () => {
    const peopleRole = await h
      .http()
      .post('/api/v1/roles')
      .set(asTenant(owner, tenant))
      .send({ name: 'People manager', permissions: ['members.read', 'members.manage'] })
      .expect(201);
    const manager = await addMember(h, owner, tenant, { roleIds: [peopleRole.body.id] });
    const target = await addMember(h, owner, tenant);
    const admin = await roleIdByKey(h, owner, tenant, 'admin');

    // Cannot hand out admin, to someone else or to themselves.
    for (const id of [target.membershipId, manager.membershipId]) {
      const res = await h
        .http()
        .patch(`/api/v1/members/${id}`)
        .set(asTenant(manager, tenant))
        .send({ roleIds: [admin] })
        .expect(403);
      expect(res.body.error.code).toBe('role_escalation');
    }
    const inv = await h
      .http()
      .post('/api/v1/invitations')
      .set(asTenant(manager, tenant))
      .send({ email: 'new-admin@example.test', roleIds: [admin] })
      .expect(403);
    expect(inv.body.error.code).toBe('role_escalation');
    // Cannot create a role with more power either (no roles.manage at all).
    await h
      .http()
      .post('/api/v1/roles')
      .set(asTenant(manager, tenant))
      .send({ name: 'Sneaky', permissions: ['audit.read'] })
      .expect(403);
    // Can grant within their own permissions.
    await h
      .http()
      .patch(`/api/v1/members/${target.membershipId}`)
      .set(asTenant(manager, tenant))
      .send({ roleIds: [peopleRole.body.id] })
      .expect(200);
  });

  it('protects the owner from being changed or removed', async () => {
    const admin = await roleIdByKey(h, owner, tenant, 'admin');
    const adminUser = await addMember(h, owner, tenant, { roleIds: [admin], allBranches: true });
    const members = await h.http().get('/api/v1/members').set(asTenant(adminUser, tenant)).expect(200);
    const ownerMembership = members.body.items.find((m: { isOwner: boolean }) => m.isOwner).id;
    const res = await h
      .http()
      .patch(`/api/v1/members/${ownerMembership}`)
      .set(asTenant(adminUser, tenant))
      .send({ status: 'suspended' })
      .expect(409);
    expect(res.body.error.code).toBe('cannot_change_owner');
    await h.http().delete(`/api/v1/members/${ownerMembership}`).set(asTenant(adminUser, tenant)).expect(409);
  });

  it('suspends and removes members, which ends their access', async () => {
    const member = await addMember(h, owner, tenant);
    await h
      .http()
      .patch(`/api/v1/members/${member.membershipId}`)
      .set(asTenant(owner, tenant))
      .send({ status: 'suspended' })
      .expect(200);
    expect(
      (await h.http().get('/api/v1/branches').set(asTenant(member, tenant)).expect(403)).body.error.code,
    ).toBe('tenant_not_member');
    await h.http().delete(`/api/v1/members/${member.membershipId}`).set(asTenant(owner, tenant)).expect(204);
    const me = await h.http().get('/api/v1/auth/me').set(member.auth).expect(200);
    expect(me.body.memberships).toEqual([]);
  });
});

describe('roles', () => {
  it('keeps built-in roles read-only', async () => {
    const admin = await roleIdByKey(h, owner, tenant, 'admin');
    expect(
      (
        await h
          .http()
          .patch(`/api/v1/roles/${admin}`)
          .set(asTenant(owner, tenant))
          .send({ name: 'Boss' })
          .expect(409)
      ).body.error.code,
    ).toBe('system_role_readonly');
    await h.http().delete(`/api/v1/roles/${admin}`).set(asTenant(owner, tenant)).expect(409);
  });

  it('creates, edits and deletes a custom role, but not while it is in use', async () => {
    const role = await h
      .http()
      .post('/api/v1/roles')
      .set(asTenant(owner, tenant))
      .send({ name: 'Auditor', permissions: ['audit.read'] })
      .expect(201);
    expect(role.body).toMatchObject({ isSystem: false, permissions: ['audit.read'], memberCount: 0 });
    const dup = await h
      .http()
      .post('/api/v1/roles')
      .set(asTenant(owner, tenant))
      .send({ name: 'Auditor', permissions: [] })
      .expect(409);
    expect(dup.body.error.code).toBe('name_taken');
    const bad = await h
      .http()
      .post('/api/v1/roles')
      .set(asTenant(owner, tenant))
      .send({ name: 'Bad', permissions: ['root.everything'] })
      .expect(400);
    expect(bad.body.error.code).toBe('validation_failed');

    const updated = await h
      .http()
      .patch(`/api/v1/roles/${role.body.id}`)
      .set(asTenant(owner, tenant))
      .send({ permissions: ['audit.read', 'members.read'] })
      .expect(200);
    expect(updated.body.permissions).toEqual(['audit.read', 'members.read']);

    const member = await addMember(h, owner, tenant, { roleIds: [role.body.id] });
    const inUse = await h
      .http()
      .delete(`/api/v1/roles/${role.body.id}`)
      .set(asTenant(owner, tenant))
      .expect(409);
    expect(inUse.body.error.code).toBe('role_in_use');
    // The member gained what the role gives.
    await h.http().get('/api/v1/audit-logs').set(asTenant(member, tenant)).expect(200);
    await h
      .http()
      .patch(`/api/v1/members/${member.membershipId}`)
      .set(asTenant(owner, tenant))
      .send({ roleIds: [] })
      .expect(200);
    await h.http().delete(`/api/v1/roles/${role.body.id}`).set(asTenant(owner, tenant)).expect(204);
  });

  it('lists the permission catalog', async () => {
    const res = await h.http().get('/api/v1/permissions').set(owner.auth).expect(200);
    expect(res.body.items.map((p: { key: string }) => p.key)).toContain('members.manage');
  });
});
