import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  roleIdByKey,
  type SignedIn,
  setPlan,
  signUp,
  startHarness,
} from './helpers.js';

/**
 * Milestone 7b, breeding: broodstock kept out of sale, pairs of tagged animals or groups, spawns and
 * their fry batches (hatch, stages, losses, recounts, moves, growth), the cost pool (feed from stock,
 * direct costs paid or allocated, treatment doses), partial releases into saleable or quarantined
 * livestock with their share of the pool, closing with a breeding loss, the journals, the report,
 * permissions, the plan and tenant isolation.
 */
let h: Harness;
let owner: SignedIn;
let breeder: SignedIn;
let cashier: SignedIn;
let tenant: string;
let store: string;
let display: string;
let breedTank: string;
let nursery: string;
let guppy: string; // untracked listing
let arowana: string; // individually tracked listing
let feed: string;
let medicine: string;
let other: SignedIn;
let otherTenant: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });

async function account(systemKey: string) {
  const rows = await h.owner.db.execute<{ id: string }>(
    sql`select id from gl_accounts where tenant_id = ${tenant} and system_key = ${systemKey}`,
  );
  return rows[0]!.id;
}

async function journal(sourceType: string, sourceId: string) {
  const rows = await h.owner.db.execute<{ key: string | null; amount: string }>(sql`
    select g.system_key as key, sum(l.debit - l.credit) as amount
    from journal_entries e join journal_entry_lines l on l.entry_id = e.id join gl_accounts g on g.id = l.account_id
    where e.tenant_id = ${tenant} and e.source_type = ${sourceType} and e.source_id = ${sourceId}
    group by g.system_key`);
  return Object.fromEntries(rows.map((r) => [r.key ?? 'other', Number(r.amount)]));
}

/** Every fry batch equals its entries, every stock balance its movements, and the WIP account the pools. */
async function integrity() {
  const fry = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from fry_batches b
    left join (select fry_batch_id, sum(quantity) q, sum(value) v from fry_batch_entries group by 1) e
      on e.fry_batch_id = b.id
    where b.tenant_id = ${tenant} and (b.count <> coalesce(e.q, 0) or b.value <> coalesce(e.v, 0))`);
  const live = await h.owner.db.execute<{ bad: string }>(sql`
    select count(*) as bad from livestock_batches b
    left join (select batch_id, sum(quantity) q, sum(value) v from livestock_movements group by 1) m on m.batch_id = b.id
    where b.tenant_id = ${tenant} and (b.on_hand <> coalesce(m.q, 0) or b.value <> coalesce(m.v, 0))`);
  const wip = await h.owner.db.execute<{ gl: string; pools: string }>(sql`
    select (select coalesce(sum(l.debit - l.credit), 0) from journal_entry_lines l join gl_accounts g on g.id = l.account_id
            where g.tenant_id = ${tenant} and g.system_key = 'breeding_wip') as gl,
           (select coalesce(sum(value), 0) from fry_batches where tenant_id = ${tenant}) as pools`);
  return {
    mismatches: Number(fry[0]!.bad) + Number(live[0]!.bad),
    wip: Number(wip[0]!.gl),
    pools: Number(wip[0]!.pools),
  };
}

let codeN = 0;
async function listing(body: Record<string, unknown> = {}) {
  codeN += 1;
  return (
    await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({
        code: `BRD-${codeN}`,
        name: `Breeding fish ${codeN}`,
        price: 20000,
        group: 'freshwater_fish',
        ...body,
      })
      .expect(201)
  ).body.id as string;
}

async function openBatch(listingId: string, tankId: string | null, quantity: number, status = 'saleable') {
  return (
    await h
      .http()
      .post(api('/livestock/batches'))
      .set({ ...T(), ...key() })
      .send({ listingId, warehouseId: store, tankId, quantity, totalCost: quantity * 1000, status })
      .expect(201)
  ).body as { id: string; number: string; items: { id: string; tag: string }[] };
}

const batch = async (id: string) =>
  (
    await h
      .http()
      .get(api(`/livestock/batches/${id}`))
      .set(T())
      .expect(200)
  ).body;
const fryBatch = async (id: string) =>
  (
    await h
      .http()
      .get(api(`/breeding/batches/${id}`))
      .set(T())
      .expect(200)
  ).body;

async function product(name: string, unitCost: number) {
  const p = await h
    .http()
    .post(api('/products'))
    .set(T())
    .send({ name, variants: [{ sku: `BR-${randomUUID().slice(0, 6)}`, price: 50000 }] })
    .expect(201);
  const id = p.body.variants[0].id as string;
  await h
    .http()
    .post(api('/inventory/adjustments'))
    .set(T())
    .send({ warehouseId: store, reason: 'opening', lines: [{ variantId: id, quantity: 10, unitCost }] })
    .expect(201);
  return id;
}

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Breeding Farm');
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  breeder = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'breeder')],
    allBranches: true,
  });
  cashier = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    allBranches: true,
  });
  const tank = async (code: string, purpose: string) =>
    (
      await h
        .http()
        .post(api('/tanks'))
        .set(T())
        .send({ code, name: code, warehouseId: store, waterType: 'freshwater', purpose })
        .expect(201)
    ).body.id as string;
  display = await tank('BD-1', 'display');
  breedTank = await tank('BB-1', 'breeding');
  nursery = await tank('BN-1', 'grow_out');
  guppy = await listing();
  arowana = await listing({ individualTracking: true, price: 2500000 });
  feed = await product('Fry food', 500);
  medicine = await product('Fry remedy', 2000);
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other Farm');
});
afterAll(async () => {
  await h.close();
});

let groupBroodstock: string;
let sireId: string;
let damId: string;
let trackedBroodstock: string;
let groupPair: string;
let trackedPair: string;
let fryId: string;

describe('broodstock', () => {
  it('sets part of a batch aside with its share of value, and never from quarantine', async () => {
    const stock = await openBatch(guppy, display, 20);
    const res = await h
      .http()
      .post(api('/breeding/broodstock'))
      .set({ ...T(), ...key() })
      .send({ batchId: stock.id, quantity: 4, fromTankId: display, toTankId: breedTank })
      .expect(201);
    groupBroodstock = res.body.id;
    expect(res.body).toMatchObject({ status: 'broodstock', onHand: 4, value: 4000, origin: 'opening' });
    expect(res.body.tanks).toEqual([{ tankId: breedTank, tankCode: 'BB-1', onHand: 4 }]);
    expect(await batch(stock.id)).toMatchObject({
      onHand: 16,
      value: 16000,
      status: 'saleable',
      setAsideFrom: null,
    });
    expect(await batch(groupBroodstock)).toMatchObject({
      setAsideFrom: { batchId: stock.id, number: stock.number },
      bredFrom: null,
    });
    // The value stays in livestock inventory: no journal.
    expect((await integrity()).mismatches).toBe(0);

    const quarantined = await openBatch(guppy, display, 5, 'quarantine');
    const refused = await h
      .http()
      .post(api('/breeding/broodstock'))
      .set({ ...T(), ...key() })
      .send({ batchId: quarantined.id, quantity: 2, fromTankId: display })
      .expect(409);
    expect(refused.body.error.code).toBe('invalid_status');
    // Moving the whole batch to broodstock follows the quarantine rule too: early needs a reason.
    const early = await h
      .http()
      .post(api(`/livestock/batches/${quarantined.id}/status`))
      .set(T())
      .send({ status: 'broodstock' })
      .expect(400);
    expect(early.body.error.code).toBe('validation_failed');
    const moved = await h
      .http()
      .post(api(`/livestock/batches/${quarantined.id}/status`))
      .set(T())
      .send({ status: 'broodstock', reason: 'Proven breeders from a trusted farm' })
      .expect(201);
    expect(moved.body.status).toBe('broodstock');
  });

  it('moves tagged animals one by one into the broodstock batch', async () => {
    const stock = await openBatch(arowana, display, 3);
    const [a, b] = stock.items;
    const res = await h
      .http()
      .post(api('/breeding/broodstock'))
      .set({ ...T(), ...key() })
      .send({ batchId: stock.id, itemIds: [a!.id, b!.id], toTankId: breedTank })
      .expect(201);
    trackedBroodstock = res.body.id;
    expect(res.body).toMatchObject({ status: 'broodstock', onHand: 2, value: 2000 });
    expect(res.body.items.map((i: { id: string }) => i.id).sort()).toEqual([a!.id, b!.id].sort());
    expect(res.body.items.every((i: { tankId: string }) => i.tankId === breedTank)).toBe(true);
    expect(await batch(stock.id)).toMatchObject({ onHand: 1, value: 1000 });
    sireId = a!.id;
    damId = b!.id;
    await h
      .http()
      .patch(api(`/livestock/items/${sireId}`))
      .set(T())
      .send({ sex: 'male' })
      .expect(200);
    expect((await integrity()).mismatches).toBe(0);
  });
});

describe('pairs', () => {
  it('registers a spawning group and a pair of tagged animals, broodstock only', async () => {
    const g = await h
      .http()
      .post(api('/breeding/pairs'))
      .set(T())
      .send({
        kind: 'group',
        name: 'Guppy colony',
        tankId: breedTank,
        parents: [{ role: 'group', batchId: groupBroodstock }],
      })
      .expect(201);
    groupPair = g.body.id;
    expect(g.body).toMatchObject({ status: 'active', listingId: guppy, spawns: 0, tankCode: 'BB-1' });
    expect(g.body.parents[0]).toMatchObject({ role: 'group', batchStatus: 'broodstock', headsNow: 4 });

    // A tracked listing's sire and dam must be named animals.
    const unnamed = await h
      .http()
      .post(api('/breeding/pairs'))
      .set(T())
      .send({
        kind: 'pair',
        parents: [
          { role: 'sire', batchId: trackedBroodstock },
          { role: 'dam', batchId: trackedBroodstock, itemId: damId },
        ],
      })
      .expect(400);
    expect(unnamed.body.error.code).toBe('validation_failed');
    // A saleable batch is not broodstock.
    const saleable = await openBatch(guppy, display, 2);
    await h
      .http()
      .post(api('/breeding/pairs'))
      .set(T())
      .send({ kind: 'group', parents: [{ role: 'group', batchId: saleable.id }] })
      .expect(409);

    const p = await h
      .http()
      .post(api('/breeding/pairs'))
      .set(T(breeder))
      .send({
        kind: 'pair',
        parents: [
          { role: 'sire', batchId: trackedBroodstock, itemId: sireId },
          { role: 'dam', batchId: trackedBroodstock, itemId: damId },
        ],
      })
      .expect(201);
    trackedPair = p.body.id;
    expect(p.body.parents.map((x: { role: string; itemSex: string }) => [x.role, x.itemSex])).toEqual([
      ['sire', 'male'],
      ['dam', 'unknown'],
    ]);
  });
});

describe('fry batches', () => {
  it('records a spawn, hatching, stages, losses, recounts, moves and growth', async () => {
    const s = await h
      .http()
      .post(api('/breeding/events'))
      .set({ ...T(breeder), ...key() })
      .send({ pairId: groupPair, kind: 'eggs', count: 200 })
      .expect(201);
    fryId = s.body.id;
    expect(s.body).toMatchObject({
      stage: 'eggs',
      count: 200,
      value: 0,
      eggs: 200,
      hatched: 0,
      tankCode: 'BB-1',
    });

    // Eggs are not released, and do not skip hatching.
    await h
      .http()
      .post(api(`/breeding/batches/${fryId}/releases`))
      .set({ ...T(), ...key() })
      .send({ quantity: 10 })
      .expect(409);
    await h
      .http()
      .post(api(`/breeding/batches/${fryId}/stage`))
      .set(T())
      .send({ stage: 'juvenile' })
      .expect(409);
    await h
      .http()
      .post(api(`/breeding/batches/${fryId}/stage`))
      .set(T())
      .send({ stage: 'fry', count: 201 })
      .expect(400);
    let b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/stage`))
        .set(T(breeder))
        .send({ stage: 'fry', count: 150 })
        .expect(201)
    ).body;
    expect(b).toMatchObject({ stage: 'fry', count: 150, hatched: 150, hatchRate: 0.75, losses: 0 });

    b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/stage`))
        .set(T())
        .send({ stage: 'juvenile' })
        .expect(201)
    ).body;
    expect(b.stage).toBe('juvenile');
    await h
      .http()
      .post(api(`/breeding/batches/${fryId}/stage`))
      .set(T())
      .send({ stage: 'fry' })
      .expect(409);

    b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/losses`))
        .set({ ...T(), ...key() })
        .send({ quantity: 10, cause: 'Velvet' })
        .expect(201)
    ).body;
    expect(b).toMatchObject({ count: 140, losses: 10 });
    b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/recount`))
        .set(T())
        .send({ count: 145, note: 'Counted by hand' })
        .expect(201)
    ).body;
    expect(b.count).toBe(145);
    b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/move`))
        .set(T())
        .send({ tankId: nursery })
        .expect(201)
    ).body;
    expect(b.tankCode).toBe('BN-1');
    b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/growth-records`))
        .set(T())
        .send({ sampleSize: 10, avgLengthMm: 12.5 })
        .expect(201)
    ).body;
    expect(b.growth).toHaveLength(1);
    expect(b.growth[0]).toMatchObject({ sampleSize: 10, avgLengthMm: 12.5, avgWeightG: null });
    expect(b.entries.map((e: { type: string }) => e.type)).toEqual([
      'start',
      'hatch',
      'stage',
      'loss',
      'recount',
      'transfer',
    ]);
    expect((await integrity()).mismatches).toBe(0);
  });

  it('closes a batch by itself when no eggs hatch', async () => {
    const s = await h
      .http()
      .post(api('/breeding/events'))
      .set({ ...T(), ...key() })
      .send({ pairId: groupPair, kind: 'eggs', count: 30 })
      .expect(201);
    const b = (
      await h
        .http()
        .post(api(`/breeding/batches/${s.body.id}/stage`))
        .set(T())
        .send({ stage: 'fry', count: 0 })
        .expect(201)
    ).body;
    expect(b).toMatchObject({
      status: 'closed',
      count: 0,
      value: 0,
      closeReason: 'No eggs hatched',
      hatchRate: 0,
    });
    await h
      .http()
      .post(api(`/breeding/batches/${s.body.id}/losses`))
      .set({ ...T(), ...key() })
      .send({ quantity: 1 })
      .expect(409);
  });
});

describe('the cost pool', () => {
  it('takes feed from stock into the pool, with its journal', async () => {
    const b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/feedings`))
        .set({ ...T(breeder), ...key() })
        .send({ food: 'Fry food', amount: 'a pinch', stock: { variantId: feed, quantity: 2 } })
        .expect(201)
    ).body;
    expect(b).toMatchObject({ value: 1000, costIn: 1000 });
    expect(b.feedings[0]).toMatchObject({ food: 'Fry food', cost: 1000, quantity: 2 });
    expect(await journal('fry_feeding', b.feedings[0].id)).toEqual({ breeding_wip: 1000, inventory: -1000 });
    // A feeding without stock is a record only.
    const plain = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/feedings`))
        .set({ ...T(), ...key() })
        .send({ food: 'Infusoria' })
        .expect(201)
    ).body;
    expect(plain.value).toBe(1000);
  });

  it('adds direct costs paid or allocated from an expense, and voids them with a reversing entry', async () => {
    const cash = await account('cash_on_hand');
    const paid = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/costs`))
        .set({ ...T(), ...key() })
        .send({ description: 'Live brine shrimp', amount: 2000, mode: 'paid', accountId: cash })
        .expect(201)
    ).body;
    expect(paid.value).toBe(3000);
    expect(await journal('fry_cost', paid.costs[0].id)).toEqual({ breeding_wip: 2000, cash_on_hand: -2000 });

    const wrong = await h
      .http()
      .post(api(`/breeding/batches/${fryId}/costs`))
      .set({ ...T(), ...key() })
      .send({ description: 'Not cash', amount: 100, mode: 'paid', accountId: await account('inventory') })
      .expect(400);
    expect(wrong.body.error.code).toBe('validation_failed');

    const expense = (
      await h.owner.db.execute<{ id: string }>(sql`
        select id from gl_accounts where tenant_id = ${tenant} and type = 'expense' and subtype = 'operating_expense'
        order by code limit 1`)
    )[0]!.id;
    const allocated = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/costs`))
        .set({ ...T(), ...key() })
        .send({ description: 'Share of electricity', amount: 500, mode: 'allocated', accountId: expense })
        .expect(201)
    ).body;
    expect(allocated.value).toBe(3500);
    const costId = allocated.costs.find((c: { amount: number }) => c.amount === 500).id;
    const voided = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/costs/${costId}/void`))
        .set(T())
        .send({ reason: 'Allocated twice' })
        .expect(201)
    ).body;
    expect(voided.value).toBe(3000);
    expect(voided.costs.find((c: { id: string }) => c.id === costId).voidReason).toBe('Allocated twice');
    const reversed = await journal('fry_cost', costId);
    expect(Object.values(reversed).every((v) => v === 0)).toBe(true);
    await h
      .http()
      .post(api(`/breeding/batches/${fryId}/costs/${costId}/void`))
      .set(T())
      .send({ reason: 'Again' })
      .expect(409);
    const i = await integrity();
    expect(i.mismatches).toBe(0);
    expect(i.wip).toBe(i.pools);
  });

  it('shares a dose given to the nursery tank with the fry batch in it', async () => {
    const t = (
      await h
        .http()
        .post(api('/health/treatments'))
        .set({ ...T(), ...key() })
        .send({ tankId: nursery, reason: 'White spots on fins' })
        .expect(201)
    ).body;
    expect(t.batches).toEqual([]);
    expect(t.fryBatches).toHaveLength(1);
    expect(t.fryBatches[0]).toMatchObject({ fryBatchId: fryId, countAtStart: 145 });
    const dosed = (
      await h
        .http()
        .post(api(`/health/treatments/${t.id}/doses`))
        .set({ ...T(), ...key() })
        .send({
          medication: 'Fry remedy',
          amount: '1 drop per litre',
          stock: { variantId: medicine, quantity: 1 },
        })
        .expect(201)
    ).body;
    expect(dosed.fryBatches[0].costAdded).toBe(2000);
    expect(await journal('treatment_dose', dosed.doses[0].id)).toEqual({
      breeding_wip: 2000,
      inventory: -2000,
    });
    expect((await fryBatch(fryId)).value).toBe(5000);
    await h
      .http()
      .post(api(`/health/treatments/${t.id}/close`))
      .set({ ...T(), ...key() })
      .send({ outcome: 'recovered' })
      .expect(201);
  });
});

describe('releases', () => {
  let released: string;

  it('releases part of a batch as saleable stock with its share of the pool', async () => {
    const b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/releases`))
        .set({ ...T(breeder), ...key() })
        .send({ quantity: 45, tankId: display })
        .expect(201)
    ).body;
    // round(5000 × 45 ÷ 145) = 1552
    expect(b).toMatchObject({
      count: 100,
      value: 3448,
      released: 45,
      releasedValue: 1552,
      costPerReleased: 34,
    });
    const r = b.releases[0];
    expect(r).toMatchObject({ quantity: 45, value: 1552, status: 'saleable', tankCode: 'BD-1' });
    released = r.batchId;
    expect(await batch(released)).toMatchObject({
      origin: 'bred',
      status: 'saleable',
      onHand: 45,
      value: 1552,
      acquisitionCost: 1552,
      bredFrom: { fryBatchId: fryId, number: b.number },
      setAsideFrom: null,
    });
    expect(await journal('fry_release', r.id)).toEqual({ livestock_inventory: 1552, breeding_wip: -1552 });
    const i = await integrity();
    expect(i.mismatches).toBe(0);
    expect(i.wip).toBe(i.pools);
  });

  it('starts released offspring in quarantine when the business asks for it', async () => {
    await h.http().patch(api('/livestock/settings')).set(T()).send({ bredQuarantine: true }).expect(200);
    const b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/releases`))
        .set({ ...T(), ...key() })
        .send({ quantity: 50 })
        .expect(201)
    ).body;
    const r = b.releases[1];
    expect(r.status).toBe('quarantine');
    const lb = await batch(r.batchId);
    expect(lb.status).toBe('quarantine');
    expect(lb.quarantineUntil).not.toBeNull();
    await h.http().patch(api('/livestock/settings')).set(T()).send({ bredQuarantine: false }).expect(200);
  });

  it('closes the batch: heads left become losses and the pool a breeding loss', async () => {
    const before = await fryBatch(fryId);
    expect(before.count).toBe(50);
    const b = (
      await h
        .http()
        .post(api(`/breeding/batches/${fryId}/close`))
        .set(T(breeder))
        .send({ reason: 'Stunted, culled' })
        .expect(201)
    ).body;
    expect(b).toMatchObject({ status: 'closed', count: 0, value: 0, losses: 60, released: 95 });
    expect(b.entries.at(-1)).toMatchObject({ type: 'write_off', value: -before.value });
    expect(await journal('fry_batch', fryId)).toEqual({
      breeding_loss: before.value,
      breeding_wip: -before.value,
    });
    await h
      .http()
      .post(api(`/breeding/batches/${fryId}/recount`))
      .set(T())
      .send({ count: 3, note: 'Late' })
      .expect(409);
    const i = await integrity();
    expect(i.mismatches).toBe(0);
    expect(i.wip).toBe(i.pools);
  });

  it('names the parents of tracked offspring, and the pair and report show performance', async () => {
    const s = await h
      .http()
      .post(api('/breeding/events'))
      .set({ ...T(), ...key() })
      .send({ pairId: trackedPair, kind: 'live_birth', count: 5, tankId: nursery })
      .expect(201);
    const b = (
      await h
        .http()
        .post(api(`/breeding/batches/${s.body.id}/releases`))
        .set({ ...T(), ...key() })
        .send({ quantity: 2, items: [{ tag: `ARO-${randomUUID().slice(0, 4)}` }, {}] })
        .expect(201)
    ).body;
    expect(b).toMatchObject({ count: 3, hatched: 5, eggs: 0, hatchRate: null });
    const lb = await batch(b.releases[0].batchId);
    expect(lb.items).toHaveLength(2);
    for (const it of lb.items) expect(it).toMatchObject({ sireId, damId, hatchedOn: s.body.spawnedOn });

    const pair = (
      await h
        .http()
        .get(api(`/breeding/pairs/${groupPair}`))
        .set(T())
        .expect(200)
    ).body;
    expect(pair).toMatchObject({ spawns: 2, eggs: 230, hatched: 150, released: 95, losses: 60 });
    expect(pair.hatchRate).toBeCloseTo(150 / 230, 3);
    expect(pair.survivalRate).toBeCloseTo(95 / 150, 3);

    const today = s.body.spawnedOn;
    const report = (
      await h
        .http()
        .get(api(`/breeding/report?from=${today}&to=${today}`))
        .set(T())
        .expect(200)
    ).body;
    expect(report.totals).toMatchObject({ spawns: 3, released: 97, activeFryBatches: 1 });
    expect(report.pairs).toHaveLength(2);
    expect(report.batches).toHaveLength(3);
  });
});

describe('access', () => {
  it('needs the breeding permissions', async () => {
    const r = await h
      .http()
      .post(api('/breeding/events'))
      .set({ ...T(cashier), ...key() })
      .send({ pairId: groupPair, kind: 'eggs', count: 10 })
      .expect(403);
    expect(r.body.error.code).toBe('forbidden');
    await h.http().get(api('/breeding/pairs')).set(T(cashier)).expect(403);
    // Breeders run the nursery but do not book money.
    const s = await h
      .http()
      .post(api('/breeding/events'))
      .set({ ...T(breeder), ...key() })
      .send({ pairId: groupPair, kind: 'live_birth', count: 10 })
      .expect(201);
    await h
      .http()
      .post(api(`/breeding/batches/${s.body.id}/costs`))
      .set({ ...T(breeder), ...key() })
      .send({ description: 'Heater', amount: 100, mode: 'paid', accountId: await account('cash_on_hand') })
      .expect(403);
  });

  it('keeps one business out of another', async () => {
    await h
      .http()
      .get(api(`/breeding/batches/${fryId}`))
      .set(asTenant(other, otherTenant))
      .expect(404);
    await h
      .http()
      .get(api(`/breeding/pairs/${groupPair}`))
      .set(asTenant(other, otherTenant))
      .expect(404);
    const list = await h.http().get(api('/breeding/batches')).set(asTenant(other, otherTenant)).expect(200);
    expect(list.body.items).toEqual([]);
  });

  it('is a Business plan feature', async () => {
    await setPlan(h, otherTenant, 'professional');
    const r = await h.http().get(api('/breeding/pairs')).set(asTenant(other, otherTenant)).expect(403);
    expect(r.body.error.code).toBe('feature_not_in_plan');
  });
});
