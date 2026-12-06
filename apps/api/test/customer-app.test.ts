import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  platformStaff,
  roleIdByKey,
  setPlan,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

/**
 * Milestone 10a: the customer app. Aquariums belong to the customer; a shop sees one only while
 * the customer shares it on an active link, read-only, and every opening is logged for the owner.
 */
let h: Harness;
let customer: SignedIn;
let stranger: SignedIn;
let unverified: SignedIn;
let owner: SignedIn;
let tenant: string;
let cashier: SignedIn;
let tech: SignedIn;
let rival: SignedIn;
let rivalTenant: string;
let speciesId: string;
let aquarium: string;
let code: string;
let linkId: string;
let shareId: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner, t = tenant) => asTenant(u, t);
const letters = () =>
  randomUUID()
    .replace(/[^a-f]/g, '')
    .slice(0, 6)
    .padEnd(6, 'a');

beforeAll(async () => {
  h = await startHarness();
  customer = await signUp(h, 'customer');
  stranger = await signUp(h, 'stranger');
  unverified = await signUp(h, 'unverified', false);
  owner = await signUp(h, 'shop-owner');
  tenant = await createTenant(h, owner, 'Coral Shop');
  cashier = await addMember(h, owner, tenant, { roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')] });
  tech = await addMember(h, owner, tenant, { roleIds: [await roleIdByKey(h, owner, tenant, 'technician')] });
  rival = await signUp(h, 'rival');
  rivalTenant = await createTenant(h, rival, 'Rival Fish');

  const curator = await platformStaff(h, 'knowledge');
  const sourceId = (
    await h
      .http()
      .post(api('/platform/knowledge-sources'))
      .set(curator.auth)
      .send({ title: `Tetra handbook ${letters()}`, url: 'https://example.test/tetra' })
      .expect(201)
  ).body.id;
  const created = await h
    .http()
    .post(api('/platform/species'))
    .set(curator.auth)
    .send({
      scientificName: `Paracheirodon ${letters()}`,
      commonNames: ['Neon test tetra'],
      group: 'freshwater_fish',
      waterType: 'freshwater',
      temperature: { min: 22, max: 26 },
      ph: { min: 5, max: 7 },
      citations: ['water_type', 'temperature', 'ph'].map((fact) => ({ fact, sourceId })),
    })
    .expect(201);
  await h
    .http()
    .post(api(`/platform/species/${created.body.id}/publish`))
    .set(curator.auth)
    .send({})
    .expect(201);
  speciesId = created.body.id;
});

afterAll(async () => {
  await h?.close();
});

describe('customer aquariums', () => {
  it('lets anyone signed in keep aquariums, with ranges from the species in them', async () => {
    const search = await h
      .http()
      .get(api('/me/species'))
      .query({ q: 'Neon test' })
      .set(customer.auth)
      .expect(200);
    expect(search.body.items.some((s: { id: string }) => s.id === speciesId)).toBe(true);

    const a = await h
      .http()
      .post(api('/me/aquariums'))
      .set(customer.auth)
      .send({ name: 'Living room', waterType: 'freshwater', volumeLiters: 120, lengthCm: 80 })
      .expect(201);
    aquarium = a.body.id;
    expect(a.body).toMatchObject({
      name: 'Living room',
      volumeLiters: 120,
      lengthCm: 80,
      widthCm: null,
      shares: [],
    });

    await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/equipment`))
      .set(customer.auth)
      .send({ kind: 'filter', name: 'Canister 1200' })
      .expect(201);
    const fish = await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/inhabitants`))
      .set(customer.auth)
      .send({ kind: 'fish', speciesId, name: 'Neons', count: 12 })
      .expect(201);
    expect(fish.body.species).toMatchObject({ id: speciesId, commonName: 'Neon test tetra' });
    await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/inhabitants`))
      .set(customer.auth)
      .send({ kind: 'plant', name: 'Java fern', count: 3 })
      .expect(201);
    // Only published species.
    await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/inhabitants`))
      .set(customer.auth)
      .send({ kind: 'fish', speciesId: randomUUID(), name: 'Ghost', count: 1 })
      .expect(400);

    const test = await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/tests`))
      .set(customer.auth)
      .send({
        method: 'liquid_kit',
        values: [
          { parameter: 'temperature', value: 28 },
          { parameter: 'ph', value: 6.5 },
          { parameter: 'nitrate', value: 20 },
        ],
      })
      .expect(201);
    const evals = Object.fromEntries(
      test.body.values.map((v: { parameter: string; evaluation: string }) => [v.parameter, v.evaluation]),
    );
    expect(evals).toEqual({ temperature: 'high', ph: 'in_range', nitrate: 'no_reference' });

    const detail = await h
      .http()
      .get(api(`/me/aquariums/${aquarium}`))
      .set(customer.auth)
      .expect(200);
    const temp = detail.body.water.find((w: { parameter: string }) => w.parameter === 'temperature');
    expect(temp).toMatchObject({
      range: { min: 22, max: 26 },
      basis: 'knowledge',
      latest: { value: 28, evaluation: 'high' },
    });
    expect(detail.body).toMatchObject({
      outOfRange: 1,
      counts: { fish: 12, plant: 3, invertebrate: 0, coral: 0 },
    });
    expect(detail.body.withoutKnowledge.map((w: { name: string }) => w.name)).toEqual(['Java fern']);
    expect(detail.body.equipment).toHaveLength(1);

    const list = await h.http().get(api('/me/aquariums')).set(customer.auth).expect(200);
    expect(list.body.items).toHaveLength(1);

    await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/maintenance`))
      .set(customer.auth)
      .send({ task: 'water_change', notes: '30%' })
      .expect(201);
    const log = await h
      .http()
      .get(api(`/me/aquariums/${aquarium}/maintenance`))
      .set(customer.auth)
      .expect(200);
    expect(log.body.items[0]).toMatchObject({ task: 'water_change', notes: '30%' });

    const audit = await h.owner.db.execute<{ n: number }>(sql`
      select count(*)::int as n from audit_logs where actor_user_id = ${customer.userId} and tenant_id is null
        and action like 'customer_aquarium.%'`);
    expect(audit[0]!.n).toBeGreaterThanOrEqual(5);
  });

  it('keeps aquariums private to their owner', async () => {
    await h
      .http()
      .get(api(`/me/aquariums/${aquarium}`))
      .set(stranger.auth)
      .expect(404);
    await h
      .http()
      .patch(api(`/me/aquariums/${aquarium}`))
      .set(stranger.auth)
      .send({ name: 'Mine' })
      .expect(404);
    await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/tests`))
      .set(stranger.auth)
      .send({ method: 'meter', values: [{ parameter: 'ph', value: 7 }] })
      .expect(404);
    const list = await h.http().get(api('/me/aquariums')).set(stranger.auth).expect(200);
    expect(list.body.items).toEqual([]);
    // A shop member's tenant context does not reveal it either.
    const rows = await h.http().get(api('/me/aquariums')).set(T()).expect(200);
    expect(rows.body.items).toEqual([]);
  });
});

describe('linking and sharing', () => {
  it('gives the shop a code that customers with a confirmed email can link with', async () => {
    const empty = await h.http().get(api('/customer-app/settings')).set(T()).expect(200);
    expect(empty.body.code).toBeNull();
    await h.http().post(api('/customer-app/settings/code')).set(T(tech)).expect(403);
    const s = await h.http().post(api('/customer-app/settings/code')).set(T()).expect(201);
    expect(s.body.code).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    code = s.body.code;
    expect(s.body.link).toBe(`abos-customer://link-shop?code=${code.replace('-', '')}`);

    await h.http().get(api('/me/shops/lookup')).query({ code: 'ZZZZ-ZZZZ' }).set(customer.auth).expect(404);
    const preview = await h
      .http()
      .get(api('/me/shops/lookup'))
      .query({ code: code.toLowerCase() })
      .set(customer.auth)
      .expect(200);
    expect(preview.body).toEqual({ id: tenant, name: 'Coral Shop', alreadyLinked: false });

    const refused = await h.http().post(api('/me/shops')).set(unverified.auth).send({ code }).expect(403);
    expect(refused.body.error.code).toBe('email_not_verified');

    const link = await h.http().post(api('/me/shops')).set(customer.auth).send({ code }).expect(201);
    linkId = link.body.id;
    expect(link.body).toMatchObject({
      shop: { id: tenant, name: 'Coral Shop' },
      status: 'active',
      sharedAquariums: [],
    });
    const again = await h.http().post(api('/me/shops')).set(customer.auth).send({ code }).expect(409);
    expect(again.body.error.code).toBe('shop_already_linked');
  });

  it('shows the shop nothing until an aquarium is shared', async () => {
    const customers = await h.http().get(api('/customer-app/customers')).set(T()).expect(200);
    expect(customers.body.items).toEqual([
      expect.objectContaining({ linkId, name: expect.any(String), email: customer.email, aquariums: [] }),
    ]);
    await h
      .http()
      .get(api(`/customer-app/aquariums/${aquarium}`))
      .set(T())
      .expect(404);
  });

  it('lets the shop read a shared aquarium, logs each opening for the owner, and never lets it write', async () => {
    await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/shares`))
      .set(stranger.auth)
      .send({ linkId })
      .expect(404);
    const share = await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/shares`))
      .set(customer.auth)
      .send({ linkId })
      .expect(201);
    shareId = share.body.id;
    expect(share.body).toMatchObject({ linkId, shop: { id: tenant, name: 'Coral Shop' } });
    // Sharing twice keeps one share.
    const twice = await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/shares`))
      .set(customer.auth)
      .send({ linkId })
      .expect(201);
    expect(twice.body.id).toBe(shareId);

    const seen = await h
      .http()
      .get(api(`/customer-app/aquariums/${aquarium}`))
      .set(T(tech))
      .expect(200);
    expect(seen.body).toMatchObject({ name: 'Living room', owner: { linkId }, outOfRange: 1 });
    expect(seen.body.inhabitants).toHaveLength(2);
    expect(seen.body.recentTests).toHaveLength(1);
    expect(seen.body.recentMaintenance).toHaveLength(1);
    expect(seen.body.shares).toBeUndefined();

    await h
      .http()
      .get(api(`/customer-app/aquariums/${aquarium}`))
      .set(T(cashier))
      .expect(403);
    await h
      .http()
      .get(api(`/customer-app/aquariums/${aquarium}`))
      .set(T(rival, rivalTenant))
      .expect(404);

    const log = await h.http().get(api('/me/share-access')).set(customer.auth).expect(200);
    expect(log.body.items[0]).toMatchObject({
      shop: { id: tenant, name: 'Coral Shop' },
      aquariumId: aquarium,
    });
    const audit = await h.owner.db.execute<{ n: number }>(sql`
      select count(*)::int as n from audit_logs
      where tenant_id = ${tenant} and action = 'customer_aquarium.viewed' and entity_id = ${aquarium}`);
    expect(audit[0]!.n).toBe(1);

    const customers = await h.http().get(api('/customer-app/customers')).set(T()).expect(200);
    expect(customers.body.items[0].aquariums).toEqual([
      expect.objectContaining({ id: aquarium, name: 'Living room', waterType: 'freshwater' }),
    ]);

    // The shop's members have no route that writes customer rows, and the database refuses them too.
    const writes = await h.owner.db.execute<{ n: number }>(sql`
      select count(*)::int as n from pg_policies
      where tablename like 'customer_%' and policyname like '%shared' and cmd <> 'SELECT'`);
    expect(writes[0]!.n).toBe(0);
  });

  it('stops the shop reading as soon as the customer stops sharing', async () => {
    await h
      .http()
      .delete(api(`/me/aquariums/${aquarium}/shares/${shareId}`))
      .set(customer.auth)
      .expect(204);
    await h
      .http()
      .get(api(`/customer-app/aquariums/${aquarium}`))
      .set(T())
      .expect(404);
    const reshare = await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/shares`))
      .set(customer.auth)
      .send({ linkId })
      .expect(201);
    expect(reshare.body.id).not.toBe(shareId);
    await h
      .http()
      .get(api(`/customer-app/aquariums/${aquarium}`))
      .set(T())
      .expect(200);
  });

  it('lets the shop end a link: the shares end and the customer is told', async () => {
    await h
      .http()
      .delete(api(`/customer-app/customers/${linkId}`))
      .set(T(tech))
      .expect(403);
    await h
      .http()
      .delete(api(`/customer-app/customers/${linkId}`))
      .set(T())
      .expect(204);
    await h
      .http()
      .get(api(`/customer-app/aquariums/${aquarium}`))
      .set(T())
      .expect(404);

    const shops = await h.http().get(api('/me/shops')).set(customer.auth).expect(200);
    expect(shops.body.items[0]).toMatchObject({
      id: linkId,
      status: 'ended',
      endedBy: 'shop',
      sharedAquariums: [],
    });
    const notes = await h.http().get(api('/me/notifications')).set(customer.auth).expect(200);
    expect(notes.body.unread).toBe(1);
    expect(notes.body.items[0]).toMatchObject({
      kind: 'shop_link',
      title: 'Coral Shop ended your link',
      data: { linkId },
    });
    await h.http().post(api('/me/notifications/read')).set(customer.auth).send({ all: true }).expect(204);
    expect((await h.http().get(api('/me/notifications')).set(customer.auth).expect(200)).body.unread).toBe(0);

    const ended = await h
      .http()
      .post(api(`/me/aquariums/${aquarium}/shares`))
      .set(customer.auth)
      .send({ linkId })
      .expect(409);
    expect(ended.body.error.code).toBe('link_not_active');

    // Linking again works, and the customer can end it too.
    const relink = await h.http().post(api('/me/shops')).set(customer.auth).send({ code }).expect(201);
    await h
      .http()
      .delete(api(`/me/shops/${relink.body.id}`))
      .set(customer.auth)
      .expect(204);
    await h
      .http()
      .delete(api(`/me/shops/${relink.body.id}`))
      .set(customer.auth)
      .expect(404);
  });

  it('needs the plan feature on the shop side', async () => {
    await setPlan(h, tenant, 'starter');
    const res = await h.http().get(api('/customer-app/settings')).set(T()).expect(403);
    expect(res.body.error.code).toBe('feature_not_in_plan');
    await h.http().get(api('/me/shops/lookup')).query({ code }).set(customer.auth).expect(404);
    await setPlan(h, tenant, 'business');
    await h.http().get(api('/me/shops/lookup')).query({ code }).set(customer.auth).expect(200);
  });

  it('retires the old code when the shop replaces it', async () => {
    const next = await h.http().post(api('/customer-app/settings/code')).set(T()).expect(201);
    expect(next.body.code).not.toBe(code);
    await h.http().get(api('/me/shops/lookup')).query({ code }).set(customer.auth).expect(404);
    await h
      .http()
      .get(api('/me/shops/lookup'))
      .query({ code: next.body.code })
      .set(customer.auth)
      .expect(200);
  });
});

describe('reminders and devices', () => {
  const schedule = {
    everyDays: 1,
    times: ['08:00', '20:00'],
    startsOn: '2026-01-01',
    timeZone: 'Asia/Manila',
  };

  it('schedules reminders in local time and records maintenance when one is done', async () => {
    const feed = await h
      .http()
      .post(api('/me/reminders'))
      .set(customer.auth)
      .send({ kind: 'feeding', title: 'Feed the neons', aquariumId: aquarium, schedule })
      .expect(201);
    expect(new Date(feed.body.nextDueAt).getTime()).toBeGreaterThan(Date.now());
    expect(['00:00', '12:00']).toContain(new Date(feed.body.nextDueAt).toISOString().slice(11, 16));

    await h
      .http()
      .post(api('/me/reminders'))
      .set(customer.auth)
      .send({ kind: 'maintenance', title: 'Water change', task: 'water_change', schedule })
      .expect(400);
    await h
      .http()
      .post(api('/me/reminders'))
      .set(stranger.auth)
      .send({
        kind: 'maintenance',
        title: 'Water change',
        task: 'water_change',
        aquariumId: aquarium,
        schedule,
      })
      .expect(404);
    const change = await h
      .http()
      .post(api('/me/reminders'))
      .set(customer.auth)
      .send({
        kind: 'maintenance',
        title: 'Weekly water change',
        task: 'water_change',
        aquariumId: aquarium,
        schedule: { ...schedule, everyDays: 7, times: ['09:00'] },
      })
      .expect(201);
    const done = await h
      .http()
      .post(api(`/me/reminders/${change.body.id}/done`))
      .set(customer.auth)
      .send({ notes: '25%' })
      .expect(200);
    expect(done.body.lastDoneAt).not.toBeNull();
    const log = await h
      .http()
      .get(api(`/me/aquariums/${aquarium}/maintenance`))
      .set(customer.auth)
      .expect(200);
    expect(log.body.items[0]).toMatchObject({
      task: 'water_change',
      notes: '25%',
      reminderId: change.body.id,
    });

    const off = await h
      .http()
      .patch(api(`/me/reminders/${feed.body.id}`))
      .set(customer.auth)
      .send({ active: false })
      .expect(200);
    expect(off.body).toMatchObject({ active: false, nextDueAt: null });
    const mine = await h.http().get(api('/me/reminders')).set(customer.auth).expect(200);
    expect(mine.body.items).toHaveLength(2);
    expect((await h.http().get(api('/me/reminders')).set(stranger.auth).expect(200)).body.items).toEqual([]);
    await h
      .http()
      .delete(api(`/me/reminders/${feed.body.id}`))
      .set(stranger.auth)
      .expect(404);
  });

  it('registers push devices, moving a token to whoever signed in last, and says push is off', async () => {
    const token = `ExponentPushToken[${randomUUID().replace(/-/g, '').slice(0, 22)}]`;
    const first = await h
      .http()
      .post(api('/me/push-devices'))
      .set(customer.auth)
      .send({ token, platform: 'android', deviceName: 'Pixel' })
      .expect(201);
    expect(first.body.pushConfigured).toBe(false);
    const moved = await h
      .http()
      .post(api('/me/push-devices'))
      .set(stranger.auth)
      .send({ token, platform: 'android', deviceName: null })
      .expect(201);
    expect(moved.body.id).toBe(first.body.id);
    await h
      .http()
      .delete(api(`/me/push-devices/${first.body.id}`))
      .set(customer.auth)
      .expect(404);
    await h
      .http()
      .delete(api(`/me/push-devices/${first.body.id}`))
      .set(stranger.auth)
      .expect(204);
    await h
      .http()
      .post(api('/me/push-devices'))
      .set(customer.auth)
      .send({ token: 'nope', platform: 'ios' })
      .expect(400);
  });

  it('deletes an aquarium with everything under it', async () => {
    await h
      .http()
      .delete(api(`/me/aquariums/${aquarium}`))
      .set(stranger.auth)
      .expect(404);
    await h
      .http()
      .delete(api(`/me/aquariums/${aquarium}`))
      .set(customer.auth)
      .expect(204);
    const left = await h.owner.db.execute<{ n: number }>(sql`
      select (select count(*) from customer_aquarium_inhabitants where aquarium_id = ${aquarium})
           + (select count(*) from customer_water_tests where aquarium_id = ${aquarium})
           + (select count(*) from aquarium_share_grants where aquarium_id = ${aquarium})
           + (select count(*) from customer_reminders where aquarium_id = ${aquarium}) as n`);
    expect(Number(left[0]!.n)).toBe(0);
  });
});
