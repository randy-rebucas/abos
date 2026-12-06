import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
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
 * Milestone 11a, aquarium services (ADR-038): client aquariums, requests (staff and customer app),
 * quotations approved in the app or recorded by staff, jobs with technicians, the staff app's
 * offline pack and sync (idempotent, conflicts and stock shortfalls kept for the office), the
 * service report, bills charged at the till, and contracts run by the worker.
 */
let h: Harness;
let owner: SignedIn;
let tech: SignedIn;
let tech2: SignedIn;
let cashier: SignedIn;
let keeper: SignedIn;
let other: SignedIn;
let tenant: string;
let otherTenant: string;
let branch: string;
let store: string;
let van: string;
let terminal: string;
let customer: string;
let address: string;
let profileId: string;
let cleaning: string; // service item
let filter: string; // product, stocked in the van
let food: string; // product, none in the van
let fee: string; // service item for monthly fees
let linkId: string;
let aquarium: string;

const api = (path: string) => `/api/v1${path}`;
const T = (u: SignedIn = owner) => asTenant(u, tenant);
const key = () => ({ 'Idempotency-Key': randomUUID() });
const letters = () =>
  randomUUID()
    .replace(/[^a-f]/g, '')
    .slice(0, 6)
    .padEnd(6, 'a');
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const dateIn = (d: number) => inDays(d).slice(0, 10);

async function product(name: string, kind: 'product' | 'service', price: number) {
  return (
    await h
      .http()
      .post(api('/products'))
      .set(T())
      .send({ name, kind, variants: [{ sku: `SV-${letters()}`, price }] })
      .expect(201)
  ).body.variants[0].id as string;
}

async function stock(variantId: string, warehouseId: string, quantity: number) {
  await h
    .http()
    .post(api('/inventory/adjustments'))
    .set(T())
    .send({ warehouseId, reason: 'opening', lines: [{ variantId, quantity, unitCost: 4000 }] })
    .expect(201);
}

async function onHand(variantId: string, warehouseId: string): Promise<number> {
  const res = await h.http().get(api('/inventory/stock')).query({ warehouseId }).set(T()).expect(200);
  return res.body.items.find((i: { variantId: string }) => i.variantId === variantId)?.onHand ?? 0;
}

async function photo(jobId: string, clientUuid: string, user: SignedIn = tech, kind = 'before') {
  const jpeg = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#1d6f8a' } })
    .jpeg()
    .toBuffer();
  return h
    .http()
    .post(api(`/service-jobs/${jobId}/photos`))
    .query({ clientUuid, kind })
    .set(T(user))
    .set('Content-Type', 'image/jpeg')
    .send(jpeg);
}

async function schedule(body: Record<string, unknown>, status = 201) {
  return h
    .http()
    .post(api('/service-jobs'))
    .set(T())
    .send({
      branchId: branch,
      warehouseId: van,
      kind: 'tank_cleaning',
      title: 'Clean the living room tank',
      scheduledStart: inDays(1),
      technicianIds: [tech.userId],
      ...body,
    })
    .expect(status);
}

function sync(records: Record<string, unknown>[], user: SignedIn = tech) {
  return h.http().post(api('/technician/sync')).set(T(user)).send({ records }).expect(200);
}

async function journal(sourceType: string, sourceId: string) {
  const rows = await h.owner.db.execute<{ key: string; amount: string }>(sql`
    select g.system_key as key, sum(l.debit - l.credit) as amount
    from journal_entries e join journal_entry_lines l on l.entry_id = e.id join gl_accounts g on g.id = l.account_id
    where e.tenant_id = ${tenant} and e.source_type = ${sourceType} and e.source_id = ${sourceId}
    group by g.system_key`);
  return Object.fromEntries(rows.map((r) => [r.key, Number(r.amount)]));
}

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'svc-owner');
  tenant = await createTenant(h, owner, 'Reef Services');
  tech = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'technician')],
    allBranches: true,
  });
  tech2 = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'technician')],
    allBranches: true,
  });
  cashier = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    allBranches: true,
  });
  keeper = await signUp(h, 'svc-keeper');
  other = await signUp(h, 'svc-other');
  otherTenant = await createTenant(h, other, 'Elsewhere Aquatics');

  branch = (await h.http().get(api('/branches')).set(T()).expect(200)).body.items[0].id;
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  van = (
    await h
      .http()
      .post(api('/warehouses'))
      .set(T())
      .send({ code: 'VAN-1', name: 'Service van', kind: 'van' })
      .expect(201)
  ).body.id;
  await h
    .http()
    .put(api('/pos/settings'))
    .set(T())
    .send({
      registeredName: 'Reef Services Inc.',
      tin: '123-456-789-00000',
      businessAddress: '1 Reef Road, Manila',
      vatRegistered: true,
      vatRateBp: 1200,
      scPwdEnabled: false,
      scPwdRateBp: 2000,
      paymentMethods: ['cash'],
      receiptFooter: null,
    })
    .expect(200);
  terminal = (
    await h
      .http()
      .post(api('/pos/terminals'))
      .set(T())
      .send({ code: 'S1', name: 'Counter', branchId: branch, warehouseId: store })
      .expect(201)
  ).body.id;
  await h
    .http()
    .post(api('/cash-sessions'))
    .set(T(cashier))
    .set(key())
    .send({ terminalId: terminal, openingFloat: 0 })
    .expect(201);

  cleaning = await product('Tank cleaning visit', 'service', 150000);
  fee = await product('Monthly maintenance plan', 'service', 300000);
  filter = await product('Filter sponge', 'product', 25000);
  food = await product('Pellet food', 'product', 18000);
  await stock(filter, van, 5);

  const c = await h
    .http()
    .post(api('/customers'))
    .set(T())
    .send({
      name: 'Ana Reyes',
      phone: '+63 917 555 0100',
      address: { line1: '8 Acacia St.', city: 'Pasig', province: 'Metro Manila', postalCode: '1600' },
    })
    .expect(201);
  customer = c.body.id;
  address = c.body.addresses[0].id;

  // A published aquarium-type profile, so readings have reference ranges.
  const curator = await platformStaff(h, 'knowledge');
  const source = await h
    .http()
    .post(api('/platform/knowledge-sources'))
    .set(curator.auth)
    .send({ title: `Water guide ${letters()}`, url: 'https://example.test/water' })
    .expect(201);
  const profile = await h
    .http()
    .post(api('/platform/water-profiles'))
    .set(curator.auth)
    .send({
      name: `Planted freshwater ${letters()}`,
      waterType: 'freshwater',
      ranges: [
        { parameter: 'temperature', min: 22, max: 28 },
        { parameter: 'ph', min: 6, max: 7.5 },
      ],
      citations: [
        { parameter: 'temperature', sourceId: source.body.id },
        { parameter: 'ph', sourceId: source.body.id },
      ],
    })
    .expect(201);
  profileId = profile.body.id;
  await h
    .http()
    .post(api(`/platform/water-profiles/${profileId}/publish`))
    .set(curator.auth)
    .send({})
    .expect(201);

  // The keeper links the app to the shop, and the shop links their customer record.
  await h.http().post(api('/customer-app/settings/code')).set(T()).expect(201);
  const settings = await h.http().get(api('/customer-app/settings')).set(T()).expect(200);
  linkId = (
    await h.http().post(api('/me/shops')).set(keeper.auth).send({ code: settings.body.code }).expect(201)
  ).body.id;
});

afterAll(async () => {
  await h?.close();
});

describe('plan and access', () => {
  it('is a Professional feature, and other shops see nothing', async () => {
    await setPlan(h, tenant, 'starter');
    const off = await h.http().get(api('/service-jobs')).set(T()).expect(403);
    expect(off.body.error.code).toBe('feature_not_in_plan');
    await setPlan(h, tenant, 'business');
    await h.http().get(api('/service-jobs')).set(T()).expect(200);
    // A cashier sees bills (to charge them at the till) but not jobs.
    await h.http().get(api('/service-bills')).set(T(cashier)).expect(200);
    await h.http().get(api('/service-jobs')).set(T(cashier)).expect(403);
  });
});

describe('a quoted job, worked offline and charged at the till', () => {
  let requestId: string;
  let quotationId: string;
  let jobId: string;
  let billId: string;
  let shortfallIssue: string;

  it('records the client aquarium with a profile at one of their addresses', async () => {
    const res = await h
      .http()
      .post(api('/service-aquariums'))
      .set(T())
      .send({
        customerId: customer,
        addressId: address,
        name: 'Living room 200 L',
        waterType: 'freshwater',
        volumeLiters: 200,
        profileId,
      })
      .expect(201);
    aquarium = res.body.id;
    expect(res.body).toMatchObject({
      customer: { id: customer, name: 'Ana Reyes' },
      address: { id: address, text: expect.stringContaining('8 Acacia St.') },
      profile: { id: profileId },
      shared: null,
    });
    // A technician reads but does not manage.
    await h
      .http()
      .post(api('/service-aquariums'))
      .set(T(tech))
      .send({ customerId: customer, name: 'X', waterType: 'freshwater' })
      .expect(403);
    await h
      .http()
      .get(api(`/service-aquariums/${aquarium}`))
      .set(asTenant(other, otherTenant))
      .expect(404);
  });

  it('takes a request and sends a quotation priced from the catalog', async () => {
    const req = await h
      .http()
      .post(api('/service-requests'))
      .set(T())
      .send({
        customerId: customer,
        aquariumId: aquarium,
        kind: 'tank_cleaning',
        description: 'Green glass, cloudy water',
      })
      .expect(201);
    requestId = req.body.id;
    expect(req.body).toMatchObject({
      number: expect.stringMatching(/^SRQ-\d{6}$/),
      status: 'open',
      source: 'staff',
    });

    const q = await h
      .http()
      .post(api('/service-quotations'))
      .set(T())
      .send({
        requestId,
        customerId: customer,
        aquariumId: aquarium,
        branchId: branch,
        validUntil: dateIn(14),
        lines: [
          { variantId: cleaning, quantity: 1 },
          { variantId: filter, quantity: 2, unitPrice: 20000 },
        ],
      })
      .expect(201);
    quotationId = q.body.id;
    expect(q.body).toMatchObject({ status: 'draft', total: 190000 });
    expect(q.body.lines.map((l: { unitPrice: number }) => l.unitPrice)).toEqual([150000, 20000]);

    const sent = await h
      .http()
      .post(api(`/service-quotations/${quotationId}/send`))
      .set(T())
      .expect(200);
    expect(sent.body.status).toBe('sent');
    // A sent quotation is fixed.
    const edit = await h
      .http()
      .patch(api(`/service-quotations/${quotationId}`))
      .set(T())
      .send({ notes: 'changed' })
      .expect(409);
    expect(edit.body.error.code).toBe('invalid_status');
    expect(
      (
        await h
          .http()
          .get(api(`/service-requests/${requestId}`))
          .set(T())
          .expect(200)
      ).body.status,
    ).toBe('quoted');
  });

  it('lets a linked customer see and approve it in the app', async () => {
    // Not before the customer record is linked.
    const unlinked = await h
      .http()
      .get(api(`/me/shops/${linkId}/services`))
      .set(keeper.auth)
      .expect(403);
    expect(unlinked.body.error.code).toBe('crm_link_required');
    const proposed = await h
      .http()
      .post(api(`/customer-app/customers/${linkId}/crm-link`))
      .set(T())
      .send({ customerId: customer })
      .expect(201);
    await h
      .http()
      .post(api(`/me/crm-links/${proposed.body.id}/decision`))
      .set(keeper.auth)
      .send({ accept: true })
      .expect(200);

    const mine = await h
      .http()
      .get(api(`/me/shops/${linkId}/services`))
      .set(keeper.auth)
      .expect(200);
    const r = mine.body.requests.find((x: { id: string }) => x.id === requestId);
    expect(r.quotations[0]).toMatchObject({ id: quotationId, status: 'sent', total: 190000 });
    expect(r.quotations[0].lines).toHaveLength(2);

    await h
      .http()
      .post(api(`/me/service-quotations/${quotationId}/decision`))
      .set(other.auth)
      .send({ approve: true })
      .expect(404);
    const ok = await h
      .http()
      .post(api(`/me/service-quotations/${quotationId}/decision`))
      .set(keeper.auth)
      .send({ approve: true, note: 'Please come in the morning' })
      .expect(200);
    expect(ok.body.status).toBe('approved');
    const q = await h
      .http()
      .get(api(`/service-quotations/${quotationId}`))
      .set(T())
      .expect(200);
    expect(q.body).toMatchObject({ status: 'approved', approvalMethod: 'in_app' });
    expect(
      (
        await h
          .http()
          .get(api(`/service-requests/${requestId}`))
          .set(T())
          .expect(200)
      ).body.status,
    ).toBe('approved');

    // An app request lands as a request for the shop.
    const asked = await h
      .http()
      .post(api(`/me/shops/${linkId}/service-requests`))
      .set(keeper.auth)
      .send({ kind: 'equipment_repair', description: 'The heater stopped' })
      .expect(201);
    expect(asked.body.requests.some((x: { kind: string }) => x.kind === 'equipment_repair')).toBe(true);
    const listed = await h
      .http()
      .get(api('/service-requests'))
      .query({ customerId: customer })
      .set(T())
      .expect(200);
    expect(listed.body.items.find((x: { source: string }) => x.source === 'customer_app')).toBeTruthy();
  });

  it('schedules the approved quotation with a technician, once', async () => {
    const job = await schedule({ quotationId });
    jobId = job.body.id;
    expect(job.body).toMatchObject({
      status: 'scheduled',
      billing: 'quotation',
      customer: { id: customer, phone: '+63 917 555 0100' },
      aquarium: { id: aquarium, profile: { id: profileId } },
      technicians: [{ userId: tech.userId, lead: true }],
      warehouse: { id: van },
    });
    const again = await schedule({ quotationId }, 409);
    expect(again.body.error.code).toBe('invalid_status');
    // A cashier is not a technician.
    const bad = await schedule({ customerId: customer, technicianIds: [cashier.userId] }, 400);
    expect(bad.body.error.code).toBe('validation_failed');
    expect(
      (
        await h
          .http()
          .get(api(`/service-requests/${requestId}`))
          .set(T())
          .expect(200)
      ).body.status,
    ).toBe('scheduled');
  });

  it('gives the technician their jobs, ranges and van stock for offline work', async () => {
    const pack = await h.http().get(api('/technician/jobs')).set(T(tech)).expect(200);
    const job = pack.body.jobs.find((j: { id: string }) => j.id === jobId);
    expect(job.ranges).toEqual(expect.arrayContaining([{ parameter: 'temperature', min: 22, max: 28 }]));
    expect(pack.body.stock).toEqual([
      expect.objectContaining({ warehouseId: van, variantId: filter, onHand: 5 }),
    ]);
    const none = await h.http().get(api('/technician/jobs')).set(T(tech2)).expect(200);
    expect(none.body.jobs.find((j: { id: string }) => j.id === jobId)).toBeUndefined();
  });

  it('stores photos once per client id, re-encoded, only for an assigned technician', async () => {
    const id = randomUUID();
    const first = await photo(jobId, id);
    expect(first.status).toBe(201);
    const retry = await photo(jobId, id);
    expect(retry.body.id).toBe(first.body.id);
    expect((await photo(jobId, randomUUID(), tech2)).status).toBe(403);
  });

  it('syncs work: start, then completion with readings and materials, idempotently', async () => {
    const start = randomUUID();
    const started = await sync([{ clientUuid: start, jobId, startedAt: inDays(0), complete: false }]);
    expect(started.body.results[0]).toMatchObject({ status: 'applied' });

    const done = randomUUID();
    const record = {
      clientUuid: done,
      jobId,
      startedAt: inDays(0),
      completedAt: inDays(0.05),
      complete: true,
      summary: 'Cleaned glass and filter',
      tasks: ['glass_clean', 'filter_clean', 'water_test'],
      readings: [
        { parameter: 'temperature', value: 26.5, method: 'meter' },
        { parameter: 'ph', value: 8.1, method: 'liquid_kit' },
        { parameter: 'nitrate', value: 20, method: 'test_strip' },
      ],
      materials: [
        { clientUuid: randomUUID(), variantId: filter, quantity: 2 },
        { clientUuid: randomUUID(), variantId: food, quantity: 1, billable: false },
      ],
    };
    const res = await sync([record]);
    expect(res.body.results[0]).toMatchObject({ status: 'applied', issues: [{ kind: 'stock_shortfall' }] });
    shortfallIssue = res.body.results[0].issues[0].id;
    const dup = await sync([record]);
    expect(dup.body.results[0]).toMatchObject({ status: 'duplicate', issues: [{ id: shortfallIssue }] });

    const job = await h
      .http()
      .get(api(`/service-jobs/${jobId}`))
      .set(T())
      .expect(200);
    expect(job.body.status).toBe('completed');
    const reading = (p: string) => job.body.readings.find((r: { parameter: string }) => r.parameter === p);
    expect(reading('temperature')).toMatchObject({ evaluation: 'in_range', range: { min: 22, max: 28 } });
    expect(reading('ph').evaluation).toBe('high');
    expect(reading('nitrate')).toMatchObject({ evaluation: 'no_reference', range: null });
    const filterUse = job.body.materials.find((m: { variantId: string }) => m.variantId === filter);
    expect(filterUse).toMatchObject({ status: 'posted', cost: 8000 });
    expect(job.body.materials.find((m: { variantId: string }) => m.variantId === food).status).toBe(
      'shortfall',
    );
    expect(await onHand(filter, van)).toBe(3);
    expect(await journal('service_material', filterUse.id)).toEqual({
      cost_of_sales: 8000,
      inventory: -8000,
    });

    // The report and the bill: the quotation's lines plus billable materials at the shelf price.
    const report = await h
      .http()
      .get(api(`/service-reports/${jobId}`))
      .set(T())
      .expect(200);
    expect(report.body.report).toMatchObject({
      customer: 'Ana Reyes',
      technicians: [expect.any(String)],
      tasks: ['Glass cleaning', 'Filter cleaning', 'Water test'],
    });
    expect(report.body.photos).toHaveLength(1);
    billId = job.body.bill.id;
    const bill = await h
      .http()
      .get(api(`/service-bills/${billId}`))
      .set(T(cashier))
      .expect(200);
    expect(bill.body).toMatchObject({ status: 'open', total: 190000 + 50000 });
    expect(bill.body.lines.map((l: { unitPrice: number }) => l.unitPrice)).toEqual([150000, 20000, 25000]);
    expect(
      (
        await h
          .http()
          .get(api(`/service-requests/${requestId}`))
          .set(T())
          .expect(200)
      ).body.status,
    ).toBe('completed');

    // The customer reads the report in the app.
    const inbox = await h.http().get(api('/me/notifications')).set(keeper.auth).expect(200);
    const note = inbox.body.items.find((n: { kind: string }) => n.kind === 'service_report');
    const mine = await h
      .http()
      .get(api(`/me/service-reports/${note.data.reportId}`))
      .set(keeper.auth)
      .expect(200);
    expect(mine.body.report.job.number).toBe(job.body.number);
    await h
      .http()
      .get(api(`/me/service-reports/${note.data.reportId}`))
      .set(other.auth)
      .expect(404);
  });

  it('takes a short material from stock when the office resolves it', async () => {
    const short = await h
      .http()
      .post(api(`/service-sync-issues/${shortfallIssue}/resolve`))
      .set(T())
      .send({ action: 'post_from_stock' })
      .expect(409);
    expect(short.body.error.code).toBe('insufficient_stock');
    await stock(food, store, 3);
    const res = await h
      .http()
      .post(api(`/service-sync-issues/${shortfallIssue}/resolve`))
      .set(T())
      .send({ action: 'post_from_stock', warehouseId: store })
      .expect(200);
    expect(res.body).toMatchObject({
      status: 'resolved',
      resolution: 'posted_from_stock',
      material: { status: 'posted' },
    });
    expect(await onHand(food, store)).toBe(2);
    await h
      .http()
      .post(api(`/service-sync-issues/${shortfallIssue}/resolve`))
      .set(T())
      .send({ action: 'post_from_stock' })
      .expect(409);
  });

  it('charges the whole bill at the till for its customer; a void reopens it', async () => {
    const bill = (
      await h
        .http()
        .get(api(`/service-bills/${billId}`))
        .set(T(cashier))
        .expect(200)
    ).body;
    const lines = bill.lines.map((l: { id: string; quantity: number }) => ({
      serviceBillLineId: l.id,
      quantity: l.quantity,
    }));
    const sale = (body: Record<string, unknown>, status: number) =>
      h
        .http()
        .post(api('/sales'))
        .set(T(cashier))
        .set(key())
        .send({ terminalId: terminal, payments: [{ method: 'cash', amount: bill.total }], ...body })
        .expect(status);

    const wrongCustomer = await sale({ lines }, 422);
    expect(wrongCustomer.body.error.code).toBe('bill_mismatch');
    const partial = await sale({ customerId: customer, lines: lines.slice(0, 1) }, 422);
    expect(partial.body.error.code).toBe('bill_mismatch');

    const filterBefore = await onHand(filter, store);
    const sold = await sale({ customerId: customer, lines }, 201);
    expect(sold.body.total).toBe(bill.total);
    expect(await onHand(filter, store)).toBe(filterBefore); // materials left stock at the job
    const charged = await h
      .http()
      .get(api(`/service-bills/${billId}`))
      .set(T())
      .expect(200);
    expect(charged.body).toMatchObject({ status: 'charged', sale: { id: sold.body.id } });
    // Once charged it is not sold again.
    expect((await sale({ customerId: customer, lines }, 409)).body.error.code).toBe('invalid_status');

    await h
      .http()
      .post(api(`/sales/${sold.body.id}/void`))
      .set(T())
      .set(key())
      .send({ reason: 'Wrong payment' })
      .expect(200);
    expect(
      (
        await h
          .http()
          .get(api(`/service-bills/${billId}`))
          .set(T())
          .expect(200)
      ).body.status,
    ).toBe('open');
    await sale({ customerId: customer, lines }, 201);
  });
});

describe('offline conflicts', () => {
  it('keeps a record for a reassigned job as a conflict the office applies or discards', async () => {
    const job = (
      await schedule({
        customerId: customer,
        aquariumId: aquarium,
        kind: 'water_change',
        title: 'Water change',
      })
    ).body;
    expect(job.billing).toBe('materials');
    await h
      .http()
      .patch(api(`/service-jobs/${job.id}`))
      .set(T())
      .send({ technicianIds: [tech2.userId] })
      .expect(200);
    const record = {
      clientUuid: randomUUID(),
      jobId: job.id,
      startedAt: inDays(0),
      completedAt: inDays(0.02),
      complete: true,
      tasks: ['water_change'],
      readings: [{ parameter: 'temperature', value: 25, method: 'meter' }],
    };
    const res = await sync([record]);
    expect(res.body.results[0]).toMatchObject({ status: 'conflict', issues: [{ kind: 'job_changed' }] });
    expect(
      (
        await h
          .http()
          .get(api(`/service-jobs/${job.id}`))
          .set(T())
          .expect(200)
      ).body,
    ).toMatchObject({
      status: 'scheduled',
      openIssues: 1,
    });
    // The technician cannot resolve it.
    await h
      .http()
      .post(api(`/service-sync-issues/${res.body.results[0].issues[0].id}/resolve`))
      .set(T(tech))
      .send({ action: 'apply' })
      .expect(403);
    const applied = await h
      .http()
      .post(api(`/service-sync-issues/${res.body.results[0].issues[0].id}/resolve`))
      .set(T())
      .send({ action: 'apply' })
      .expect(200);
    expect(applied.body.resolution).toBe('applied');
    const after = (
      await h
        .http()
        .get(api(`/service-jobs/${job.id}`))
        .set(T())
        .expect(200)
    ).body;
    expect(after).toMatchObject({ status: 'completed', openIssues: 0, bill: null });
    expect(after.readings).toHaveLength(1);

    // A record for a cancelled job can only be discarded.
    const later = (await schedule({ customerId: customer, title: 'Spare visit' })).body;
    await h
      .http()
      .post(api(`/service-jobs/${later.id}/cancel`))
      .set(T())
      .send({ reason: 'Customer away' })
      .expect(200);
    const late = await sync([
      { clientUuid: randomUUID(), jobId: later.id, startedAt: inDays(0), complete: false },
    ]);
    const issue = late.body.results[0].issues[0].id;
    await h
      .http()
      .post(api(`/service-sync-issues/${issue}/resolve`))
      .set(T())
      .send({ action: 'apply' })
      .expect(409);
    await h
      .http()
      .post(api(`/service-sync-issues/${issue}/resolve`))
      .set(T())
      .send({ action: 'discard' })
      .expect(200);
  });

  it('rejects one bad record without undoing the others', async () => {
    const job = (await schedule({ customerId: customer, title: 'Glass polish' })).body;
    const res = await sync([
      { clientUuid: randomUUID(), jobId: randomUUID(), startedAt: inDays(0), complete: false },
      { clientUuid: randomUUID(), jobId: job.id, startedAt: inDays(0), complete: false },
    ]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(['rejected', 'applied']);
    expect(res.body.results[0].error.code).toBe('not_found');
  });
});

describe('contracts', () => {
  it('lets the worker create visits ahead and monthly bills, and pausing cancels unstarted visits', async () => {
    const body = {
      customerId: customer,
      aquariumId: aquarium,
      branchId: branch,
      warehouseId: van,
      title: 'Weekly upkeep',
      intervalDays: 7,
      visitTime: '09:30',
      technicianId: tech.userId,
      startsOn: dateIn(0),
      billing: 'monthly',
      monthlyFee: 300000,
      feeVariantId: fee,
    };
    const monthly = await h.http().post(api('/service-contracts')).set(T()).send(body).expect(201);
    expect(monthly.body).toMatchObject({ billing: 'monthly', nextBillOn: `${dateIn(0).slice(0, 7)}-01` });
    // The fee must be a service item.
    const bad = await h
      .http()
      .post(api('/service-contracts'))
      .set(T())
      .send({ ...body, feeVariantId: filter })
      .expect(400);
    expect(bad.body.error.code).toBe('validation_failed');

    // The worker runs without a user; a user context is refused.
    const n = await h.owner.db.execute<{ n: number }>(sql`select app_service_contracts_run(50) as n`);
    expect(Number(n[0]!.n)).toBeGreaterThanOrEqual(3);
    const c = (
      await h
        .http()
        .get(api(`/service-contracts/${monthly.body.id}`))
        .set(T())
        .expect(200)
    ).body;
    expect(c.upcoming.length).toBeGreaterThanOrEqual(2);
    expect(c.scheduledThrough).toBe(dateIn(14));
    const bills = await h
      .http()
      .get(api('/service-bills'))
      .query({ customerId: customer, status: 'open' })
      .set(T())
      .expect(200);
    const feeBill = bills.body.items.find(
      (b: { contract: { id: string } | null }) => b.contract?.id === monthly.body.id,
    );
    expect(feeBill).toMatchObject({ total: 300000, contract: { period: `${dateIn(0).slice(0, 7)}-01` } });
    // Running again creates nothing new.
    await h.owner.db.execute(sql`select app_service_contracts_run(50)`);
    const again = (
      await h
        .http()
        .get(api(`/service-contracts/${monthly.body.id}`))
        .set(T())
        .expect(200)
    ).body;
    expect(again.upcoming.length).toBe(c.upcoming.length);
    const pack = await h.http().get(api('/technician/jobs')).set(T(tech)).expect(200);
    expect(
      pack.body.jobs.some((j: { contract: { id: string } | null }) => j.contract?.id === monthly.body.id),
    ).toBe(true);

    const paused = await h
      .http()
      .patch(api(`/service-contracts/${monthly.body.id}`))
      .set(T())
      .send({ status: 'paused' })
      .expect(200);
    expect(paused.body).toMatchObject({ status: 'paused', upcoming: [] });
  });
});
