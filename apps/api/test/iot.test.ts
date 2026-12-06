import { randomUUID } from 'node:crypto';
import { createDatabase, type DatabaseHandle, withAnonymous, withTenant } from '@abos/database';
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
 * Milestone 12a, aquarium devices: registration and credentials, HTTP telemetry with the shared
 * validation, calibration offsets, the tank a reading belongs to, confirmed alerts (consecutive
 * readings, a second sensor, a person's test), clearing and resolving, "no data" freshness, sensor
 * limits and leaks, charts, the plan feature and device limit, and tenant isolation.
 */
let h: Harness;
/** The application role, as the API and the gateway connect. */
let appDb: DatabaseHandle;
let owner: SignedIn;
let cashier: SignedIn;
let tech: SignedIn;
let tenant: string;
let store: string;
let tankA: string; // cichlids: temperature 24–28 from species knowledge
let tankB: string; // two sensors
let tankC: string; // override ranges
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
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

interface Issued {
  id: string;
  secret: string;
}

async function device(body: Record<string, unknown> = {}): Promise<Issued> {
  const created = await h
    .http()
    .post(api('/devices'))
    .set(T())
    .send({ name: `Probe ${letters()}`, kind: 'sensor_node', ...body })
    .expect(201);
  const cred = await h
    .http()
    .post(api(`/devices/${created.body.id}/credentials`))
    .set(T())
    .expect(201);
  // Placed an hour ago, so test readings stamped a few seconds back belong to the tank whatever the
  // difference between this machine's clock and the database's.
  await h.owner.db.execute(sql`
    update device_assignments set from_at = from_at - interval '1 hour' where device_id = ${created.body.id}`);
  return { id: created.body.id, secret: cred.body.secret };
}

function send(d: Issued, body: unknown, secret = d.secret) {
  return h
    .http()
    .post(api(`/devices/${d.id}/telemetry`))
    .set('Authorization', `Basic ${Buffer.from(`${d.id}:${secret}`).toString('base64')}`)
    .send(body as object);
}

async function reading(d: Issued, values: Record<string, number>, at = new Date().toISOString()) {
  const res = await send(d, { values, at }).expect(200);
  return res.body as { accepted: number; rejected: { metric: string; reason: string }[] };
}

/** Readings stamped just before now and always later than the last one, so each is the device's newest. */
let lastStamp = 0;
async function readings(d: Issued, metric: string, list: number[]) {
  for (const v of list) {
    lastStamp = Math.max(Date.now() - 2000, lastStamp + 50);
    await reading(d, { [metric]: v }, new Date(lastStamp).toISOString());
  }
}

async function alerts(q = '') {
  return (
    await h
      .http()
      .get(api(`/device-alerts${q}`))
      .set(T())
      .expect(200)
  ).body.items as {
    id: string;
    kind: string;
    status: string;
    metric: string | null;
    direction: string | null;
    confirmation: string;
    readings: number;
    clearedAt: string | null;
    rangeMin: number | null;
    rangeMax: number | null;
    lastValue: number | null;
    unverifiedSensor: boolean;
    tank: { id: string } | null;
    device: { id: string } | null;
  }[];
}

async function publishSpecies(curator: SignedIn, sourceId: string, body: Record<string, unknown>) {
  const facts = ['water_type', ...['temperature', 'ph'].filter((f) => f in body)];
  const created = await h
    .http()
    .post(api('/platform/species'))
    .set(curator.auth)
    .send({
      scientificName: `Iottest ${letters()}`,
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

let listingN = 0;
async function stock(tankId: string, speciesId: string) {
  listingN += 1;
  const listing = (
    await h
      .http()
      .post(api('/livestock/listings'))
      .set(T())
      .send({ code: `IOT-${listingN}`, name: `Iot fish ${listingN}`, price: 10000, speciesId })
      .expect(201)
  ).body.id as string;
  await h
    .http()
    .post(api('/livestock/batches'))
    .set({ ...T(), ...key() })
    .send({ listingId: listing, warehouseId: store, tankId, quantity: 5, totalCost: 5000 })
    .expect(201);
}

beforeAll(async () => {
  h = await startHarness();
  appDb = createDatabase(process.env.TEST_DATABASE_URL!, { max: 2 });
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Sensor Shop');
  await setPlan(h, tenant, 'business');
  store = (await h.http().get(api('/warehouses')).set(T()).expect(200)).body.items[0].id;
  cashier = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    allBranches: true,
  });
  tech = await addMember(h, owner, tenant, {
    roleIds: [await roleIdByKey(h, owner, tenant, 'technician')],
    allBranches: true,
  });
  const tank = async (code: string) =>
    (
      await h
        .http()
        .post(api('/tanks'))
        .set(T())
        .send({ code, name: code, warehouseId: store, waterType: 'freshwater' })
        .expect(201)
    ).body.id as string;
  tankA = await tank('IOT-A');
  tankB = await tank('IOT-B');
  tankC = await tank('IOT-C');
  const curator = await platformStaff(h, 'knowledge');
  const sourceId = (
    await h
      .http()
      .post(api('/platform/knowledge-sources'))
      .set(curator.auth)
      .send({ title: `Sensor handbook ${letters()}`, url: 'https://example.test/sensors' })
      .expect(201)
  ).body.id as string;
  const cichlid = await publishSpecies(curator, sourceId, {
    temperature: { min: 24, max: 28 },
    ph: { min: 7.5, max: 8.5 },
  });
  await stock(tankA, cichlid);
  await stock(tankB, cichlid);
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other Sensors');
});
afterAll(async () => {
  await appDb.close();
  await h.close();
});

describe('devices and credentials', () => {
  it('registers a device, shows a secret once, and keeps it out of every read', async () => {
    const created = await h
      .http()
      .post(api('/devices'))
      .set(T())
      .send({ name: 'Display probe', kind: 'sensor_node', transport: 'http', tankId: tankA })
      .expect(201);
    expect(created.body).toMatchObject({
      status: 'active',
      transport: 'http',
      tank: { id: tankA, code: 'IOT-A' },
      credential: null,
      stale: false,
    });
    expect(created.body.connection.telemetryTopic).toBe(
      `abos/${tenant}/devices/${created.body.id}/telemetry`,
    );
    const issued = await h
      .http()
      .post(api(`/devices/${created.body.id}/credentials`))
      .set(T())
      .expect(201);
    expect(issued.body.username).toBe(created.body.id);
    expect(issued.body.secret.length).toBeGreaterThan(30);
    expect(issued.body.credential.hint).toBe(issued.body.secret.slice(-4));
    const read = await h
      .http()
      .get(api(`/devices/${created.body.id}`))
      .set(T())
      .expect(200);
    expect(JSON.stringify(read.body)).not.toContain(issued.body.secret);
    // The application role cannot read the hash either.
    await expect(
      withTenant(appDb.db, { userId: owner.userId, tenantId: tenant }, (tx) =>
        tx.execute(sql`select secret_hash from device_credentials`),
      ),
    ).rejects.toThrow();
    const audit = await h.owner.db.execute<{ action: string }>(sql`
      select action from audit_logs where tenant_id = ${tenant} and entity_id = ${created.body.id} order by id`);
    expect(audit.map((a) => a.action)).toEqual([
      'device.registered',
      'device.placed',
      'device.credential_issued',
    ]);
  });

  it('lets only people with iot.manage register devices; others with iot.read can look', async () => {
    await h
      .http()
      .post(api('/devices'))
      .set(T(cashier))
      .send({ name: 'Nope', kind: 'wifi_sensor' })
      .expect(403);
    await h.http().get(api('/devices')).set(T(cashier)).expect(403);
    const list = await h.http().get(api('/devices')).set(T(tech)).expect(200);
    expect(list.body.items.length).toBeGreaterThan(0);
    await h.http().post(api('/devices')).set(T(tech)).send({ name: 'Nope', kind: 'wifi_sensor' }).expect(403);
  });

  it('accepts HTTP telemetry only with the device id and its current secret', async () => {
    const d = await device({ tankId: tankC });
    await send(d, { values: { temperature: 25 } }, 'x'.repeat(43)).expect(401);
    await h
      .http()
      .post(api(`/devices/${d.id}/telemetry`))
      .set('Authorization', `Basic ${Buffer.from(`${randomUUID()}:${d.secret}`).toString('base64')}`)
      .send({ values: { temperature: 25 } })
      .expect(401);
    await h
      .http()
      .post(api(`/devices/${d.id}/telemetry`))
      .send({ values: { temperature: 25 } })
      .expect(401);
    expect((await reading(d, { temperature: 25 })).accepted).toBe(1);
    // Rotating revokes the old secret.
    const rotated = await h
      .http()
      .post(api(`/devices/${d.id}/credentials`))
      .set(T())
      .expect(201);
    await send(d, { values: { temperature: 25 } }).expect(401);
    await send(d, { values: { temperature: 25.1 } }, rotated.body.secret).expect(200);
    await h
      .http()
      .post(api(`/devices/${d.id}/credentials/revoke`))
      .set(T())
      .expect(201);
    await send(d, { values: { temperature: 25.1 } }, rotated.body.secret).expect(401);
  });

  it('converts units and refuses impossible values, a clock ahead, unknown metrics and repeats', async () => {
    const d = await device({ tankId: tankC });
    const now = Date.now();
    const res = await send(d, {
      readings: [
        { metric: 'temperature', value: 77, unit: '°F', at: new Date(now - 5000).toISOString() },
        { metric: 'conductivity', value: 1.2, unit: 'mS/cm', at: new Date(now - 5000).toISOString() },
        { metric: 'ph', value: 19 },
        { metric: 'temperature', value: 25, at: new Date(now + 10 * 60_000).toISOString() },
        { metric: 'temperature', value: 25, at: new Date(now - 80 * 3600_000).toISOString() },
        { metric: 'ozone', value: 1 },
        { metric: 'temperature', value: 25, unit: 'furlongs' },
        { metric: 'temperature', value: 25.1, at: new Date(now - 5000).toISOString() },
      ],
    }).expect(200);
    expect(res.body.accepted).toBe(2);
    expect(res.body.rejected).toEqual([
      { metric: 'ph', reason: 'out_of_physical_range' },
      { metric: 'temperature', reason: 'clock_skew' },
      { metric: 'temperature', reason: 'too_old' },
      { metric: 'ozone', reason: 'unknown_metric' },
      { metric: 'temperature', reason: 'unknown_unit' },
      { metric: 'temperature', reason: 'duplicate' },
    ]);
    const stored = await h.owner.db.execute<{ metric: string; value: string; raw_unit: string }>(sql`
      select metric, value, raw_unit from device_telemetry where device_id = ${d.id} order by metric`);
    expect(stored.map((s) => [s.metric, Number(s.value), s.raw_unit])).toEqual([
      ['conductivity', 1200, 'mS/cm'],
      ['temperature', 25, '°F'],
    ]);
    // A repeat of a stored reading is ignored, not stored twice.
    const again = await send(d, {
      readings: [{ metric: 'temperature', value: 77, unit: '°F', at: new Date(now - 5000).toISOString() }],
    }).expect(200);
    expect(again.body.accepted).toBe(0);
    const view = await h
      .http()
      .get(api(`/devices/${d.id}`))
      .set(T())
      .expect(200);
    expect(view.body.lastFault).toMatchObject({ reason: 'out_of_physical_range', metric: 'ph' });
    await send(d, { values: {} }).expect(400);
  });
});

describe('alerts', () => {
  it('never alerts on one reading; three in a row open an alert and email the owner', async () => {
    const d = await device({ tankId: tankA });
    await readings(d, 'temperature', [29]);
    expect((await alerts(`?tankId=${tankA}`)).length).toBe(0);
    await readings(d, 'temperature', [29.5]);
    expect((await alerts(`?tankId=${tankA}`)).length).toBe(0);
    await readings(d, 'temperature', [30]);
    const [a] = await alerts(`?tankId=${tankA}`);
    expect(a).toMatchObject({
      kind: 'threshold',
      status: 'open',
      metric: 'temperature',
      direction: 'high',
      confirmation: 'consecutive',
      readings: 3,
      rangeMin: 24,
      rangeMax: 28,
      lastValue: 30,
      unverifiedSensor: true,
      device: { id: d.id },
    });
    const events = await h.owner.db.execute<{ payload: Record<string, unknown> }>(sql`
      select payload from outbox_events where tenant_id = ${tenant} and type = 'device_alert.opened'
        and payload->>'alertId' = ${a!.id}`);
    expect(events.map((e) => e.payload.email)).toEqual([owner.email]);
    expect(events[0]!.payload).toMatchObject({ tankCode: 'IOT-A', metric: 'temperature', direction: 'high' });
    const audit = await h.owner.db.execute(sql`
      select 1 from audit_logs where tenant_id = ${tenant} and action = 'device_alert.opened' and entity_id = ${a!.id}`);
    expect(audit.length).toBe(1);

    // More readings join the open alert; back in range three times clears it, but a person resolves it.
    await readings(d, 'temperature', [31]);
    expect((await alerts(`?tankId=${tankA}`))[0]).toMatchObject({ id: a!.id, readings: 4, lastValue: 31 });
    await readings(d, 'temperature', [26, 26.2]);
    expect((await alerts(`?tankId=${tankA}`))[0]!.clearedAt).toBeNull();
    await readings(d, 'temperature', [26.1]);
    const cleared = (await alerts(`?tankId=${tankA}`))[0]!;
    expect(cleared.clearedAt).not.toBeNull();
    expect(cleared.status).toBe('open');

    await h
      .http()
      .post(api(`/device-alerts/${a!.id}/acknowledge`))
      .set(T(tech))
      .expect(403);
    await h
      .http()
      .post(api(`/device-alerts/${a!.id}/acknowledge`))
      .set(T())
      .expect(201);
    await h
      .http()
      .post(api(`/device-alerts/${a!.id}/resolve`))
      .set(T())
      .send({ note: '' })
      .expect(400);
    const resolved = await h
      .http()
      .post(api(`/device-alerts/${a!.id}/resolve`))
      .set(T())
      .send({ note: 'Heater thermostat stuck; replaced the heater.' })
      .expect(201);
    expect(resolved.body).toMatchObject({
      status: 'resolved',
      resolutionNote: 'Heater thermostat stuck; replaced the heater.',
    });
    await h
      .http()
      .post(api(`/device-alerts/${a!.id}/acknowledge`))
      .set(T())
      .expect(409);

    // A new breach after resolving opens a new alert.
    await readings(d, 'temperature', [22, 22, 22]);
    const active = await alerts(`?tankId=${tankA}&status=active`);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ direction: 'low', confirmation: 'consecutive' });
  });

  it('confirms a breach with a second sensor on the same tank', async () => {
    const d1 = await device({ tankId: tankB });
    const d2 = await device({ tankId: tankB });
    await readings(d1, 'ph', [7]);
    expect((await alerts(`?tankId=${tankB}`)).length).toBe(0);
    await readings(d2, 'ph', [6.9]);
    const [a] = await alerts(`?tankId=${tankB}`);
    expect(a).toMatchObject({ metric: 'ph', direction: 'low', confirmation: 'second_sensor', readings: 1 });
    expect(a!.device!.id).toBe(d2.id);
  });

  it("confirms a breach with a person's water test", async () => {
    const d = await device({ tankId: tankB });
    await h
      .http()
      .post(api(`/tanks/${tankB}/water-tests`))
      .set(T())
      .send({ method: 'liquid_kit', values: [{ parameter: 'temperature', value: 30 }] })
      .expect(201);
    await readings(d, 'temperature', [30.2]);
    const a = (await alerts(`?tankId=${tankB}`)).find((x) => x.metric === 'temperature');
    expect(a).toMatchObject({ direction: 'high', confirmation: 'manual_test' });
  });

  it('judges level, flow and pump power against the shop’s limits, and leaks as 1', async () => {
    const d = await device({ tankId: tankC, kind: 'controller' });
    await h
      .http()
      .put(api(`/tanks/${tankC}/sensor-limits`))
      .set(T())
      .send({ limits: [{ metric: 'temperature', min: 1, max: 2 }] })
      .expect(400);
    const set = await h
      .http()
      .put(api(`/tanks/${tankC}/sensor-limits`))
      .set(T())
      .send({ limits: [{ metric: 'water_level', min: 80, max: null }] })
      .expect(200);
    expect(set.body.limits).toEqual([{ metric: 'water_level', min: 80, max: null }]);
    await readings(d, 'water_level', [70, 70, 69]);
    await readings(d, 'leak', [0, 1, 1]);
    expect((await alerts(`?tankId=${tankC}`)).length).toBe(1);
    await readings(d, 'leak', [1]);
    const list = await alerts(`?tankId=${tankC}`);
    expect(list.map((a) => [a.kind, a.metric, a.direction]).sort()).toEqual([
      ['leak', 'leak', 'high'],
      ['threshold', 'water_level', 'low'],
    ]);
    // Without a limit, flow has no reference and never alerts.
    await readings(d, 'flow', [0, 0, 0]);
    expect((await alerts(`?tankId=${tankC}`)).length).toBe(2);
  });

  it('opens "no data" when a device on a tank goes quiet, and clears it when data resumes', async () => {
    const d = await device({ tankId: tankC, staleAfterMinutes: 5 });
    const run = () =>
      withAnonymous(appDb.db, async (tx) => {
        const rows = await tx.execute<{ n: number }>(sql`select app_iot_freshness(500) as n`);
        return rows[0]!.n;
      });
    await run();
    expect((await alerts(`?deviceId=${d.id}`)).length).toBe(0);
    await h.owner.db.execute(sql`
      update devices set assigned_at = now() - interval '10 minutes' where id = ${d.id}`);
    const view = await h
      .http()
      .get(api(`/devices/${d.id}`))
      .set(T())
      .expect(200);
    expect(view.body.stale).toBe(true);
    expect(await run()).toBeGreaterThan(0);
    const [a] = await alerts(`?deviceId=${d.id}`);
    expect(a).toMatchObject({ kind: 'no_data', confirmation: 'freshness', metric: null, clearedAt: null });
    await run();
    expect(await alerts(`?deviceId=${d.id}`)).toHaveLength(1);
    await reading(d, { temperature: 25 });
    expect((await alerts(`?deviceId=${d.id}`))[0]!.clearedAt).not.toBeNull();
    // Quiet again: the same alert opens again rather than a second one.
    await h.owner.db.execute(sql`
      update devices set assigned_at = now() - interval '10 minutes', last_reading_at = now() - interval '10 minutes'
      where id = ${d.id}`);
    await run();
    const again = await alerts(`?deviceId=${d.id}`);
    expect(again).toHaveLength(1);
    expect(again[0]!.clearedAt).toBeNull();
  });

  it('runs the ingest and freshness functions only without a user', async () => {
    await expect(
      withTenant(appDb.db, { userId: owner.userId, tenantId: tenant }, (tx) =>
        tx.execute(sql`select app_iot_freshness(10)`),
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(appDb.db, { userId: owner.userId, tenantId: tenant }, (tx) =>
        tx.execute(sql`select app_device_ingest(${randomUUID()}::uuid, '[]'::jsonb)`),
      ),
    ).rejects.toThrow();
  });
});

describe('calibration and placement', () => {
  it('adds the latest calibration offset to later readings and marks overdue sensors unverified', async () => {
    const d = await device({ tankId: tankC });
    await reading(d, { ph: 7 }, minutesAgo(30));
    await h
      .http()
      .post(api(`/devices/${d.id}/calibrations`))
      .set(T(cashier))
      .send({ metric: 'ph', referenceValue: 7, measuredValue: 6.8 })
      .expect(403);
    await h
      .http()
      .post(api(`/devices/${d.id}/calibrations`))
      .set(T(tech))
      .send({ metric: 'ph', referenceValue: 7, measuredValue: 2 })
      .expect(400);
    const cal = await h
      .http()
      .post(api(`/devices/${d.id}/calibrations`))
      .set(T(tech))
      .send({
        metric: 'ph',
        referenceValue: 7,
        measuredValue: 6.8,
        calibratedAt: minutesAgo(20),
        dueOn: '2099-01-01',
      })
      .expect(201);
    expect(cal.body).toMatchObject({ metric: 'ph', offset: 0.2, overdue: false });
    await reading(d, { ph: 7.1 }, minutesAgo(10));
    let rows = await h.owner.db.execute<{ value: string; offset: string; verified: boolean }>(sql`
      select value, calibration_offset as offset, verified from device_telemetry
      where device_id = ${d.id} and metric = 'ph' order by measured_at`);
    expect(rows.map((r) => [Number(r.value), Number(r.offset), r.verified])).toEqual([
      [7, 0, false],
      [7.3, 0.2, true],
    ]);
    await h
      .http()
      .post(api(`/devices/${d.id}/calibrations`))
      .set(T(tech))
      .send({
        metric: 'ph',
        referenceValue: 7,
        measuredValue: 7,
        calibratedAt: minutesAgo(5),
        dueOn: '2020-01-01',
      })
      .expect(201);
    await reading(d, { ph: 7.1 });
    rows = await h.owner.db.execute(sql`
      select value, calibration_offset as offset, verified from device_telemetry
      where device_id = ${d.id} and metric = 'ph' order by measured_at desc limit 1`);
    expect([Number(rows[0]!.value), rows[0]!.verified]).toEqual([7.1, false]);
    const view = await h
      .http()
      .get(api(`/devices/${d.id}`))
      .set(T())
      .expect(200);
    expect(view.body.calibrations).toMatchObject([{ metric: 'ph', offset: 0, overdue: true }]);
    await expect(
      h.owner.db.execute(sql`delete from device_calibrations where device_id = ${d.id}`),
    ).rejects.toThrow();
  });

  it('files a buffered reading under the tank the device was on then', async () => {
    const d = await device();
    await reading(d, { temperature: 25 }, minutesAgo(60));
    await h
      .http()
      .put(api(`/devices/${d.id}/tank`))
      .set(T())
      .send({ tankId: tankA })
      .expect(200);
    await reading(d, { temperature: 25.5 }, new Date(Date.now() + 5000).toISOString());
    const rows = await h.owner.db.execute<{ tank_id: string | null; evaluation: string }>(sql`
      select tank_id, evaluation from device_telemetry where device_id = ${d.id} order by measured_at`);
    expect(rows).toEqual([
      { tank_id: null, evaluation: 'no_reference' },
      { tank_id: tankA, evaluation: 'in_range' },
    ]);
    const moved = await h
      .http()
      .put(api(`/devices/${d.id}/tank`))
      .set(T())
      .send({ tankId: tankC })
      .expect(200);
    expect(
      moved.body.assignments.map((a: { tank: { code: string }; to: string | null }) => [
        a.tank.code,
        a.to === null,
      ]),
    ).toEqual([
      ['IOT-C', true],
      ['IOT-A', false],
    ]);
  });

  it('retires a device: off its tank, credential revoked, never signs in again', async () => {
    const d = await device({ tankId: tankC });
    const retired = await h
      .http()
      .patch(api(`/devices/${d.id}`))
      .set(T())
      .send({ status: 'retired' })
      .expect(200);
    expect(retired.body).toMatchObject({ status: 'retired', tank: null, credential: null });
    await send(d, { values: { temperature: 25 } }).expect(401);
    await h
      .http()
      .patch(api(`/devices/${d.id}`))
      .set(T())
      .send({ status: 'active' })
      .expect(409);
    await h
      .http()
      .post(api(`/devices/${d.id}/credentials`))
      .set(T())
      .expect(409);
  });

  it('a disabled device cannot send until enabled again', async () => {
    const d = await device({ tankId: tankC });
    await h
      .http()
      .patch(api(`/devices/${d.id}`))
      .set(T())
      .send({ status: 'disabled' })
      .expect(200);
    await send(d, { values: { temperature: 25 } }).expect(401);
    await h
      .http()
      .patch(api(`/devices/${d.id}`))
      .set(T())
      .send({ status: 'active' })
      .expect(200);
    await send(d, { values: { temperature: 25 } }).expect(200);
  });
});

describe('readings and ranges', () => {
  it('gives the tank sensor panel, raw and hourly series with the range band', async () => {
    const d = await device({ tankId: tankA });
    await readings(d, 'temperature', [25, 25.4, 25.8]);
    const panel = await h
      .http()
      .get(api(`/tanks/${tankA}/sensors`))
      .set(T())
      .expect(200);
    const mine = panel.body.devices.find((x: { id: string }) => x.id === d.id);
    expect(mine.latest).toEqual([
      expect.objectContaining({
        metric: 'temperature',
        value: 25.8,
        unit: '°C',
        evaluation: 'in_range',
        rangeMin: 24,
        rangeMax: 28,
      }),
    ]);
    const raw = await h
      .http()
      .get(api(`/devices/${d.id}/telemetry?metric=temperature&from=${encodeURIComponent(minutesAgo(10))}`))
      .set(T())
      .expect(200);
    expect(raw.body).toMatchObject({ resolution: 'raw', unit: '°C', range: { min: 24, max: 28 } });
    expect(raw.body.points.map((p: { avg: number }) => p.avg)).toEqual([25, 25.4, 25.8]);
    const hourly = await h
      .http()
      .get(
        api(
          `/devices/${d.id}/telemetry?metric=temperature&resolution=hour&from=${encodeURIComponent(minutesAgo(120))}`,
        ),
      )
      .set(T())
      .expect(200);
    const total = hourly.body.points.reduce((s: number, p: { count: number }) => s + p.count, 0);
    expect(total).toBe(3);
    expect(Math.min(...hourly.body.points.map((p: { min: number }) => p.min))).toBe(25);
    const daily = await h
      .http()
      .get(
        api(
          `/devices/${d.id}/telemetry?metric=temperature&resolution=day&from=${encodeURIComponent(minutesAgo(3 * 1440))}`,
        ),
      )
      .set(T())
      .expect(200);
    expect(daily.body.points.reduce((s: number, p: { count: number }) => s + p.count, 0)).toBe(3);
    const status = await h
      .http()
      .get(api(`/devices/${d.id}/status`))
      .set(T())
      .expect(200);
    expect(status.body).toMatchObject({ status: 'active', online: true, stale: false });
  });

  it('judges device readings with the same effective range as water tests', async () => {
    const view = async (tankId: string) =>
      (
        await h
          .http()
          .get(api(`/tanks/${tankId}/water`))
          .set(T())
          .expect(200)
      ).body.parameters as {
        parameter: string;
        range: { min: number; max: number } | null;
      }[];
    await h
      .http()
      .put(api(`/tanks/${tankC}/water-ranges`))
      .set(T())
      .send({ overrides: [{ parameter: 'nitrate', min: 0, max: 20, note: null }] })
      .expect(200);
    for (const tankId of [tankA, tankC]) {
      const ts = await view(tankId);
      for (const p of ts) {
        const rows = await h.owner.db.execute<{ range_min: string | null; range_max: string | null }>(sql`
          select range_min, range_max from app_tank_water_range(${tenant}::uuid, ${tankId}::uuid, ${p.parameter})`);
        const fromSql =
          rows[0]!.range_min === null
            ? null
            : { min: Number(rows[0]!.range_min), max: Number(rows[0]!.range_max) };
        expect([tankId, p.parameter, fromSql]).toEqual([tankId, p.parameter, p.range]);
      }
    }
  });
});

describe('plans, limits and isolation', () => {
  it('needs the iot plan feature and counts devices against the plan limit', async () => {
    const shop = await signUp(h, 'pro');
    const proTenant = await createTenant(h, shop, 'Pro Shop');
    await setPlan(h, proTenant, 'professional');
    const res = await h.http().get(api('/devices')).set(asTenant(shop, proTenant)).expect(403);
    expect(res.body.error.code).toBe('feature_not_in_plan');
    await setPlan(h, proTenant, 'business');
    await h.owner.db.execute(sql`
      insert into tenant_entitlement_overrides (tenant_id, key, limit_value, note)
      values (${proTenant}, 'devices', 1, 'test')`);
    const first = await h
      .http()
      .post(api('/devices'))
      .set(asTenant(shop, proTenant))
      .send({ name: 'One', kind: 'wifi_sensor' })
      .expect(201);
    const second = await h
      .http()
      .post(api('/devices'))
      .set(asTenant(shop, proTenant))
      .send({ name: 'Two', kind: 'wifi_sensor' })
      .expect(409);
    expect(second.body.error.code).toBe('plan_limit_reached');
    await h
      .http()
      .patch(api(`/devices/${first.body.id}`))
      .set(asTenant(shop, proTenant))
      .send({ status: 'retired' })
      .expect(200);
    await h
      .http()
      .post(api('/devices'))
      .set(asTenant(shop, proTenant))
      .send({ name: 'Two', kind: 'wifi_sensor' })
      .expect(201);
  });

  it('a device of a business without the feature is refused', async () => {
    const d = await device({ tankId: tankC });
    await setPlan(h, tenant, 'professional');
    try {
      await send(d, { values: { temperature: 25 } }).expect(401);
    } finally {
      await setPlan(h, tenant, 'business');
    }
    await send(d, { values: { temperature: 25 } }).expect(200);
  });

  it('keeps devices, readings and alerts inside their business', async () => {
    const d = await device({ tankId: tankA });
    await h
      .http()
      .get(api(`/devices/${d.id}`))
      .set(asTenant(other, otherTenant))
      .expect(404);
    await h
      .http()
      .get(api(`/devices/${d.id}/telemetry?metric=temperature`))
      .set(asTenant(other, otherTenant))
      .expect(404);
    expect(
      (await h.http().get(api('/device-alerts')).set(asTenant(other, otherTenant)).expect(200)).body.items,
    ).toEqual([]);
    const leak = await withTenant(appDb.db, { userId: other.userId, tenantId: otherTenant }, (tx) =>
      tx.execute(sql`select count(*)::int as n from device_telemetry`),
    );
    expect(leak[0]!.n).toBe(0);
    await h
      .http()
      .put(api(`/devices/${d.id}/tank`))
      .set(asTenant(other, otherTenant))
      .send({ tankId: null })
      .expect(404);
  });

  it('saves the confirmation settings', async () => {
    expect((await h.http().get(api('/iot/settings')).set(T()).expect(200)).body).toEqual({
      confirmReadings: 3,
      secondSensorMinutes: 15,
      manualTestMinutes: 120,
    });
    await h.http().put(api('/iot/settings')).set(T(tech)).send({ confirmReadings: 2 }).expect(403);
    await h.http().put(api('/iot/settings')).set(T()).send({ confirmReadings: 1 }).expect(400);
    const saved = await h.http().put(api('/iot/settings')).set(T()).send({ confirmReadings: 2 }).expect(200);
    expect(saved.body.confirmReadings).toBe(2);
    await h
      .http()
      .put(api(`/tanks/${tankC}/water-ranges`))
      .set(T())
      .send({ overrides: [{ parameter: 'temperature', min: 20, max: 30, note: null }] })
      .expect(200);
    const d = await device({ tankId: tankC });
    await readings(d, 'temperature', [40, 41]);
    expect((await alerts(`?deviceId=${d.id}`))[0]).toMatchObject({
      confirmation: 'consecutive',
      readings: 2,
    });
    await h.http().put(api('/iot/settings')).set(T()).send({ confirmReadings: 3 }).expect(200);
  });
});
