import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createDatabase, type DatabaseHandle, withUser } from '@abos/database';
import { hashToken } from '@abos/security';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expireCommands, publishPending } from '../src/commands.js';
import { createHookServer } from '../src/hooks.js';
import { handleMessage } from '../src/ingest.js';

/**
 * Milestone 12a: the device gateway answers EMQX's login and topic checks from the database and
 * stores devices' MQTT messages through the same validation and function as HTTP ingest.
 */
let app: DatabaseHandle;
let owner: DatabaseHandle;
let tenant: string;
let otherTenant: string;
let deviceId: string;
let otherDevice: string;
const secret = 'device-secret-for-the-gateway-tests-0123456789';
const HOOK_SECRET = 'hook-secret-0123456789-0123456789-abc';
const GATEWAY = { gatewayUsername: 'abos-gateway', gatewayPassword: 'gateway-password-0123456789' };
let base: string;
let server: ReturnType<typeof createHookServer>;

async function makeTenant(): Promise<string> {
  const user = randomUUID();
  await owner.db.execute(sql`
    insert into users (id, email, name, password_hash, email_verified_at)
    values (${user}, ${`g-${user}@example.test`}, 'Gateway owner', 'x', now())`);
  return withUser(app.db, user, async (tx) => {
    const rows = await tx.execute<{ id: string }>(sql`
      select app_create_tenant('Gateway Shop', ${`gw-${user.slice(0, 8)}`}, 'PH', 'PHP', 'Asia/Manila', 'MAIN', 'Main') as id`);
    return rows[0]!.id;
  });
}

async function makeDevice(t: string): Promise<string> {
  const rows = await owner.db.execute<{ id: string }>(sql`
    insert into devices (tenant_id, name, kind) values (${t}, 'Gateway probe', 'sensor_node') returning id`);
  const id = rows[0]!.id;
  await owner.db.execute(sql`
    insert into device_credentials (tenant_id, device_id, secret_hash, hint)
    values (${t}, ${id}, ${hashToken(`${secret}-${id}`)}, 'abcd')`);
  return id;
}

async function hook(path: string, body: unknown, headerSecret = HOOK_SECRET) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hook-secret': headerSecret },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 4 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
  tenant = await makeTenant();
  otherTenant = await makeTenant();
  deviceId = await makeDevice(tenant);
  otherDevice = await makeDevice(otherTenant);
  server = createHookServer({ db: app.db, secret: HOOK_SECRET, ...GATEWAY });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await app.close();
  await owner.close();
});

describe('EMQX hooks', () => {
  it('refuses callers without the hook secret', async () => {
    expect((await hook('/mqtt/auth', {}, 'wrong-secret-0123456789-0123456789-ab')).status).toBe(401);
  });

  it('lets the gateway in as the only superuser', async () => {
    expect(
      (
        await hook('/mqtt/auth', {
          username: 'abos-gateway',
          password: GATEWAY.gatewayPassword,
          clientid: 'gw',
        })
      ).body,
    ).toEqual({ result: 'allow', is_superuser: true });
    expect(
      (await hook('/mqtt/auth', { username: 'abos-gateway', password: 'nope', clientid: 'gw' })).body.result,
    ).toBe('deny');
  });

  it('lets a device in with its own id as client id and its current secret', async () => {
    const login = (password: string, clientid = deviceId) =>
      hook('/mqtt/auth', { username: deviceId, password, clientid }).then((r) => r.body);
    expect(await login(`${secret}-${deviceId}`)).toEqual({ result: 'allow', is_superuser: false });
    expect((await login(`${secret}-${deviceId}`, 'someone-else')).result).toBe('deny');
    expect((await login(`${secret}-${otherDevice}`)).result).toBe('deny');
    await owner.db.execute(sql`update devices set status = 'disabled' where id = ${deviceId}`);
    expect((await login(`${secret}-${deviceId}`)).result).toBe('deny');
    await owner.db.execute(sql`update devices set status = 'active' where id = ${deviceId}`);
  });

  it('lets a device publish and subscribe only under its own topics', async () => {
    const may = (topic: string, action = 'publish') =>
      hook('/mqtt/authz', { username: deviceId, topic, action }).then((r) => r.body.result);
    expect(await may(`abos/${tenant}/devices/${deviceId}/telemetry`)).toBe('allow');
    expect(await may(`abos/${tenant}/devices/${deviceId}/status`)).toBe('allow');
    expect(await may(`abos/${tenant}/devices/${deviceId}/commands`, 'subscribe')).toBe('allow');
    expect(await may(`abos/${tenant}/devices/${otherDevice}/telemetry`)).toBe('deny');
    expect(await may(`abos/${otherTenant}/devices/${deviceId}/telemetry`)).toBe('deny');
    expect(await may(`abos/${tenant}/devices/${deviceId}/commands`)).toBe('deny');
    expect(await may(`abos/${tenant}/devices/${deviceId}/commands/ack`)).toBe('allow');
    expect(await may(`abos/${tenant}/devices/${otherDevice}/commands`, 'subscribe')).toBe('deny');
    expect(await may(`abos/${tenant}/devices/${otherDevice}/commands/ack`)).toBe('deny');
    expect(await may('#', 'subscribe')).toBe('deny');
  });
});

describe('messages', () => {
  const topic = (kind: string, t = tenant, d = deviceId) => `abos/${t}/devices/${d}/${kind}`;

  it('stores telemetry with the shared validation', async () => {
    const outcome = await handleMessage(
      app.db,
      topic('telemetry'),
      Buffer.from(JSON.stringify({ values: { temperature: 25.4, ph: 99 } })),
    );
    expect(outcome).toEqual({
      kind: 'telemetry',
      deviceId,
      accepted: 1,
      rejected: [{ metric: 'ph', reason: 'out_of_physical_range' }],
    });
    const rows = await owner.db.execute<{ value: string; tank_id: string | null }>(sql`
      select value, tank_id from device_telemetry where device_id = ${deviceId}`);
    expect(rows.map((r) => [Number(r.value), r.tank_id])).toEqual([[25.4, null]]);
  });

  it('records the status a device reports', async () => {
    expect(
      await handleMessage(
        app.db,
        topic('status'),
        Buffer.from(JSON.stringify({ online: false, firmware: '1.2.3', rssi: -60, extra: 'dropped' })),
      ),
    ).toEqual({ kind: 'status', deviceId });
    const rows = await owner.db.execute<{
      online: boolean;
      firmware_version: string;
      last_status: unknown;
    }>(sql`
      select online, firmware_version, last_status from devices where id = ${deviceId}`);
    expect(rows[0]).toEqual({
      online: false,
      firmware_version: '1.2.3',
      last_status: { online: false, firmware: '1.2.3', rssi: -60 },
    });
  });

  it('refuses a topic whose business is not the device’s, unknown topics and bad payloads', async () => {
    expect(await handleMessage(app.db, topic('telemetry', otherTenant), Buffer.from('{}'))).toEqual({
      kind: 'refused',
      reason: 'device',
    });
    expect(await handleMessage(app.db, `abos/${tenant}/other`, Buffer.from('{}'))).toEqual({
      kind: 'refused',
      reason: 'topic',
    });
    expect(await handleMessage(app.db, topic('telemetry'), Buffer.from('not json'))).toEqual({
      kind: 'refused',
      reason: 'invalid_message',
    });
    const rows = await owner.db.execute<{ last_fault_reason: string }>(sql`
      select last_fault_reason from devices where id = ${deviceId}`);
    expect(rows[0]!.last_fault_reason).toBe('invalid_message');
    expect(await handleMessage(app.db, topic('telemetry'), Buffer.alloc(70 * 1024, 32))).toEqual({
      kind: 'refused',
      reason: 'size',
    });
  });
});

describe('commands (Milestone 12b)', () => {
  const published: { topic: string; message: Record<string, unknown> }[] = [];
  const publisher = {
    connected: true,
    publish(topic: string, message: string, _o: { qos: 1 }, cb: (e?: Error) => void) {
      published.push({ topic, message: JSON.parse(message) as Record<string, unknown> });
      cb();
    },
  };
  let outputId: string;
  let commandId: string;

  beforeAll(async () => {
    await owner.db.execute(sql`update devices set status = 'active' where id = ${deviceId}`);
    const o = await owner.db.execute<{ id: string }>(sql`
      insert into device_outputs (tenant_id, device_id, key, kind, name, max_brightness)
      values (${tenant}, ${deviceId}, 'light1', 'light', 'Light', 100) returning id`);
    outputId = o[0]!.id;
  });

  it('publishes each pending command once, to the device’s own topic', async () => {
    const c = await owner.db.execute<{ id: string }>(sql`
      insert into device_commands (tenant_id, device_id, output_id, kind, params, source, expires_at)
      values (${tenant}, ${deviceId}, ${outputId}, 'light.set', '{"on": true, "brightness": 50}', 'person',
        now() + interval '2 minutes') returning id`);
    commandId = c[0]!.id;
    expect(await publishPending(app.db, { ...publisher, connected: false })).toBe(0);
    expect(await publishPending(app.db, publisher)).toBe(1);
    expect(published).toEqual([
      {
        topic: `abos/${tenant}/devices/${deviceId}/commands`,
        message: expect.objectContaining({
          id: commandId,
          kind: 'light.set',
          output: 'light1',
          params: { on: true, brightness: 50 },
        }),
      },
    ]);
    expect(await publishPending(app.db, publisher)).toBe(0);
  });

  it('stores the device’s answer from its ack topic, and only its own', async () => {
    const topic = (d = deviceId) => `abos/${tenant}/devices/${d}/commands/ack`;
    expect(
      await handleMessage(
        app.db,
        topic(otherDevice),
        Buffer.from(JSON.stringify({ id: commandId, result: 'done' })),
      ),
    ).toEqual({ kind: 'refused', reason: 'device' });
    expect(
      await handleMessage(app.db, topic(), Buffer.from(JSON.stringify({ id: 'x', result: 'done' }))),
    ).toEqual({
      kind: 'refused',
      reason: 'invalid_message',
    });
    expect(
      await handleMessage(
        app.db,
        topic(),
        Buffer.from(JSON.stringify({ id: commandId, result: 'done', state: { on: true, brightness: 50 } })),
      ),
    ).toEqual({ kind: 'ack', deviceId, commandId, status: 'acknowledged' });
    const rows = await owner.db.execute<{ state_on: boolean; state_brightness: number }>(sql`
      select state_on, state_brightness from device_outputs where id = ${outputId}`);
    expect(rows[0]).toEqual({ state_on: true, state_brightness: 50 });
  });

  it('fails a sent command that gets no answer', async () => {
    const c = await owner.db.execute<{ id: string }>(sql`
      insert into device_commands (tenant_id, device_id, output_id, kind, params, source, expires_at)
      values (${tenant}, ${deviceId}, ${outputId}, 'light.set', '{"on": false}', 'person',
        now() + interval '2 minutes') returning id`);
    await publishPending(app.db, publisher);
    await owner.db.execute(
      sql`update device_commands set sent_at = now() - interval '1 minute' where id = ${c[0]!.id}`,
    );
    expect(await expireCommands(app.db)).toBeGreaterThanOrEqual(1);
    const rows = await owner.db.execute<{ status: string; reason: string }>(sql`
      select status, reason from device_commands where id = ${c[0]!.id}`);
    expect(rows[0]).toEqual({ status: 'failed', reason: 'no_ack' });
  });
});
