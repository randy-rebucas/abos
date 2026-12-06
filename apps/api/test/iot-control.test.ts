import { randomUUID } from 'node:crypto';
import { COMMAND_ACK_SECONDS } from '@abos/contracts';
import { createDatabase, type DatabaseHandle, withAnonymous } from '@abos/database';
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

/**
 * Milestone 12b, equipment control (ADR-042): outputs and their safety limits, commands that need a
 * permission and an idempotency key and wait for the device's answer, manual overrides, the newest
 * command replacing an unsent one, HTTP delivery and acknowledgment, expiry, schedules as versioned
 * configuration, the leak rule (pumps off only, on a confirmed leak) and its failure notice, firmware
 * approval, and tenant isolation.
 */
let h: Harness;
let appDb: DatabaseHandle;
let owner: SignedIn;
let cashier: SignedIn;
let tech: SignedIn;
let tenant: string;
let store: string;
let tank: string;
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

interface Issued {
  id: string;
  secret: string;
}
interface Output {
  id: string;
  key: string;
  kind: string;
  state: { on: boolean | null; brightness: number | null; override: boolean } | null;
  portionsToday: number | null;
  scheduledPortions: number | null;
}

async function controller(body: Record<string, unknown> = {}): Promise<Issued> {
  const created = await h
    .http()
    .post(api('/devices'))
    .set(T())
    .send({ name: `Controller ${letters()}`, kind: 'controller', transport: 'http', ...body })
    .expect(201);
  const cred = await h
    .http()
    .post(api(`/devices/${created.body.id}/credentials`))
    .set(T())
    .expect(201);
  await h.owner.db.execute(sql`
    update device_assignments set from_at = from_at - interval '1 hour' where device_id = ${created.body.id}`);
  return { id: created.body.id, secret: cred.body.secret };
}

async function output(d: Issued, body: Record<string, unknown>): Promise<Output> {
  return (
    await h
      .http()
      .post(api(`/devices/${d.id}/outputs`))
      .set(T())
      .send(body)
      .expect(201)
  ).body;
}

const basic = (d: Issued) => `Basic ${Buffer.from(`${d.id}:${d.secret}`).toString('base64')}`;

function command(d: Issued, body: Record<string, unknown>, u: SignedIn = owner) {
  return h
    .http()
    .post(api(`/devices/${d.id}/commands`))
    .set({ ...T(u), ...key() })
    .send(body);
}

async function take(d: Issued) {
  return (
    await h
      .http()
      .get(api(`/devices/${d.id}/commands/pending`))
      .set('Authorization', basic(d))
      .expect(200)
  ).body.items as { id: string; kind: string; output: string | null; params: Record<string, unknown> }[];
}

async function ack(d: Issued, id: string, body: Record<string, unknown>) {
  return (
    await h
      .http()
      .post(api(`/devices/${d.id}/commands/${id}/ack`))
      .set('Authorization', basic(d))
      .send(body)
      .expect(200)
  ).body.status as string;
}

async function status(d: Issued, body: Record<string, unknown>) {
  await h
    .http()
    .post(api(`/devices/${d.id}/status`))
    .set('Authorization', basic(d))
    .send(body)
    .expect(200);
}

async function outputsOf(d: Issued): Promise<Output[]> {
  return (
    await h
      .http()
      .get(api(`/devices/${d.id}`))
      .set(T())
      .expect(200)
  ).body.outputs;
}

const expire = () =>
  withAnonymous(appDb.db, (tx) =>
    tx.execute<{ n: number }>(sql`select app_device_commands_expire(${COMMAND_ACK_SECONDS}) as n`),
  );

beforeAll(async () => {
  h = await startHarness();
  appDb = createDatabase(process.env.TEST_DATABASE_URL!, { max: 2 });
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Control Shop');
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
  tank = (
    await h
      .http()
      .post(api('/tanks'))
      .set(T())
      .send({ code: 'CTL-A', name: 'Control A', warehouseId: store, waterType: 'freshwater' })
      .expect(201)
  ).body.id;
  other = await signUp(h, 'other');
  otherTenant = await createTenant(h, other, 'Other Control');
  await setPlan(h, otherTenant, 'business');
});
afterAll(async () => {
  await appDb.close();
  await h.close();
});

describe('outputs', () => {
  it('adds equipment within the hard limits, only with iot.manage, and lists it on the device', async () => {
    const d = await controller();
    const light = await output(d, { kind: 'light', key: 'light1', name: 'Main light', maxBrightness: 80 });
    expect(light).toMatchObject({ kind: 'light', key: 'light1', maxBrightness: 80, state: null });
    const feeder = await output(d, { kind: 'feeder', key: 'feeder', name: 'Feeder' });
    expect(feeder).toMatchObject({
      maxPortions: 2,
      dailyPortions: 4,
      portionsToday: 0,
      scheduledPortions: 0,
    });
    await h
      .http()
      .post(api(`/devices/${d.id}/outputs`))
      .set(T())
      .send({ kind: 'light', key: 'light2', name: 'Too bright', maxBrightness: 150 })
      .expect(400);
    await h
      .http()
      .post(api(`/devices/${d.id}/outputs`))
      .set(T())
      .send({ kind: 'feeder', key: 'f2', name: 'Odd', maxPortions: 5, dailyPortions: 3 })
      .expect(400);
    await h
      .http()
      .post(api(`/devices/${d.id}/outputs`))
      .set(T())
      .send({ kind: 'pump', key: 'light1', name: 'Same key' })
      .expect(400);
    await h
      .http()
      .post(api(`/devices/${d.id}/outputs`))
      .set(T(tech))
      .send({ kind: 'pump', key: 'pump1', name: 'Return pump' })
      .expect(403);
    // A limit of another kind is refused by the database.
    await h
      .http()
      .patch(api(`/devices/${d.id}/outputs/${light.id}`))
      .set(T())
      .send({ maxPortions: 2 })
      .expect(400);
    const edited = await h
      .http()
      .patch(api(`/devices/${d.id}/outputs/${light.id}`))
      .set(T())
      .send({ maxBrightness: 60 })
      .expect(200);
    expect(edited.body.maxBrightness).toBe(60);
    expect((await outputsOf(d)).map((o) => o.key).sort()).toEqual(['feeder', 'light1']);
  });
});

describe('commands', () => {
  it('needs iot.command.send and an idempotency key, and checks the output’s limits', async () => {
    const d = await controller();
    const light = await output(d, { kind: 'light', key: 'light1', name: 'Light', maxBrightness: 70 });
    await h
      .http()
      .post(api(`/devices/${d.id}/commands`))
      .set(T())
      .send({ kind: 'light.set', outputId: light.id, on: true })
      .expect(400);
    await command(d, { kind: 'light.set', outputId: light.id, on: true }, cashier).expect(403);
    const over = await command(d, { kind: 'light.set', outputId: light.id, on: true, brightness: 90 }).expect(
      422,
    );
    expect(over.body.error.code).toBe('safety_limit');
    // A feeder command to a light does not fit.
    await command(d, { kind: 'feeder.dispense', outputId: light.id, portions: 1 }).expect(400);
    const ok = await command(
      d,
      { kind: 'light.set', outputId: light.id, on: true, brightness: 70 },
      tech,
    ).expect(201);
    expect(ok.body).toMatchObject({ status: 'pending', source: 'person', output: { key: 'light1' } });

    // The same key sends the command once.
    const k = key();
    const first = await h
      .http()
      .post(api(`/devices/${d.id}/commands`))
      .set({ ...T(), ...k })
      .send({ kind: 'light.set', outputId: light.id, on: false })
      .expect(201);
    const again = await h
      .http()
      .post(api(`/devices/${d.id}/commands`))
      .set({ ...T(), ...k })
      .send({ kind: 'light.set', outputId: light.id, on: false })
      .expect(201);
    expect(again.body.id).toBe(first.body.id);
    // The newer command replaced the unsent one.
    const replaced = await h
      .http()
      .get(api(`/device-commands/${ok.body.id}`))
      .set(T())
      .expect(200);
    expect(replaced.body).toMatchObject({ status: 'expired', reason: 'superseded' });
    const audit = await h.owner.db.execute<{ n: number }>(sql`
      select count(*)::int as n from audit_logs where tenant_id = ${tenant} and action = 'device_command.created'
        and metadata->>'deviceId' = ${d.id}`);
    expect(audit[0]!.n).toBe(2);
  });

  it('delivers over HTTP, records the answer and the output’s state, and ignores a late answer', async () => {
    const d = await controller();
    const light = await output(d, { kind: 'light', key: 'light1', name: 'Light' });
    const sent = (
      await command(d, { kind: 'light.set', outputId: light.id, on: true, brightness: 40 }).expect(201)
    ).body;
    const items = await take(d);
    expect(items).toEqual([
      expect.objectContaining({
        id: sent.id,
        kind: 'light.set',
        output: 'light1',
        params: { on: true, brightness: 40 },
      }),
    ]);
    expect(await take(d)).toEqual([]);
    expect(await ack(d, sent.id, { result: 'done', state: { on: true, brightness: 40 } })).toBe(
      'acknowledged',
    );
    expect(await ack(d, sent.id, { result: 'done' })).toBe('acknowledged');
    expect((await outputsOf(d))[0]!.state).toMatchObject({ on: true, brightness: 40, override: false });

    // Another device's secret cannot read or answer these commands.
    const stranger = await controller();
    await h
      .http()
      .post(api(`/devices/${d.id}/commands/${sent.id}/ack`))
      .set('Authorization', basic({ id: d.id, secret: stranger.secret }))
      .send({ result: 'done' })
      .expect(401);
    expect(await ack(stranger, sent.id, { result: 'done' })).toBe('unknown');

    // No answer within the window: failed; a late answer changes nothing.
    const off = (await command(d, { kind: 'light.set', outputId: light.id, on: false }).expect(201)).body;
    await take(d);
    await h.owner.db.execute(sql`
      update device_commands set sent_at = now() - interval '5 minutes' where id = ${off.id}`);
    await expire();
    expect(await ack(d, off.id, { result: 'done' })).toBe('late');
    const failed = await h
      .http()
      .get(api(`/device-commands/${off.id}`))
      .set(T())
      .expect(200);
    expect(failed.body).toMatchObject({ status: 'failed', reason: 'no_ack' });
    expect((await outputsOf(d))[0]!.state?.on).toBe(true);

    // A command never collected expires.
    const lost = (await command(d, { kind: 'light.set', outputId: light.id, on: false }).expect(201)).body;
    await h.owner.db.execute(sql`
      update device_commands set expires_at = now() - interval '1 second' where id = ${lost.id}`);
    await expire();
    const listed = await h
      .http()
      .get(api(`/devices/${d.id}/commands?status=expired`))
      .set(T())
      .expect(200);
    expect(listed.body.items.map((c: { id: string; reason: string }) => [c.id, c.reason])).toContainEqual([
      lost.id,
      'not_sent',
    ]);
  });

  it('sends no person’s command to an output under a manual switch', async () => {
    const d = await controller();
    const pump = await output(d, { kind: 'pump', key: 'pump1', name: 'Return pump', minSwitchSeconds: 30 });
    await status(d, { online: true, outputs: { pump1: { on: true, override: true } } });
    expect((await outputsOf(d))[0]!.state).toMatchObject({ on: true, override: true });
    const refused = await command(d, { kind: 'pump.set', outputId: pump.id, on: false }).expect(409);
    expect(refused.body.error.code).toBe('output_overridden');
    await status(d, { outputs: { pump1: { override: false } } });
    await command(d, { kind: 'pump.set', outputId: pump.id, on: false }).expect(201);
  });

  it('keeps a pump’s minimum time between switches', async () => {
    const d = await controller();
    const pump = await output(d, { kind: 'pump', key: 'pump1', name: 'Pump', minSwitchSeconds: 600 });
    const first = (await command(d, { kind: 'pump.set', outputId: pump.id, on: false }).expect(201)).body;
    await take(d);
    await ack(d, first.id, { result: 'done' });
    const wait = await command(d, { kind: 'pump.set', outputId: pump.id, on: true }).expect(422);
    expect(wait.body.error.code).toBe('safety_limit');
  });

  it('counts scheduled feedings and today’s feedings against the daily limit', async () => {
    const d = await controller();
    const feeder = await output(d, {
      kind: 'feeder',
      key: 'feeder',
      name: 'Feeder',
      maxPortions: 2,
      dailyPortions: 4,
    });
    await command(d, { kind: 'feeder.dispense', outputId: feeder.id, portions: 3 }).expect(422);
    await command(d, { kind: 'feeder.dispense', outputId: feeder.id, portions: 11 }).expect(400);
    const fed = (await command(d, { kind: 'feeder.dispense', outputId: feeder.id, portions: 2 }).expect(201))
      .body;
    await take(d);
    await ack(d, fed.id, { result: 'done' });
    await h
      .http()
      .put(api(`/devices/${d.id}/config`))
      .set({ ...T(), ...key() })
      .send({ lights: [], feedings: [{ outputId: feeder.id, at: '08:00', portions: 2 }] })
      .expect(200);
    expect((await outputsOf(d))[0]).toMatchObject({ portionsToday: 2, scheduledPortions: 2 });
    const full = await command(d, { kind: 'feeder.dispense', outputId: feeder.id, portions: 1 }).expect(422);
    expect(full.body.error.code).toBe('safety_limit');
    // A schedule that would pass the day's limit is refused too.
    const tooMuch = await h
      .http()
      .put(api(`/devices/${d.id}/config`))
      .set({ ...T(), ...key() })
      .send({
        lights: [],
        feedings: [
          { outputId: feeder.id, at: '08:00', portions: 2 },
          { outputId: feeder.id, at: '18:00', portions: 2 },
        ],
      })
      .expect(422);
    expect(tooMuch.body.error.code).toBe('safety_limit');
  });

  it('refuses commands to a disabled device', async () => {
    const d = await controller();
    const light = await output(d, { kind: 'light', key: 'l', name: 'Light' });
    await h
      .http()
      .patch(api(`/devices/${d.id}`))
      .set(T())
      .send({ status: 'disabled' })
      .expect(200);
    const res = await command(d, { kind: 'light.set', outputId: light.id, on: true }).expect(409);
    expect(res.body.error.code).toBe('device_offline');
  });
});

describe('schedules', () => {
  it('sends each version as a configuration and records the version the device runs', async () => {
    const d = await controller();
    const light = await output(d, { kind: 'light', key: 'light1', name: 'Light', maxBrightness: 80 });
    const empty = await h
      .http()
      .get(api(`/devices/${d.id}/config`))
      .set(T())
      .expect(200);
    expect(empty.body).toMatchObject({ version: null, appliedVersion: null, delivery: null });
    await h
      .http()
      .put(api(`/devices/${d.id}/config`))
      .set(T())
      .send({ lights: [], feedings: [] })
      .expect(400);
    const over = await h
      .http()
      .put(api(`/devices/${d.id}/config`))
      .set({ ...T(), ...key() })
      .send({ lights: [{ outputId: light.id, on: '08:00', off: '20:00', brightness: 90 }], feedings: [] })
      .expect(422);
    expect(over.body.error.code).toBe('safety_limit');
    const v1 = await h
      .http()
      .put(api(`/devices/${d.id}/config`))
      .set({ ...T(), ...key() })
      .send({ lights: [{ outputId: light.id, on: '08:00', off: '20:00', brightness: 80 }], feedings: [] })
      .expect(200);
    expect(v1.body).toMatchObject({ version: 1, appliedVersion: null, delivery: 'pending' });
    const items = await take(d);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'config.apply', output: null });
    expect(items[0]!.params).toMatchObject({
      version: 1,
      lights: [{ output: 'light1', on: '08:00', off: '20:00', brightness: 80 }],
      feedings: [],
    });
    expect(await ack(d, items[0]!.id, { result: 'done' })).toBe('acknowledged');
    const applied = await h
      .http()
      .get(api(`/devices/${d.id}/config`))
      .set(T())
      .expect(200);
    expect(applied.body).toMatchObject({ version: 1, appliedVersion: 1, delivery: 'acknowledged' });
    expect(applied.body.lights).toEqual([
      { outputId: light.id, outputKey: 'light1', on: '08:00', off: '20:00', brightness: 80 },
    ]);
    // Versions are kept; editing an old one is impossible.
    await expect(
      h.owner.db.execute(sql`update device_configs set version = 9 where device_id = ${d.id}`),
    ).rejects.toThrow();
  });
});

describe('the leak rule', () => {
  it('switches the tank’s pumps off on a confirmed leak, and tells people when that fails', async () => {
    const d = await controller({ tankId: tank });
    const pump = await output(d, { kind: 'pump', key: 'pump1', name: 'Return pump' });
    await output(d, { kind: 'light', key: 'light1', name: 'Light' });
    const off = await h
      .http()
      .get(api(`/tanks/${tank}/automation`))
      .set(T())
      .expect(200);
    expect(off.body).toMatchObject({ leakPumpsOff: false, pumps: 1 });
    await h
      .http()
      .put(api(`/tanks/${tank}/automation`))
      .set(T(tech))
      .send({ leakPumpsOff: true })
      .expect(403);
    const on = await h
      .http()
      .put(api(`/tanks/${tank}/automation`))
      .set(T())
      .send({ leakPumpsOff: true })
      .expect(200);
    expect(on.body).toMatchObject({ leakPumpsOff: true, pumps: 1 });

    // Two leak readings are not confirmation; nothing is switched.
    const send = async (v: number, s: number) =>
      h
        .http()
        .post(api(`/devices/${d.id}/telemetry`))
        .set('Authorization', basic(d))
        .send({ values: { leak: v }, at: new Date(Date.now() - s * 1000).toISOString() })
        .expect(200);
    await send(1, 6);
    await send(1, 5);
    const none = await h.owner.db.execute(sql`select 1 from device_commands where device_id = ${d.id}`);
    expect(none.length).toBe(0);
    await send(1, 4);
    const cmds = await h.owner.db.execute<{
      kind: string;
      params: unknown;
      source: string;
      output_id: string;
      alert_id: string;
    }>(sql`select kind, params, source, output_id, alert_id from device_commands where device_id = ${d.id}`);
    expect(cmds).toEqual([
      expect.objectContaining({
        kind: 'pump.set',
        params: { on: false },
        source: 'automation',
        output_id: pump.id,
      }),
    ]);
    const opened = await h.owner.db.execute<{ payload: { pumpsOff: number; kind: string } }>(sql`
      select payload from outbox_events where tenant_id = ${tenant} and type = 'device_alert.opened'
        and payload->>'alertId' = ${cmds[0]!.alert_id}`);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened[0]!.payload).toMatchObject({ kind: 'leak', pumpsOff: 1 });

    // The device refuses: the people who handle alerts are told.
    const [item] = await take(d);
    expect(await ack(d, item!.id, { result: 'rejected', reason: 'relay stuck' })).toBe('rejected');
    const failed = await h.owner.db.execute<{ payload: Record<string, unknown> }>(sql`
      select payload from outbox_events where tenant_id = ${tenant} and type = 'device_command.failed'
        and payload->>'commandId' = ${item!.id}`);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0]!.payload).toMatchObject({
      status: 'rejected',
      reason: 'relay stuck',
      outputName: 'Return pump',
      tankCode: 'CTL-A',
    });
    // A person's failed command is not announced.
    const light = (await outputsOf(d)).find((o) => o.kind === 'light')!;
    const mine = (await command(d, { kind: 'light.set', outputId: light.id, on: true }).expect(201)).body;
    await take(d);
    await ack(d, mine.id, { result: 'rejected', reason: 'no' });
    const quiet = await h.owner.db.execute(sql`
      select 1 from outbox_events where type = 'device_command.failed' and payload->>'commandId' = ${mine.id}`);
    expect(quiet.length).toBe(0);
  });

  it('never switches anything on by itself', async () => {
    const d = await controller();
    const pump = await output(d, { kind: 'pump', key: 'p', name: 'Pump' });
    await expect(
      h.owner.db.execute(sql`
        select app_device_command_insert(${d.id}::uuid, ${pump.id}::uuid, 'pump.set', '{"on": true}'::jsonb,
          'automation', null, null, null)`),
    ).rejects.toThrow();
  });
});

describe('firmware', () => {
  it('records reported versions and compares them with the approved one for the model', async () => {
    const d = await controller({ manufacturer: 'Reefio', model: 'C-4' });
    await status(d, { firmware: '1.2.0' });
    await status(d, { firmware: '1.2.0' });
    let view = (
      await h
        .http()
        .get(api(`/devices/${d.id}`))
        .set(T())
        .expect(200)
    ).body;
    expect(view.firmware).toMatchObject({ reported: '1.2.0', approved: null, status: 'no_approval' });
    const approved = await h
      .http()
      .put(api('/iot/firmware'))
      .set(T())
      .send({ manufacturer: 'reefio', model: 'c-4', version: '1.3.0' })
      .expect(200);
    expect(approved.body.items).toEqual([
      expect.objectContaining({ version: '1.3.0', devices: 1, onApproved: 0 }),
    ]);
    view = (
      await h
        .http()
        .get(api(`/devices/${d.id}`))
        .set(T())
        .expect(200)
    ).body;
    expect(view.firmware).toMatchObject({ approved: '1.3.0', status: 'differs' });
    await status(d, { firmware: '1.3.0' });
    view = (
      await h
        .http()
        .get(api(`/devices/${d.id}`))
        .set(T())
        .expect(200)
    ).body;
    expect(view.firmware.status).toBe('approved');
    expect(view.firmware.history.map((x: { version: string }) => x.version)).toEqual(['1.3.0', '1.2.0']);
    await h
      .http()
      .put(api('/iot/firmware'))
      .set(T(tech))
      .send({ manufacturer: 'Reefio', model: 'C-4', version: '9' })
      .expect(403);
    await h
      .http()
      .delete(api(`/iot/firmware/${approved.body.items[0].id}`))
      .set(T())
      .expect(200);
  });
});

describe('isolation', () => {
  it('keeps another business’s commands, schedules and outputs out of reach', async () => {
    const d = await controller();
    const light = await output(d, { kind: 'light', key: 'l', name: 'Light' });
    const c = (await command(d, { kind: 'light.set', outputId: light.id, on: true }).expect(201)).body;
    const O = asTenant(other, otherTenant);
    await h
      .http()
      .get(api(`/device-commands/${c.id}`))
      .set(O)
      .expect(404);
    await h
      .http()
      .get(api(`/devices/${d.id}/config`))
      .set(O)
      .expect(404);
    await h
      .http()
      .post(api(`/devices/${d.id}/commands`))
      .set({ ...O, ...key() })
      .send({ kind: 'light.set', outputId: light.id, on: false })
      .expect((r) => expect([403, 404]).toContain(r.status));
    await h
      .http()
      .get(api(`/devices/${d.id}/commands`))
      .set(O)
      .expect((r) => expect(r.status === 404 || r.body.items?.length === 0).toBe(true));
  });

  it('needs the iot plan feature', async () => {
    const d = await controller();
    await setPlan(h, tenant, 'starter');
    try {
      await h
        .http()
        .get(api(`/devices/${d.id}/commands`))
        .set(T())
        .expect(403);
    } finally {
      await setPlan(h, tenant, 'business');
    }
  });
});
