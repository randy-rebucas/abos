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

let h: Harness;
let owner: SignedIn;
let curator: SignedIn;
let tenant: string;
let store: string; // the store created with the tenant
let other: SignedIn;
let otherTenant: string;

const api = (path: string) => `/api/v1${path}`;
const T = () => asTenant(owner, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Fish Room');
  const ws = await h.http().get(api('/warehouses')).set(T()).expect(200);
  store = ws.body.items[0].id;
  curator = await platformStaff(h, 'knowledge');
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other Shop');
});
afterAll(async () => {
  await h.close();
});

async function today(): Promise<string> {
  const rows = await h.owner.db.execute<{ d: string }>(sql`
    select (now() at time zone t.timezone)::date::text as d from tenants t where t.id = ${tenant}`);
  return rows[0]!.d;
}
function plus(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

let codeN = 0;
async function listing(body: Record<string, unknown> = {}, user = owner, t = tenant) {
  codeN += 1;
  const res = await h
    .http()
    .post(api('/livestock/listings'))
    .set(asTenant(user, t))
    .send({ code: `FISH-${codeN}`, name: `Fish ${codeN}`, group: 'freshwater_fish', price: 2500, ...body })
    .expect(201);
  return res.body as { id: string; group: string };
}

async function openBatch(body: Record<string, unknown>, status = 201, user = owner) {
  return h
    .http()
    .post(api('/livestock/batches'))
    .set({ ...asTenant(user, tenant), ...key() })
    .send({ warehouseId: store, ...body })
    .expect(status);
}

async function mortality(body: Record<string, unknown>, status = 201, user = owner) {
  return h
    .http()
    .post(api('/livestock/mortality'))
    .set({ ...asTenant(user, tenant), ...key() })
    .send({ cause: 'unknown', ...body })
    .expect(status);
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

/** Journal lines a document posted, by system account key (debit positive). */
async function journal(sourceType: string, sourceId: string, event = 'post') {
  const rows = await h.owner.db.execute<{ key: string; amount: string }>(sql`
    select g.system_key as key, sum(l.debit - l.credit) as amount
    from journal_entries e join journal_entry_lines l on l.entry_id = e.id join gl_accounts g on g.id = l.account_id
    where e.tenant_id = ${tenant} and e.source_type = ${sourceType} and e.source_id = ${sourceId}
      and e.source_event = ${event}
    group by g.system_key`);
  return Object.fromEntries(rows.map((r) => [r.key, Number(r.amount)]));
}

/** Batches whose positions a test set up directly (no tank transfers before 6b). */
const tampered: string[] = [];
const notTampered = (col: ReturnType<typeof sql>) =>
  tampered.length === 0
    ? sql`true`
    : sql`${col} not in (${sql.join(
        tampered.map((t) => sql`${t}::uuid`),
        sql`, `,
      )})`;

/** Batch head counts, values and positions equal the sum of their movements (ADR-004). */
async function ledgerMismatches() {
  const b = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from livestock_batches b
    left join (select batch_id, sum(quantity) q, sum(value) v from livestock_movements group by 1) m on m.batch_id = b.id
    where b.tenant_id = ${tenant} and (b.on_hand <> coalesce(m.q, 0) or b.value <> coalesce(m.v, 0))`);
  const p = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from livestock_positions p
    left join (select batch_id, tank_id, sum(quantity) q from livestock_movements group by 1, 2) m
      on m.batch_id = p.batch_id and m.tank_id is not distinct from p.tank_id
    where p.tenant_id = ${tenant} and p.on_hand <> coalesce(m.q, 0) and ${notTampered(sql`p.batch_id`)}`);
  return Number(b[0]!.bad) + Number(p[0]!.bad);
}

describe('species knowledge (D-8)', () => {
  let sourceId: string;
  let speciesId: string;

  it('lets knowledge staff add sources and draft species, and refuses publishing uncited facts', async () => {
    const src = await h
      .http()
      .post(api('/platform/knowledge-sources'))
      .set(curator.auth)
      .send({
        title: 'Freshwater fish handbook',
        publisher: 'Test press',
        url: 'https://example.test/handbook',
      })
      .expect(201);
    sourceId = src.body.id;
    const created = await h
      .http()
      .post(api('/platform/species'))
      .set(curator.auth)
      .send({
        scientificName: 'Paracheirodon innesi',
        commonNames: ['Neon tetra'],
        group: 'freshwater_fish',
        waterType: 'freshwater',
        temperature: { min: 20, max: 26 },
        ph: { min: 5, max: 7 },
        citations: [{ fact: 'water_type', sourceId }],
      })
      .expect(201);
    speciesId = created.body.id;
    expect(created.body.status).toBe('draft');
    expect(created.body.uncitedFacts.sort()).toEqual(['ph', 'temperature']);
    const refused = await h
      .http()
      .post(api(`/platform/species/${speciesId}/publish`))
      .set(curator.auth)
      .send({})
      .expect(422);
    expect(refused.body.error.code).toBe('facts_uncited');
    expect(refused.body.error.details.facts.sort()).toEqual(['ph', 'temperature']);
  });

  it('keeps drafts from businesses until published, then shows the published version only', async () => {
    await h
      .http()
      .get(api(`/species/${speciesId}`))
      .set(T())
      .expect(404);
    await h
      .http()
      .patch(api(`/platform/species/${speciesId}`))
      .set(curator.auth)
      .send({
        citations: [
          { fact: 'water_type', sourceId },
          { fact: 'temperature', sourceId, note: 'p. 12' },
          { fact: 'ph', sourceId },
        ],
      })
      .expect(200);
    const pub = await h
      .http()
      .post(api(`/platform/species/${speciesId}/publish`))
      .set(curator.auth)
      .send({ note: 'First version' })
      .expect(201);
    expect(pub.body).toMatchObject({ status: 'published', publishedVersion: 1, unpublishedChanges: false });

    // An edit stays in the working copy until it is published again.
    await h
      .http()
      .patch(api(`/platform/species/${speciesId}`))
      .set(curator.auth)
      .send({ temperature: { min: 21, max: 27 } })
      .expect(200);
    const seen = await h
      .http()
      .get(api(`/species/${speciesId}`))
      .set(T())
      .expect(200);
    expect(seen.body).toMatchObject({ version: 1, temperature: { min: 20, max: 26 }, archived: false });
    expect(seen.body.citations.find((c: { fact: string }) => c.fact === 'temperature').note).toBe('p. 12');
    await h
      .http()
      .post(api(`/platform/species/${speciesId}/publish`))
      .set(curator.auth)
      .send({})
      .expect(201);
    const v2 = await h
      .http()
      .get(api(`/species/${speciesId}`))
      .set(T())
      .expect(200);
    expect(v2.body).toMatchObject({ version: 2, temperature: { min: 21, max: 27 } });
    const versions = await h
      .http()
      .get(api(`/platform/species/${speciesId}/versions`))
      .set(curator.auth)
      .expect(200);
    expect(versions.body.items.map((v: { version: number }) => v.version)).toEqual([2, 1]);

    const found = await h.http().get(api('/species')).query({ q: 'neon' }).set(T()).expect(200);
    expect(found.body.items.map((s: { id: string }) => s.id)).toContain(speciesId);
  });

  it('refuses a range with the minimum above the maximum and a duplicate scientific name', async () => {
    await h
      .http()
      .post(api('/platform/species'))
      .set(curator.auth)
      .send({
        scientificName: 'Betta splendens',
        commonNames: [],
        group: 'freshwater_fish',
        ph: { min: 8, max: 6 },
      })
      .expect(400);
    const dup = await h
      .http()
      .post(api('/platform/species'))
      .set(curator.auth)
      .send({ scientificName: 'Paracheirodon innesi', commonNames: [], group: 'freshwater_fish' })
      .expect(409);
    expect(dup.body.error.code).toBe('name_taken');
  });

  it('keeps the control plane to knowledge staff', async () => {
    await h.http().get(api('/platform/species')).set(owner.auth).expect(403);
    const support = await platformStaff(h, 'support');
    await h.http().get(api('/platform/species')).set(support.auth).expect(403);
    const admin = await platformStaff(h, 'platform_admin');
    await h.http().get(api('/platform/species')).set(admin.auth).expect(200);
  });

  it('links listings to published species and lets shops name uncurated ones', async () => {
    const linked = await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({ code: 'NEON-S', name: 'Neon tetra, 2 cm', speciesId, price: 3500, sizeGrade: 'S' })
      .expect(201);
    expect(linked.body).toMatchObject({
      speciesId,
      scientificName: 'Paracheirodon innesi',
      commonName: 'Neon tetra',
      group: 'freshwater_fish',
    });
    const own = await listing({ scientificName: 'Caridina sp.', group: 'shrimp' });
    expect(own.group).toBe('shrimp');
    const dup = await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({ code: 'NEON-S', name: 'Again', group: 'freshwater_fish', price: 1 })
      .expect(409);
    expect(dup.body.error.code).toBe('sku_taken');

    await h
      .http()
      .post(api(`/platform/species/${speciesId}/archive`))
      .set(curator.auth)
      .expect(201);
    const refused = await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({ code: 'NEON-M', name: 'Neon tetra, 3 cm', speciesId, price: 4000 })
      .expect(404);
    expect(refused.body.error.code).toBe('not_found');
    // The existing listing still shows its species.
    const still = await h
      .http()
      .get(api(`/livestock/listings/${linked.body.id}`))
      .set(T())
      .expect(200);
    expect(still.body.scientificName).toBe('Paracheirodon innesi');
  });
});

describe('tanks', () => {
  it('registers tanks per warehouse and refuses retiring one with livestock in it', async () => {
    const t = await h
      .http()
      .post(api('/tanks'))
      .set(T())
      .send({
        code: 'Q-1',
        name: 'Quarantine 1',
        warehouseId: store,
        purpose: 'quarantine',
        waterType: 'freshwater',
        volumeLiters: 120.5,
      })
      .expect(201);
    expect(t.body).toMatchObject({ code: 'Q-1', volumeLiters: 120.5, headCount: 0, status: 'active' });
    const l = await listing();
    await openBatch({ listingId: l.id, tankId: t.body.id, quantity: 4, totalCost: 4000 });
    const after = await h
      .http()
      .get(api(`/tanks/${t.body.id}`))
      .set(T())
      .expect(200);
    expect(after.body).toMatchObject({ headCount: 4, batchCount: 1 });
    const refused = await h
      .http()
      .patch(api(`/tanks/${t.body.id}`))
      .set(T())
      .send({ status: 'retired' })
      .expect(409);
    expect(refused.body.error.code).toBe('tank_not_empty');
    const dup = await h
      .http()
      .post(api('/tanks'))
      .set(T())
      .send({ code: 'Q-1', name: 'Again', warehouseId: store, waterType: 'freshwater' })
      .expect(409);
    expect(dup.body.error.code).toBe('code_taken');
  });

  it('needs the tanks feature, which Starter lacks; livestock itself works on Starter', async () => {
    const o = await signUp(h, 'starter');
    const t = await createTenant(h, o, 'Starter Shop');
    await setPlan(h, t, 'starter');
    const res = await h.http().get(api('/tanks')).set(asTenant(o, t)).expect(403);
    expect(res.body.error.code).toBe('feature_not_in_plan');
    const ws = await h.http().get(api('/warehouses')).set(asTenant(o, t)).expect(200);
    const l = await listing({}, o, t);
    await h
      .http()
      .post(api('/livestock/batches'))
      .set({ ...asTenant(o, t), ...key() })
      .send({ listingId: l.id, warehouseId: ws.body.items[0].id, quantity: 3, totalCost: 300 })
      .expect(201);
  });
});

describe('opening livestock and quarantine', () => {
  it('quarantines a new batch for 14 days by default and books its value', async () => {
    const l = await listing();
    const res = await openBatch({ listingId: l.id, quantity: 10, totalCost: 15000 });
    const d = await today();
    expect(res.body).toMatchObject({
      status: 'quarantine',
      quarantineUntil: plus(d, 14),
      onHand: 10,
      value: 15000,
      unitCost: 1500,
      origin: 'opening',
      quarantineComplete: false,
    });
    expect(res.body.number).toMatch(/^LB-\d{6}$/);
    expect(res.body.statusEvents[0]).toMatchObject({ fromStatus: null, toStatus: 'quarantine' });
    expect(await journal('livestock_batch', res.body.id)).toEqual({
      livestock_inventory: 15000,
      opening_balance_equity: -15000,
    });
    expect(await ledgerMismatches()).toBe(0);
  });

  it('follows the quarantine policy per species group, and lets opening stock start saleable', async () => {
    await h
      .http()
      .patch(api('/livestock/settings'))
      .set(T())
      .send({
        defaultQuarantineDays: 21,
        groups: [
          { group: 'aquatic_plant', quarantineDays: null, waived: true },
          { group: 'shrimp', quarantineDays: 7, waived: false },
        ],
      })
      .expect(200);
    const plants = await listing({ group: 'aquatic_plant' });
    const shrimp = await listing({ group: 'shrimp' });
    const fish = await listing();
    const d = await today();
    expect((await openBatch({ listingId: plants.id, quantity: 5, totalCost: 500 })).body.status).toBe(
      'saleable',
    );
    expect(
      (await openBatch({ listingId: shrimp.id, quantity: 5, totalCost: 500 })).body.quarantineUntil,
    ).toBe(plus(d, 7));
    expect((await openBatch({ listingId: fish.id, quantity: 5, totalCost: 500 })).body.quarantineUntil).toBe(
      plus(d, 21),
    );
    expect(
      (await openBatch({ listingId: fish.id, quantity: 5, totalCost: 500, status: 'saleable' })).body.status,
    ).toBe('saleable');
    await h.http().patch(api('/livestock/settings')).set(T()).send({ defaultQuarantineDays: 14 }).expect(200);
  });

  it('refuses early release without the permission, and records it with a reason when allowed', async () => {
    const l = await listing();
    const b = (await openBatch({ listingId: l.id, quantity: 6, totalCost: 600 })).body;
    const breeder = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'breeder')],
      allBranches: true,
    });
    const refused = await h
      .http()
      .post(api(`/livestock/batches/${b.id}/status`))
      .set(asTenant(breeder, tenant))
      .send({ status: 'saleable', reason: 'Looks fine' })
      .expect(409);
    expect(refused.body.error.code).toBe('quarantine_not_complete');
    await h
      .http()
      .post(api(`/livestock/batches/${b.id}/status`))
      .set(T())
      .send({ status: 'saleable' })
      .expect(400);
    const released = await h
      .http()
      .post(api(`/livestock/batches/${b.id}/status`))
      .set(T())
      .send({ status: 'saleable', reason: 'Supplier batch already quarantined' })
      .expect(201);
    expect(released.body.status).toBe('saleable');
    expect(released.body.quarantineUntil).toBeNull();
    expect(released.body.statusEvents.at(-1)).toMatchObject({
      fromStatus: 'quarantine',
      toStatus: 'saleable',
      earlyRelease: true,
      reason: 'Supplier batch already quarantined',
    });

    // On hold and sick need a reason; the breeder may change status without early release.
    await h
      .http()
      .post(api(`/livestock/batches/${b.id}/status`))
      .set(asTenant(breeder, tenant))
      .send({ status: 'sick' })
      .expect(400);
    const sick = await h
      .http()
      .post(api(`/livestock/batches/${b.id}/status`))
      .set(asTenant(breeder, tenant))
      .send({ status: 'sick', reason: 'White spots' })
      .expect(201);
    expect(sick.body.status).toBe('sick');
    const back = await h
      .http()
      .post(api(`/livestock/batches/${b.id}/status`))
      .set(T())
      .send({ status: 'quarantine', quarantineDays: 10 })
      .expect(201);
    expect(back.body.quarantineUntil).toBe(plus(await today(), 10));
  });

  it('never lets the application set or leave depleted directly', async () => {
    const l = await listing();
    const b = (await openBatch({ listingId: l.id, quantity: 1, totalCost: 100 })).body;
    await h
      .http()
      .post(api(`/livestock/batches/${b.id}/status`))
      .set(T())
      .send({ status: 'depleted' })
      .expect(400);
  });
});

describe('mortality and costing (D-5, the spec §3.11 guppy example)', () => {
  it('expenses the dead animals at cost and keeps the survivors at ₱10 each', async () => {
    const l = await listing({ name: 'Guppy' });
    const b = (await openBatch({ listingId: l.id, quantity: 100, totalCost: 100000, status: 'saleable' }))
      .body;
    const m = await mortality({
      batchId: b.id,
      quantity: 5,
      cause: 'transport_stress',
      observations: 'Floating at dawn',
    });
    expect(m.body).toMatchObject({
      quantity: 5,
      policy: 'expense',
      unitCostBefore: 1000,
      headCost: 5000,
      bookedLoss: 5000,
      unitCostAfter: 1000,
      cause: 'transport_stress',
    });
    expect(m.body.number).toMatch(/^MOR-\d{6}$/);
    expect(await batch(b.id)).toMatchObject({ onHand: 95, value: 95000, unitCost: 1000, mortality: 5 });
    expect(await journal('livestock_mortality', m.body.id)).toEqual({
      livestock_mortality_loss: 5000,
      livestock_inventory: -5000,
    });
    expect(await ledgerMismatches()).toBe(0);
  });

  it('absorbs the cost into the survivors when the business chooses that policy', async () => {
    const accountantLess = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'livestock_specialist')],
      allBranches: true,
    });
    const refused = await h
      .http()
      .patch(api('/livestock/settings'))
      .set(asTenant(accountantLess, tenant))
      .send({ mortalityPolicy: 'absorb' })
      .expect(403);
    expect(refused.body.error.code).toBe('forbidden');
    await h.http().patch(api('/livestock/settings')).set(T()).send({ mortalityPolicy: 'absorb' }).expect(200);

    const l = await listing({ name: 'Guppy' });
    const b = (await openBatch({ listingId: l.id, quantity: 100, totalCost: 100000, status: 'saleable' }))
      .body;
    const m = await mortality({ batchId: b.id, quantity: 5 });
    expect(m.body).toMatchObject({ policy: 'absorb', headCost: 5000, bookedLoss: 0, unitCostAfter: 1053 });
    expect(await batch(b.id)).toMatchObject({ onHand: 95, value: 100000 });
    expect(await journal('livestock_mortality', m.body.id)).toEqual({});

    // A batch that dies out books what is left, whatever the policy.
    const last = await mortality({ batchId: b.id, quantity: 95, cause: 'water_quality' });
    expect(last.body).toMatchObject({ bookedLoss: 100000, headCost: 100000, unitCostAfter: null });
    const gone = await batch(b.id);
    expect(gone).toMatchObject({ onHand: 0, value: 0, status: 'depleted' });
    expect(gone.statusEvents.at(-1)).toMatchObject({ fromStatus: 'saleable', toStatus: 'depleted' });
    expect(await journal('livestock_mortality', last.body.id)).toEqual({
      livestock_mortality_loss: 100000,
      livestock_inventory: -100000,
    });
    await mortality({ batchId: b.id, quantity: 1 }, 409);

    // Voiding brings the animals, their value and the earlier status back, and reverses the entry.
    const voided = await h
      .http()
      .post(api(`/livestock/mortality/${last.body.id}/void`))
      .set({ ...T(), ...key() })
      .send({ reason: 'Counted the wrong tank' })
      .expect(201);
    expect(voided.body.voidReason).toBe('Counted the wrong tank');
    expect(await batch(b.id)).toMatchObject({ onHand: 95, value: 100000, status: 'saleable', mortality: 5 });
    expect(await journal('livestock_mortality', last.body.id, 'void')).toEqual({
      livestock_mortality_loss: -100000,
      livestock_inventory: 100000,
    });
    const again = await h
      .http()
      .post(api(`/livestock/mortality/${last.body.id}/void`))
      .set({ ...T(), ...key() })
      .send({ reason: 'Twice' })
      .expect(409);
    expect(again.body.error.code).toBe('invalid_status');
    expect(await ledgerMismatches()).toBe(0);
    await h
      .http()
      .patch(api('/livestock/settings'))
      .set(T())
      .send({ mortalityPolicy: 'expense' })
      .expect(200);
  });

  it('refuses more deaths than heads, a future date and a missing idempotency key', async () => {
    const l = await listing();
    const b = (await openBatch({ listingId: l.id, quantity: 3, totalCost: 300 })).body;
    const over = await mortality({ batchId: b.id, quantity: 4 }, 409);
    expect(over.body.error.code).toBe('insufficient_stock');
    await mortality({ batchId: b.id, quantity: 1, occurredOn: plus(await today(), 1) }, 400);
    const noKey = await h
      .http()
      .post(api('/livestock/mortality'))
      .set(T())
      .send({ batchId: b.id, quantity: 1, cause: 'unknown' })
      .expect(400);
    expect(noKey.body.error.code).toBe('idempotency_required');
  });

  it('needs a tank when the batch is in more than one place', async () => {
    // Two positions arise once tank transfers exist (6b); here the database is set up directly.
    const l = await listing();
    const b = (await openBatch({ listingId: l.id, quantity: 2, totalCost: 200 })).body;
    tampered.push(b.id);
    const t = await h
      .http()
      .post(api('/tanks'))
      .set(T())
      .send({ code: `D-${codeN}`, name: 'Display', warehouseId: store, waterType: 'freshwater' })
      .expect(201);
    await h.owner.db.execute(sql`
      insert into livestock_positions (tenant_id, batch_id, tank_id, on_hand) values (${tenant}, ${b.id}, ${t.body.id}, 0)`);
    await h.owner.db.execute(
      sql`update livestock_positions set on_hand = 1 where batch_id = ${b.id} and tank_id = ${t.body.id}`,
    );
    await h.owner.db.execute(
      sql`update livestock_positions set on_hand = 1 where batch_id = ${b.id} and tank_id is null`,
    );
    const res = await mortality({ batchId: b.id, quantity: 1 }, 400);
    expect(res.body.error.message).toMatch(/name the tank/);
    await mortality({ batchId: b.id, quantity: 1, tankId: t.body.id });
    await mortality({ batchId: b.id, quantity: 1, tankId: t.body.id }, 409);
  });

  it('lists mortality with totals by cause and date', async () => {
    const res = await h
      .http()
      .get(api('/livestock/mortality'))
      .query({ cause: 'transport_stress' })
      .set(T())
      .expect(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.totals.quantity).toBe(
      res.body.items.reduce((a: number, m: { quantity: number }) => a + m.quantity, 0),
    );
  });
});

describe('individually tracked animals', () => {
  it('records each animal, needs the animal for a death, and restores it on void', async () => {
    const l = await listing({ name: 'Arowana', individualTracking: true, price: 2500000 });
    const b = (
      await openBatch({
        listingId: l.id,
        quantity: 2,
        totalCost: 3000000,
        status: 'saleable',
        items: [{ tag: `CHIP-${codeN}-A`, sex: 'male' }, { name: 'Goldie' }],
      })
    ).body;
    expect(b.items.map((i: { tag: string }) => i.tag).sort()).toEqual(
      [`${b.number}-2`, `CHIP-${codeN}-A`].sort(),
    );
    const noItem = await mortality({ batchId: b.id, quantity: 1 }, 400);
    expect(noItem.body.error.code).toBe('validation_failed');
    const chip = b.items.find((i: { tag: string }) => i.tag.startsWith('CHIP'));
    const m = await mortality({ batchId: b.id, quantity: 1, itemId: chip.id, cause: 'jumped_out' });
    expect(m.body).toMatchObject({ itemTag: chip.tag, bookedLoss: 1500000 });
    expect((await batch(b.id)).items.find((i: { id: string }) => i.id === chip.id).status).toBe('dead');
    await h
      .http()
      .post(api(`/livestock/mortality/${m.body.id}/void`))
      .set({ ...T(), ...key() })
      .send({ reason: 'Found under the tank stand, alive' })
      .expect(201);
    expect((await batch(b.id)).items.find((i: { id: string }) => i.id === chip.id).status).toBe('alive');

    const other = b.items.find((i: { id: string }) => i.id !== chip.id);
    const edited = await h
      .http()
      .patch(api(`/livestock/items/${other.id}`))
      .set(T())
      .send({ sireId: chip.id, sex: 'female' })
      .expect(200);
    expect(edited.body).toMatchObject({ sireTag: chip.tag, sex: 'female' });
    await h
      .http()
      .patch(api(`/livestock/items/${other.id}`))
      .set(T())
      .send({ damId: other.id })
      .expect(400);
    const tracked = await h
      .http()
      .patch(api(`/livestock/listings/${l.id}`))
      .set(T())
      .send({ individualTracking: false })
      .expect(409);
    expect(tracked.body.error.code).toBe('invalid_status');
    expect(await ledgerMismatches()).toBe(0);
  });
});

describe('listing pictures', () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );

  it('stores a picture under the tenant prefix, lists it as the thumbnail and removes it', async () => {
    const l = await listing();
    const res = await h
      .http()
      .post(api(`/livestock/listings/${l.id}/images`))
      .set(T())
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(201);
    const img = res.body.images[0];
    expect(img).toMatchObject({ contentType: 'image/png', sizeBytes: PNG.length, sortOrder: 0 });
    const rows = await h.owner.db.execute<{ storage_key: string }>(
      sql`select storage_key from species_listing_images where id = ${img.id}`,
    );
    expect(rows[0]!.storage_key.startsWith(`tenants/${tenant}/listings/${l.id}/`)).toBe(true);
    const file = await fetch(img.url);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(PNG)).toBe(true);
    const page = await h.http().get(api('/livestock/listings')).set(T()).expect(200);
    const listed = page.body.items.find((i: { id: string }) => i.id === l.id);
    expect(listed.images[0].url).toContain('X-Amz-Signature');
    const audit = await h.owner.db.execute<{ n: string }>(sql`
      select count(*) as n from audit_logs where tenant_id = ${tenant} and entity_id = ${l.id}
        and action = 'species_listing.image_added'`);
    expect(Number(audit[0]!.n)).toBe(1);

    const removed = await h.http().delete(api(`/livestock/listings/images/${img.id}`)).set(T()).expect(200);
    expect(removed.body.images).toEqual([]);
    expect((await fetch(img.url)).status).toBe(404);
  });

  it('refuses a mislabelled file, cashiers and other businesses', async () => {
    const l = await listing();
    const bad = await h
      .http()
      .post(api(`/livestock/listings/${l.id}/images`))
      .set(T())
      .set('Content-Type', 'image/jpeg')
      .send(PNG)
      .expect(400);
    expect(bad.body.error.code).toBe('image_invalid');
    const cashier = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
      allBranches: true,
    });
    await h
      .http()
      .post(api(`/livestock/listings/${l.id}/images`))
      .set(asTenant(cashier, tenant))
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(403);
    await h
      .http()
      .post(api(`/livestock/listings/${l.id}/images`))
      .set(asTenant(other, otherTenant))
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(404);
    const mine = await h
      .http()
      .post(api(`/livestock/listings/${l.id}/images`))
      .set(T())
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(201);
    await h
      .http()
      .delete(api(`/livestock/listings/images/${mine.body.images[0].id}`))
      .set(asTenant(other, otherTenant))
      .expect(404);
  });
});

describe('access and isolation', () => {
  it('keeps cashiers from recording mortality and other businesses from seeing batches', async () => {
    const l = await listing();
    const b = (await openBatch({ listingId: l.id, quantity: 2, totalCost: 200 })).body;
    const cashier = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
      allBranches: true,
    });
    const res = await mortality({ batchId: b.id, quantity: 1 }, 403, cashier);
    expect(res.body.error.code).toBe('forbidden');
    await h
      .http()
      .get(api(`/livestock/batches/${b.id}`))
      .set(asTenant(other, otherTenant))
      .expect(404);
    const page = await h.http().get(api('/livestock/batches')).set(asTenant(other, otherTenant)).expect(200);
    expect(page.body.items).toHaveLength(0);
    // The other business's ledger function cannot touch this batch either.
    await h
      .http()
      .post(api('/livestock/mortality'))
      .set({ ...asTenant(other, otherTenant), ...key() })
      .send({ batchId: b.id, quantity: 1, cause: 'unknown' })
      .expect(404);
  });

  it('keeps the livestock ledger insert-only', async () => {
    await expect(
      h.owner.db.execute(sql`update livestock_movements set quantity = 1 where tenant_id = ${tenant}`),
    ).rejects.toThrow();
    await expect(
      h.owner.db.execute(sql`delete from livestock_status_events where tenant_id = ${tenant}`),
    ).rejects.toThrow();
  });
});
