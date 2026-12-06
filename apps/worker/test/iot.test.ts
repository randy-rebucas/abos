import { randomUUID } from 'node:crypto';
import { createDatabase, type DatabaseHandle, withUser } from '@abos/database';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadWorkerConfig } from '../src/config.js';
import { emailFor } from '../src/emails.js';
import { checkFreshnessOnce, expireCommandsOnce, telemetryHousekeepingOnce } from '../src/iot.js';

/**
 * Milestone 12a: "no data" alerts for quiet devices, telemetry partitions and retention, alert emails.
 * Milestone 12b: unanswered commands, the leak rule's switch-off in the leak email, and the email when an
 * automatic switch-off fails.
 */
let app: DatabaseHandle;
let owner: DatabaseHandle;
let tenant: string;
let ownerEmail: string;
let device: string;

beforeAll(async () => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 2 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
  const user = randomUUID();
  ownerEmail = `w-${user}@example.test`;
  await owner.db.execute(sql`
    insert into users (id, email, name, password_hash, email_verified_at)
    values (${user}, ${ownerEmail}, 'Device owner', 'x', now())`);
  tenant = await withUser(app.db, user, async (tx) => {
    const rows = await tx.execute<{ id: string }>(sql`
      select app_create_tenant('Quiet Shop', ${`q-${user.slice(0, 8)}`}, 'PH', 'PHP', 'Asia/Manila', 'MAIN', 'Main') as id`);
    return rows[0]!.id;
  });
  const warehouse = (
    await owner.db.execute<{ id: string }>(sql`select id from warehouses where tenant_id = ${tenant} limit 1`)
  )[0]!.id;
  const tank = (
    await owner.db.execute<{ id: string }>(sql`
      insert into tanks (tenant_id, warehouse_id, code, name, water_type)
      values (${tenant}, ${warehouse}, 'Q-1', 'Quiet tank', 'freshwater') returning id`)
  )[0]!.id;
  device = (
    await owner.db.execute<{ id: string }>(sql`
      insert into devices (tenant_id, name, kind, tank_id, assigned_at, stale_after_minutes)
      values (${tenant}, 'Quiet probe', 'sensor_node', ${tank}, now() - interval '20 minutes', 15) returning id`)
  )[0]!.id;
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe('device freshness', () => {
  it('opens one "no data" alert for a quiet device and emails the owner', async () => {
    expect(await checkFreshnessOnce(app.db)).toBeGreaterThanOrEqual(1);
    expect(await checkFreshnessOnce(app.db)).toBe(0);
    const alerts = await owner.db.execute<{ kind: string; confirmation: string }>(sql`
      select kind, confirmation from device_alerts where device_id = ${device}`);
    expect(alerts).toEqual([{ kind: 'no_data', confirmation: 'freshness' }]);
    const events = await owner.db.execute<{ payload: Record<string, unknown> }>(sql`
      select payload from outbox_events where tenant_id = ${tenant} and type = 'device_alert.opened'`);
    expect(events.map((e) => e.payload.email)).toEqual([ownerEmail]);

    const config = loadWorkerConfig({
      ...process.env,
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      REDIS_URL: process.env.TEST_REDIS_URL,
      WEB_ADMIN_URL: 'https://admin.example.test',
    });
    const email = emailFor(
      { id: '1', tenantId: tenant, type: 'device_alert.opened', payload: events[0]!.payload },
      config,
    )!;
    expect(email.to).toBe(ownerEmail);
    expect(email.subject).toBe('No data from Quiet probe on tank Q-1');
    expect(email.text).toContain(
      `https://admin.example.test/devices/alerts/${String(events[0]!.payload.alertId)}`,
    );
  });

  it('words threshold and leak emails with the metric and its unit', () => {
    const config = loadWorkerConfig({
      ...process.env,
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      REDIS_URL: process.env.TEST_REDIS_URL,
    });
    const base = {
      alertId: 'a1',
      email: 'staff@example.test',
      name: 'Staff',
      shopName: 'Reef Corner',
      tankCode: 'D-4',
      deviceName: 'Probe 2',
      confirmation: 'consecutive',
      readings: 3,
    };
    const high = emailFor(
      {
        id: '1',
        tenantId: tenant,
        type: 'device_alert.opened',
        payload: {
          ...base,
          kind: 'threshold',
          metric: 'temperature',
          direction: 'high',
          value: 30.5,
          rangeMin: 24,
          rangeMax: 28,
          unverifiedSensor: true,
        },
      },
      config,
    )!;
    expect(high.subject).toBe('Temperature high at tank D-4');
    expect(high.text).toContain('is 30.5 °C, above its range (24 °C to 28 °C)');
    expect(high.text).toContain('Confirmed by: consecutive readings.');
    expect(high.text).toContain('not calibrated');
    const leak = emailFor(
      {
        id: '2',
        tenantId: tenant,
        type: 'device_alert.opened',
        payload: { ...base, kind: 'leak', metric: 'leak', direction: 'high' },
      },
      config,
    )!;
    expect(leak.subject).toBe('Leak detected at tank D-4');
    expect(leak.text).not.toContain('switch-off');
    const leakOff = emailFor(
      {
        id: '3',
        tenantId: tenant,
        type: 'device_alert.opened',
        payload: { ...base, kind: 'leak', metric: 'leak', direction: 'high', pumpsOff: 2 },
      },
      config,
    )!;
    expect(leakOff.text).toContain('sent a switch-off to 2 pumps');
    const failed = emailFor(
      {
        id: '4',
        tenantId: tenant,
        type: 'device_command.failed',
        payload: {
          commandId: 'c1',
          alertId: 'a1',
          email: 'staff@example.test',
          name: 'Staff',
          shopName: 'Reef Corner',
          tankCode: 'D-4',
          deviceId: 'd1',
          deviceName: 'Controller',
          outputName: 'Return pump',
          kind: 'pump.set',
          status: 'failed',
          reason: 'no_ack',
        },
      },
      config,
    )!;
    expect(failed.to).toBe('staff@example.test');
    expect(failed.subject).toBe('Automatic switch-off failed: Return pump on tank D-4');
    expect(failed.text).toContain('but the device did not answer');
    expect(failed.text).toContain('Treat the pump as still running');
  });
});

describe('device commands', () => {
  it('fails sent commands with no answer and expires ones never sent', async () => {
    await owner.db.execute(sql`update devices set kind = 'controller' where id = ${device}`);
    const output = (
      await owner.db.execute<{ id: string }>(sql`
        insert into device_outputs (tenant_id, device_id, key, kind, name, max_brightness)
        values (${tenant}, ${device}, 'light1', 'light', 'Light', 100) returning id`)
    )[0]!.id;
    const insert = (status: string, sentAgo: string | null, expiresIn: string) =>
      owner.db
        .execute<{ id: string }>(
          sql`
          insert into device_commands (tenant_id, device_id, output_id, kind, params, source, status, sent_at, expires_at)
          values (${tenant}, ${device}, ${output}, 'light.set', '{"on": true}', 'person', ${status},
            ${sentAgo === null ? null : sql`now() - ${sentAgo}::interval`}, now() + ${expiresIn}::interval)
          returning id`,
        )
        .then((r) => r[0]!.id);
    const unanswered = await insert('sent', '2 minutes', '1 minute');
    const waiting = await insert('sent', '5 seconds', '2 minutes');
    const lost = await insert('pending', null, '-1 second');
    expect(await expireCommandsOnce(app.db)).toBeGreaterThanOrEqual(2);
    const rows = await owner.db.execute<{ id: string; status: string; reason: string | null }>(sql`
      select id, status, reason from device_commands where device_id = ${device}`);
    const by = new Map(rows.map((r) => [r.id, [r.status, r.reason]]));
    expect(by.get(unanswered)).toEqual(['failed', 'no_ack']);
    expect(by.get(waiting)).toEqual(['sent', null]);
    expect(by.get(lost)).toEqual(['expired', 'not_sent']);
  });
});

describe('telemetry housekeeping', () => {
  it('creates partitions ahead and drops raw partitions past retention', async () => {
    await owner.db.execute(sql`
      create table if not exists device_telemetry_p202001 partition of device_telemetry
      for values from ('2020-01-01 00:00:00+00') to ('2020-02-01 00:00:00+00')`);
    const result = await telemetryHousekeepingOnce(app.db, 90, 730);
    expect(result.removed).toBeGreaterThanOrEqual(1);
    const parts = await owner.db.execute<{ relname: string; rls: boolean }>(sql`
      select c.relname, c.relrowsecurity as rls from pg_inherits i join pg_class c on c.oid = i.inhrelid
      where i.inhparent = 'device_telemetry'::regclass order by c.relname`);
    const names = parts.map((p) => p.relname);
    expect(names).not.toContain('device_telemetry_p202001');
    const next = new Date();
    next.setUTCMonth(next.getUTCMonth() + 3, 1);
    expect(names).toContain(
      `device_telemetry_p${next.getUTCFullYear()}${String(next.getUTCMonth() + 1).padStart(2, '0')}`,
    );
    expect(
      parts
        .filter((p) => p.relname.match(/p\d{6}$/) && p.relname !== 'device_telemetry_p202001')
        .every((p) => p.rls),
    ).toBe(true);
    await expect(app.db.execute(sql`select app_telemetry_retention(3, 730)`)).rejects.toThrow();
  });
});
