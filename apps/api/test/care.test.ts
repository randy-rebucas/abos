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
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

/**
 * Milestone 7a, aquatic care: water profiles curated with sources, a tank's effective safe ranges
 * (species ∩ profile, or the shop's override), water tests and their evaluation, maintenance
 * schedules, health observations, treatments whose doses from stock join the batch cost pool, the
 * mortality analysis and the care overview.
 */
let h: Harness;
let owner: SignedIn;
let curator: SignedIn;
let cashier: SignedIn;
let tech: SignedIn;
let tenant: string;
let store: string;
let tankA: string; // display, system "S1", profile, two species
let tankB: string; // same system group as A
let tankQ: string; // quarantine tank
let sourceId: string;
let profileId: string;
let other: SignedIn;
let otherTenant: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });
const letters = () =>
  randomUUID()
    .replace(/[^a-f]/g, '')
    .slice(0, 6)
    .padEnd(6, 'a');

async function publishSpecies(body: Record<string, unknown>) {
  const facts = ['water_type', ...['temperature', 'ph', 'hardness'].filter((f) => f in body)];
  const created = await h
    .http()
    .post(api('/platform/species'))
    .set(curator.auth)
    .send({
      scientificName: `Caretest ${letters()}`,
      commonNames: [],
      group: 'freshwater_fish',
      waterType: 'freshwater',
      citations: facts.map((fact) => ({ fact, sourceId })),
      ...body,
    })
    .expect(201);
  await h
    .http()
    .post(api(`/platform/species/${created.body.id}/publish`))
    .set(curator.auth)
    .send({})
    .expect(201);
  return created.body.id as string;
}

let codeN = 0;
async function listing(speciesId: string | null) {
  codeN += 1;
  return (
    await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({
        code: `CARE-${codeN}`,
        name: `Care fish ${codeN}`,
        price: 10000,
        speciesId,
        ...(speciesId ? {} : { group: 'freshwater_fish' }),
      })
      .expect(201)
  ).body.id as string;
}

async function openBatch(listingId: string, tankId: string, quantity: number, status?: string) {
  return (
    await h
      .http()
      .post(api('/livestock/batches'))
      .set({ ...T(), ...key() })
      .send({ listingId, warehouseId: store, tankId, quantity, totalCost: quantity * 1000, status })
      .expect(201)
  ).body as { id: string; number: string; status: string; quarantineUntil: string | null };
}

async function batch(id: string) {
  return (
    await h
      .http()
      .get(api(`/livestock/batches/${id}`))
      .set(T())
      .expect(200)
  ).body;
}

async function water(tankId: string) {
  return (
    await h
      .http()
      .get(api(`/tanks/${tankId}/water`))
      .set(T())
      .expect(200)
  ).body as {
    profile: { name: string } | null;
    species: { scientificName: string }[];
    listingsWithoutKnowledge: { name: string }[];
    parameters: {
      parameter: string;
      range: { min: number; max: number } | null;
      basis: string;
      conflict: boolean;
      sources: { kind: string }[];
      latest: { value: number; evaluation: string } | null;
    }[];
  };
}
const param = (w: Awaited<ReturnType<typeof water>>, p: string) =>
  w.parameters.find((x) => x.parameter === p)!;

async function journal(sourceType: string, sourceId: string) {
  const rows = await h.owner.db.execute<{ key: string; amount: string }>(sql`
    select g.system_key as key, sum(l.debit - l.credit) as amount
    from journal_entries e join journal_entry_lines l on l.entry_id = e.id join gl_accounts g on g.id = l.account_id
    where e.tenant_id = ${tenant} and e.source_type = ${sourceType} and e.source_id = ${sourceId}
    group by g.system_key`);
  return Object.fromEntries(rows.map((r) => [r.key, Number(r.amount)]));
}

async function ledgerMismatches() {
  const b = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from livestock_batches b
    left join (select batch_id, sum(quantity) q, sum(value) v from livestock_movements group by 1) m on m.batch_id = b.id
    where b.tenant_id = ${tenant} and (b.on_hand <> coalesce(m.q, 0) or b.value <> coalesce(m.v, 0))`);
  const i = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from inventory_balances b
    left join (select variant_id, warehouse_id, sum(quantity) q, sum(value) v from inventory_movements group by 1, 2) m
      on m.variant_id = b.variant_id and m.warehouse_id = b.warehouse_id
    where b.tenant_id = ${tenant} and (b.on_hand <> coalesce(m.q, 0) or b.value <> coalesce(m.v, 0))`);
  return Number(b[0]!.bad) + Number(i[0]!.bad);
}

async function lastEvent(type: string) {
  const rows = await h.owner.db.execute<{ payload: Record<string, unknown> }>(sql`
    select payload from outbox_events where tenant_id = ${tenant} and type = ${type} order by id desc limit 1`);
  return rows[0]?.payload ?? null;
}

let tetraSpecies: string;
let cichlidSpecies: string;
let tetra: string;
let cichlid: string;
let unlinked: string;

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Care Shop');
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  cashier = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    allBranches: true,
  });
  tech = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'technician')],
    allBranches: true,
  });
  curator = await platformStaff(h, 'knowledge');
  sourceId = (
    await h
      .http()
      .post(api('/platform/knowledge-sources'))
      .set(curator.auth)
      .send({ title: `Water handbook ${letters()}`, url: 'https://example.test/water' })
      .expect(201)
  ).body.id;
  const tank = async (code: string, body: Record<string, unknown>) =>
    (
      await h
        .http()
        .post(api('/tanks'))
        .set(T())
        .send({ code, name: code, warehouseId: store, waterType: 'freshwater', ...body })
        .expect(201)
    ).body.id as string;
  tankA = await tank('CA-1', { systemGroup: 'S1' });
  tankB = await tank('CA-2', { systemGroup: 'S1' });
  tankQ = await tank('CQ-1', { purpose: 'quarantine' });
  tetraSpecies = await publishSpecies({ temperature: { min: 20, max: 26 }, ph: { min: 5, max: 7 } });
  cichlidSpecies = await publishSpecies({ temperature: { min: 24, max: 28 }, ph: { min: 7.5, max: 8.5 } });
  tetra = await listing(tetraSpecies);
  cichlid = await listing(cichlidSpecies);
  unlinked = await listing(null);
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other Care');
});
afterAll(async () => {
  await h.close();
});

describe('water profiles', () => {
  it('needs a source for every range before publishing, and hides drafts from businesses', async () => {
    const created = await h
      .http()
      .post(api('/platform/water-profiles'))
      .set(curator.auth)
      .send({
        name: `Community freshwater ${letters()}`,
        waterType: 'freshwater',
        ranges: [
          { parameter: 'temperature', min: 22, max: 27 },
          { parameter: 'ammonia', min: 0, max: 0.02 },
        ],
        citations: [{ parameter: 'temperature', sourceId }],
      })
      .expect(201);
    profileId = created.body.id;
    expect(created.body.uncitedParameters).toEqual(['ammonia']);
    const refused = await h
      .http()
      .post(api(`/platform/water-profiles/${profileId}/publish`))
      .set(curator.auth)
      .send({})
      .expect(422);
    expect(refused.body.error.code).toBe('facts_uncited');

    // A draft is invisible to businesses and cannot be put on a tank.
    await h
      .http()
      .get(api(`/water-profiles/${profileId}`))
      .set(T())
      .expect(404);
    await h
      .http()
      .patch(api(`/tanks/${tankA}`))
      .set(T())
      .send({ profileId })
      .expect(404);

    await h
      .http()
      .patch(api(`/platform/water-profiles/${profileId}`))
      .set(curator.auth)
      .send({
        citations: [
          { parameter: 'temperature', sourceId },
          { parameter: 'ammonia', sourceId, note: 'Table 2' },
        ],
      })
      .expect(200);
    const pub = await h
      .http()
      .post(api(`/platform/water-profiles/${profileId}/publish`))
      .set(curator.auth)
      .send({ note: 'First version' })
      .expect(201);
    expect(pub.body).toMatchObject({ status: 'published', publishedVersion: 1 });

    const list = await h.http().get(api('/water-profiles')).set(T()).expect(200);
    expect(list.body.items.map((p: { id: string }) => p.id)).toContain(profileId);
    const t = await h
      .http()
      .patch(api(`/tanks/${tankA}`))
      .set(T())
      .send({ profileId })
      .expect(200);
    expect(t.body.profileId).toBe(profileId);
    expect(t.body.profileName).toBe(pub.body.name);

    // Only knowledge staff curate.
    await h.http().get(api('/platform/water-profiles')).set(owner.auth).expect(403);
  });
});

describe('effective water ranges', () => {
  it('has no reference range without knowledge, and never invents one', async () => {
    await openBatch(unlinked, tankB, 5, 'saleable');
    const w = await water(tankB);
    expect(w.listingsWithoutKnowledge.map((l) => l.name)).toHaveLength(1);
    expect(w.parameters.every((p) => p.range === null && p.basis === 'none')).toBe(true);
  });

  it('intersects the stocked species with the profile', async () => {
    await openBatch(tetra, tankA, 20, 'saleable');
    const w = await water(tankA);
    expect(w.species).toHaveLength(1);
    // Tetra 20–26 ∩ profile 22–27.
    expect(param(w, 'temperature')).toMatchObject({
      range: { min: 22, max: 26 },
      basis: 'knowledge',
      conflict: false,
    });
    expect(param(w, 'ph').range).toEqual({ min: 5, max: 7 });
    expect(param(w, 'ammonia').range).toEqual({ min: 0, max: 0.02 });
    expect(param(w, 'nitrate')).toMatchObject({ range: null, basis: 'none' });
  });

  it('flags an incompatible mix when the ranges do not overlap, and lets an override decide', async () => {
    const c = await openBatch(cichlid, tankA, 4, 'saleable');
    let w = await water(tankA);
    expect(w.species).toHaveLength(2);
    // pH 5–7 and 7.5–8.5 have nothing in common.
    expect(param(w, 'ph')).toMatchObject({ range: null, conflict: true, basis: 'none' });
    expect(param(w, 'temperature').range).toEqual({ min: 24, max: 26 });

    await h
      .http()
      .put(api(`/tanks/${tankA}/water-ranges`))
      .set(T(tech))
      .send({ overrides: [{ parameter: 'ph', min: 6.8, max: 7.4 }] })
      .expect(403);
    await h
      .http()
      .put(api(`/tanks/${tankA}/water-ranges`))
      .set(T())
      .send({ overrides: [{ parameter: 'ph', min: 6.8, max: 7.4, note: 'Soft-water compromise' }] })
      .expect(200);
    w = await water(tankA);
    expect(param(w, 'ph')).toMatchObject({
      range: { min: 6.8, max: 7.4 },
      basis: 'override',
      conflict: true,
    });

    // Move the cichlids out: the override stays, the temperature range widens again.
    await h
      .http()
      .post(api('/livestock/transfers'))
      .set({ ...T(), ...key() })
      .send({ batchId: c.id, fromTankId: tankA, toTankId: tankQ, quantity: 4 })
      .expect(201);
    w = await water(tankA);
    expect(param(w, 'temperature').range).toEqual({ min: 22, max: 26 });
  });

  it('refuses another tenant', async () => {
    await h
      .http()
      .get(api(`/tanks/${tankA}/water`))
      .set(asTenant(other, otherTenant))
      .expect(404);
  });
});

describe('water tests', () => {
  it('judges each value against the range, raises an event for values out of range, and covers the system', async () => {
    await h
      .http()
      .post(api(`/tanks/${tankA}/water-tests`))
      .set(T(cashier))
      .send({ method: 'liquid_kit', values: [{ parameter: 'ph', value: 7 }] })
      .expect(403);
    await h
      .http()
      .post(api(`/tanks/${tankA}/water-tests`))
      .set(T(tech))
      .send({ method: 'liquid_kit', values: [{ parameter: 'ph', value: 7.005 }] })
      .expect(400);
    const res = await h
      .http()
      .post(api(`/tanks/${tankA}/water-tests`))
      .set(T(tech))
      .send({
        method: 'liquid_kit',
        applyToSystem: true,
        values: [
          { parameter: 'temperature', value: 27.5 },
          { parameter: 'ph', value: 7.1 },
          { parameter: 'ammonia', value: 0.25 },
          { parameter: 'nitrate', value: 20 },
        ],
      })
      .expect(201);
    expect(res.body.items).toHaveLength(2);
    const [a, b] = res.body.items;
    expect(a.tankId).toBe(tankA);
    expect(b.tankId).toBe(tankB);
    const ev = Object.fromEntries(
      a.values.map((v: { parameter: string; evaluation: string }) => [v.parameter, v.evaluation]),
    );
    expect(ev).toEqual({ temperature: 'high', ph: 'in_range', ammonia: 'high', nitrate: 'no_reference' });
    expect(a.outOfRange).toBe(2);
    expect(b.outOfRange).toBe(0); // tank B has no knowledge
    const evt = await lastEvent('water.out_of_range');
    expect(evt).toMatchObject({ tankId: tankA, testId: a.id });

    let w = await water(tankA);
    expect(param(w, 'temperature').latest).toMatchObject({ value: 27.5, evaluation: 'high' });

    // A mistake is voided; the latest value falls back to nothing.
    await h
      .http()
      .post(api(`/water-tests/${a.id}/void`))
      .set(T(tech))
      .send({ reason: 'Wrong tank' })
      .expect(201);
    await h
      .http()
      .post(api(`/water-tests/${a.id}/void`))
      .set(T(tech))
      .send({ reason: 'Again' })
      .expect(409);
    w = await water(tankA);
    expect(param(w, 'temperature').latest).toBeNull();
    const page = await h
      .http()
      .get(api(`/tanks/${tankA}/water-tests?includeVoided=true`))
      .set(T())
      .expect(200);
    expect(page.body.items[0].voidReason).toBe('Wrong tank');
  });

  it('refuses a test in the future', async () => {
    await h
      .http()
      .post(api(`/tanks/${tankA}/water-tests`))
      .set(T(tech))
      .send({
        method: 'meter',
        measuredAt: new Date(Date.now() + 3_600_000).toISOString(),
        values: [{ parameter: 'temperature', value: 25 }],
      })
      .expect(400);
  });
});

describe('maintenance', () => {
  it('moves a schedule on when the work is done, and back when the entry is voided', async () => {
    const s = await h
      .http()
      .post(api(`/tanks/${tankA}/maintenance-schedules`))
      .set(T())
      .send({ task: 'water_change', intervalDays: 7 })
      .expect(201);
    expect(s.body).toMatchObject({ title: 'Water change', dueState: 'due', lastDoneOn: null });
    const today = s.body.nextDueOn as string;

    const due = await h.http().get(api('/maintenance-schedules/due?withinDays=0')).set(T(tech)).expect(200);
    expect(due.body.items.map((x: { id: string }) => x.id)).toContain(s.body.id);

    await h
      .http()
      .post(api(`/tanks/${tankA}/maintenance`))
      .set(T(tech))
      .send({ task: 'filter_clean', scheduleId: s.body.id })
      .expect(400);
    const log = await h
      .http()
      .post(api(`/tanks/${tankA}/maintenance`))
      .set(T(tech))
      .send({
        task: 'water_change',
        scheduleId: s.body.id,
        waterChangePercent: 30,
        waterTest: { method: 'test_strip', values: [{ parameter: 'nitrate', value: 10 }] },
      })
      .expect(201);
    expect(log.body.waterTestId).not.toBeNull();
    const after = (
      await h
        .http()
        .get(api(`/tanks/${tankA}/maintenance-schedules`))
        .set(T())
        .expect(200)
    ).body.items[0];
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 7);
    expect(after).toMatchObject({
      lastDoneOn: today,
      nextDueOn: d.toISOString().slice(0, 10),
      dueState: 'upcoming',
    });
    expect(await lastEvent('tank.maintenance_recorded')).toMatchObject({
      logId: log.body.id,
      task: 'water_change',
    });

    await h
      .http()
      .post(api(`/tank-maintenance/${log.body.id}/void`))
      .set(T(tech))
      .send({ reason: 'Entered twice' })
      .expect(201);
    const back = (
      await h
        .http()
        .get(api(`/tanks/${tankA}/maintenance-schedules`))
        .set(T())
        .expect(200)
    ).body.items[0];
    expect(back).toMatchObject({ lastDoneOn: null, nextDueOn: today });
    const test = await h
      .http()
      .get(api(`/water-tests/${log.body.waterTestId}`))
      .set(T())
      .expect(200);
    expect(test.body.voidedAt).not.toBeNull();

    // A percentage belongs to a water change only.
    await h
      .http()
      .post(api(`/tanks/${tankA}/maintenance`))
      .set(T(tech))
      .send({ task: 'glass_clean', waterChangePercent: 10 })
      .expect(400);
    // Planning is tanks.manage.
    await h
      .http()
      .post(api(`/tanks/${tankA}/maintenance-schedules`))
      .set(T(tech))
      .send({ task: 'glass_clean', intervalDays: 3 })
      .expect(403);
  });
});

describe('health', () => {
  let sickBatch: { id: string; number: string; status: string; quarantineUntil: string | null };
  let healthy: { id: string };
  let medicine: string;
  let treatmentId: string;

  it('records observations, never more animals than the batch has', async () => {
    sickBatch = await openBatch(tetra, tankQ, 10);
    expect(sickBatch.status).toBe('quarantine');
    await h
      .http()
      .post(api('/health/observations'))
      .set(T(tech))
      .send({ batchId: sickBatch.id, symptoms: ['white_spots'], severity: 'moderate', affectedCount: 11 })
      .expect(400);
    await h
      .http()
      .post(api('/health/observations'))
      .set(T(tech))
      .send({ batchId: sickBatch.id, symptoms: [], severity: 'mild' })
      .expect(400);
    const o = await h
      .http()
      .post(api('/health/observations'))
      .set(T(tech))
      .send({
        batchId: sickBatch.id,
        symptoms: ['white_spots', 'flashing'],
        severity: 'severe',
        affectedCount: 3,
        notes: 'Spots on fins',
      })
      .expect(201);
    expect(o.body).toMatchObject({
      tankId: tankQ,
      severity: 'severe',
      number: expect.stringMatching(/^HO-/),
    });
    const list = await h
      .http()
      .get(api(`/health/observations?batchId=${sickBatch.id}`))
      .set(T())
      .expect(200);
    expect(list.body.items).toHaveLength(1);
    // The observation changes nothing on the batch.
    expect((await batch(sickBatch.id)).status).toBe('quarantine');
  });

  it('starts a treatment of a tank: its batches become sick and cannot be sold', async () => {
    healthy = await openBatch(tetra, tankQ, 6, 'saleable');
    await h
      .http()
      .post(api('/health/treatments'))
      .set({ ...T(tech), ...key() })
      .send({ tankId: tankQ, reason: 'White spots' })
      .expect(403);
    const t = await h
      .http()
      .post(api('/health/treatments'))
      .set({ ...T(), ...key() })
      .send({ tankId: tankQ, reason: 'White spots seen on several fish' })
      .expect(201);
    treatmentId = t.body.id;
    // The quarantined batch, the saleable one and the cichlids moved here earlier.
    expect(t.body.batches).toHaveLength(3);
    for (const b of t.body.batches) expect(b.statusNow).toBe('sick');
    const sb = await batch(sickBatch.id);
    expect(sb.status).toBe('sick');
    expect(sb.quarantineUntil).toBe(sickBatch.quarantineUntil);
    await h
      .http()
      .post(api('/health/treatments'))
      .set({ ...T(), ...key() })
      .send({ batchIds: [healthy.id], reason: 'Again' })
      .expect(409);
  });

  it('takes medication from stock into the batch cost pool, with its journal', async () => {
    const p = await h
      .http()
      .post(api('/products'))
      .set(T())
      .send({ name: 'Ich remedy', variants: [{ sku: `MED-${letters()}`, price: 50000 }] })
      .expect(201);
    medicine = p.body.variants[0].id;
    await h
      .http()
      .post(api('/inventory/adjustments'))
      .set(T())
      .send({
        warehouseId: store,
        reason: 'opening',
        lines: [{ variantId: medicine, quantity: 10, unitCost: 2000 }],
      })
      .expect(201);
    const before = await Promise.all(
      (
        await h
          .http()
          .get(api(`/health/treatments/${treatmentId}`))
          .set(T())
          .expect(200)
      ).body.batches.map((b: { batchId: string }) => batch(b.batchId)),
    );
    const t = await h
      .http()
      .post(api(`/health/treatments/${treatmentId}/doses`))
      .set({ ...T(), ...key() })
      .send({
        medication: 'Ich remedy',
        amount: '5 ml in 100 L',
        stock: { variantId: medicine, quantity: 1.5 },
      })
      .expect(201);
    const dose = t.body.doses[0];
    expect(dose.cost).toBe(3000);
    expect(t.body.totalCost).toBe(3000);
    // Split by live heads: 10, 6 and 4 of 20.
    const added = Object.fromEntries(
      t.body.batches.map((b: { batchId: string; costAdded: number }) => [b.batchId, b.costAdded]),
    );
    expect(Object.values(added).reduce((a, b) => (a as number) + (b as number), 0)).toBe(3000);
    expect(added[sickBatch.id]).toBe(1500);
    expect(added[healthy.id]).toBe(900);
    for (const b of before) {
      const now = await batch(b.id);
      expect(now.value - b.value).toBe(added[b.id]);
      expect(now.onHand).toBe(b.onHand);
    }
    const stock = await h.owner.db.execute<{ on_hand: string; value: string }>(sql`
      select on_hand, value from inventory_balances where variant_id = ${medicine} and warehouse_id = ${store}`);
    expect(Number(stock[0]!.on_hand)).toBe(8.5);
    expect(Number(stock[0]!.value)).toBe(17000);
    expect(await journal('treatment_dose', dose.id)).toEqual({ livestock_inventory: 3000, inventory: -3000 });
    expect(await ledgerMismatches()).toBe(0);

    // A dose without stock is a record only.
    const t2 = await h
      .http()
      .post(api(`/health/treatments/${treatmentId}/doses`))
      .set({ ...T(), ...key() })
      .send({ medication: 'Salt bath', amount: '1 tbsp per 20 L' })
      .expect(201);
    expect(t2.body.doses).toHaveLength(2);
    expect(t2.body.totalCost).toBe(3000);

    // More than is in stock is refused, and nothing changes.
    await h
      .http()
      .post(api(`/health/treatments/${treatmentId}/doses`))
      .set({ ...T(), ...key() })
      .send({ medication: 'Ich remedy', stock: { variantId: medicine, quantity: 100 } })
      .expect(409);
    expect(await ledgerMismatches()).toBe(0);
  });

  it('counts deaths since the start, and closes with batches back to where they were', async () => {
    await h
      .http()
      .post(api('/livestock/mortality'))
      .set({ ...T(), ...key() })
      .send({ batchId: sickBatch.id, quantity: 2, cause: 'disease' })
      .expect(201);
    const closed = await h
      .http()
      .post(api(`/health/treatments/${treatmentId}/close`))
      .set({ ...T(), ...key() })
      .send({ outcome: 'recovered', notes: 'Spots gone' })
      .expect(201);
    expect(closed.body).toMatchObject({ status: 'closed', outcome: 'recovered' });
    const row = closed.body.batches.find((b: { batchId: string }) => b.batchId === sickBatch.id);
    expect(row).toMatchObject({ headsAtStart: 10, headsNow: 8, deathsSince: 2, statusNow: 'quarantine' });
    expect((await batch(healthy.id)).status).toBe('saleable');
    const sb = await batch(sickBatch.id);
    expect(sb.quarantineUntil).toBe(sickBatch.quarantineUntil);
    await h
      .http()
      .post(api(`/health/treatments/${treatmentId}/doses`))
      .set({ ...T(), ...key() })
      .send({ medication: 'Late dose' })
      .expect(409);
  });

  it('analyses mortality by cause, listing and tank', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect(day >= from).toBe(true);
    const a = await h
      .http()
      .get(api(`/health/mortality-analysis?from=${from}&to=${to}`))
      .set(T())
      .expect(200);
    expect(a.body.totals.heads).toBe(2);
    expect(a.body.byCause[0]).toMatchObject({ cause: 'disease', label: 'Disease', heads: 2 });
    expect(a.body.byTank[0]).toMatchObject({ tankId: tankQ, heads: 2 });
    expect(a.body.totals.headCost).toBeGreaterThan(0);
    const l = a.body.byListing.find((x: { listingId: string }) => x.listingId === tetra);
    expect(l.headsIn).toBeGreaterThanOrEqual(36);
  });

  it('summarises care across tanks', async () => {
    await h
      .http()
      .post(api(`/tanks/${tankA}/water-tests`))
      .set(T(tech))
      .send({ method: 'meter', values: [{ parameter: 'temperature', value: 30 }] })
      .expect(201);
    const o = await h.http().get(api('/care/overview')).set(T(tech)).expect(200);
    const a = o.body.tanks.find((t: { tankId: string }) => t.tankId === tankA);
    expect(a.outOfRange).toEqual([
      expect.objectContaining({ parameter: 'temperature', value: 30, evaluation: 'high' }),
    ]);
    expect(o.body.counts).toMatchObject({
      tanksOutOfRange: 1,
      activeTreatments: 0,
      sickBatches: 0,
      severeObservations7d: 1,
    });
    await h.http().get(api('/care/overview')).set(T(cashier)).expect(403);
  });
});
