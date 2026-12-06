import { randomUUID } from 'node:crypto';
import { createDatabase, type DatabaseHandle, withUser } from '@abos/database';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runServiceContractsOnce } from '../src/services.js';

/** Milestone 11a: the worker creates contract visits 14 days ahead and monthly fee bills (ADR-038). */
let app: DatabaseHandle;
let owner: DatabaseHandle;
let user: string;
let tenant: string;
let customer: string;
let aquarium: string;
let branch: string;
let fee: string;

beforeAll(async () => {
  app = createDatabase(process.env.TEST_DATABASE_URL!, { max: 2 });
  owner = createDatabase(process.env.TEST_DATABASE_OWNER_URL!, { max: 2 });
  user = randomUUID();
  await owner.db.execute(sql`
    insert into users (id, email, name, password_hash, email_verified_at)
    values (${user}, ${`u-${user}@example.test`}, 'Service owner', 'x', now())`);
  tenant = await withUser(app.db, user, async (tx) => {
    const rows = await tx.execute<{ id: string }>(
      sql`select app_create_tenant('Service Shop', ${`s-${randomUUID().slice(0, 8)}`}, 'PH', 'PHP', 'Asia/Manila', 'MAIN', 'Main') as id`,
    );
    return rows[0]!.id;
  });
  branch = (
    await owner.db.execute<{ id: string }>(sql`select id from branches where tenant_id = ${tenant}`)
  )[0]!.id;
  customer = (
    await owner.db.execute<{ id: string }>(sql`
      insert into customers (tenant_id, code, name) values (${tenant}, 'CUS-000001', 'Ben Cruz') returning id`)
  )[0]!.id;
  aquarium = (
    await owner.db.execute<{ id: string }>(sql`
      insert into service_aquariums (tenant_id, customer_id, name, water_type)
      values (${tenant}, ${customer}, 'Office reef', 'marine') returning id`)
  )[0]!.id;
  const product = (
    await owner.db.execute<{ id: string }>(sql`
      insert into products (tenant_id, name, kind) values (${tenant}, 'Reef care plan', 'service') returning id`)
  )[0]!.id;
  fee = (
    await owner.db.execute<{ id: string }>(sql`
      insert into product_variants (tenant_id, product_id, sku, price, currency) values (${tenant}, ${product}, 'PLAN-1', 250000, 'PHP')
      returning id`)
  )[0]!.id;
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

async function contract(billing: 'per_visit' | 'monthly', startsOn: string): Promise<string> {
  return (
    await owner.db.execute<{ id: string }>(sql`
      insert into service_contracts (tenant_id, number, customer_id, aquarium_id, branch_id, title, interval_days,
        visit_time, starts_on, billing, monthly_fee, fee_variant_id, currency, next_bill_on)
      values (${tenant}, ${`SC-${randomUUID().slice(0, 6)}`}, ${customer}, ${aquarium}, ${branch}, 'Reef upkeep', 7,
        '10:00', ${startsOn}::date, ${billing}, ${billing === 'monthly' ? 250000 : null},
        ${billing === 'monthly' ? fee : null}, 'PHP',
        ${billing === 'monthly' ? sql`date_trunc('month', ${startsOn}::date)::date` : null})
      returning id`)
  )[0]!.id;
}

describe('service contracts', () => {
  it('creates visits 14 days ahead once, and each month bill when due', async () => {
    const today = (
      await owner.db.execute<{ d: string }>(sql`select app_service_today(${tenant})::text as d`)
    )[0]!.d;
    const weekly = await contract('per_visit', today);
    const monthly = await contract('monthly', today);
    while ((await runServiceContractsOnce(app.db)) > 0);

    const jobs = await owner.db.execute<{
      contract_id: string;
      visit: string;
      billing: string;
      status: string;
    }>(sql`
      select contract_id, contract_visit_on::text as visit, billing, status from service_jobs
      where tenant_id = ${tenant} order by contract_id, contract_visit_on`);
    const visits = (c: string) => jobs.filter((j) => j.contract_id === c).map((j) => j.visit);
    expect(visits(weekly)).toHaveLength(3); // today, +7, +14
    expect(visits(weekly)[0]).toBe(today);
    expect(jobs.every((j) => j.billing === 'contract' && j.status === 'scheduled')).toBe(true);

    const bills = await owner.db.execute<{
      contract_id: string;
      period: string;
      total: string;
      status: string;
    }>(sql`
      select contract_id, period::text as period, total, status from service_bills where tenant_id = ${tenant}`);
    expect(bills).toEqual([
      { contract_id: monthly, period: `${today.slice(0, 7)}-01`, total: '250000', status: 'open' },
    ]);
    const audit = await owner.db.execute<{ n: string }>(sql`
      select count(*) as n from audit_logs where tenant_id = ${tenant} and action = 'service_job.created_from_contract'`);
    expect(Number(audit[0]!.n)).toBe(6);
    const events = await owner.db.execute<{ n: string }>(sql`
      select count(*) as n from outbox_events where tenant_id = ${tenant} and type = 'service.job_scheduled'`);
    expect(Number(events[0]!.n)).toBe(6);

    // Again: nothing new.
    expect(await runServiceContractsOnce(app.db)).toBe(0);
  });

  it('refuses a caller with a user context', async () => {
    await expect(
      withUser(app.db, user, (tx) => tx.execute(sql`select app_service_contracts_run(10)`)),
    ).rejects.toThrow();
  });
});
