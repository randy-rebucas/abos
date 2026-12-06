import {
  type AquariumDetail,
  type AquariumShareView,
  type AquariumSummary,
  combineRanges,
  type CustomerMaintenance,
  type CustomerTest,
  type EquipmentView,
  evaluateReading,
  type InhabitantView,
  type MaintenanceTask,
  SPECIES_RANGE_FACTS,
  type TankParameterView,
  type TestMethod,
  WATER_PARAMETER_KEYS,
  WATER_PARAMETERS,
  type WaterParameter,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { type SQL, sql } from 'drizzle-orm';
import { publishedSpecies } from '../knowledge/species.js';
import { idCursor, iso, isoOrNull, numOrNull } from './common.js';

/**
 * Views of customer aquariums, shared by the owner's routes and a shop's read of a shared aquarium.
 * These functions do not decide who may see what: row-level security does, so the same query shows
 * the owner their own rows and a shop only an aquarium shared with it.
 */

type Source = TankParameterView['sources'][number];
type Range = { min: number; max: number };

type AquariumRow = {
  id: string;
  name: string;
  water_type: AquariumSummary['waterType'];
  volume_liters: string | null;
  length_cm: string | null;
  width_cm: string | null;
  height_cm: string | null;
  set_up_on: string | null;
  notes: string | null;
  created_at: string;
  fish: number;
  invertebrate: number;
  plant: number;
  coral: number;
  last_test_at: string | null;
  shared_with: number;
};

async function aquariumRows(tx: Tx, where: SQL): Promise<AquariumRow[]> {
  return tx.execute<AquariumRow>(sql`
    select a.id, a.name, a.water_type, a.volume_liters, a.length_cm, a.width_cm, a.height_cm,
           a.set_up_on::text as set_up_on, a.notes, a.created_at,
           coalesce((select sum(i.count) filter (where i.kind = 'fish') from customer_aquarium_inhabitants i
                     where i.aquarium_id = a.id and i.removed_on is null), 0)::int as fish,
           coalesce((select sum(i.count) filter (where i.kind = 'invertebrate') from customer_aquarium_inhabitants i
                     where i.aquarium_id = a.id and i.removed_on is null), 0)::int as invertebrate,
           coalesce((select sum(i.count) filter (where i.kind = 'plant') from customer_aquarium_inhabitants i
                     where i.aquarium_id = a.id and i.removed_on is null), 0)::int as plant,
           coalesce((select sum(i.count) filter (where i.kind = 'coral') from customer_aquarium_inhabitants i
                     where i.aquarium_id = a.id and i.removed_on is null), 0)::int as coral,
           (select max(t.measured_at) from customer_water_tests t where t.aquarium_id = a.id) as last_test_at,
           (select count(*) from aquarium_share_grants g where g.aquarium_id = a.id and g.status = 'active')::int as shared_with
    from customer_aquariums a
    where ${where}
    order by a.name, a.id`);
}

/** Ranges from the published facts of the species living in the aquarium, with the latest values. */
export async function aquariumWater(
  tx: Tx,
  aquariumId: string,
): Promise<{ water: TankParameterView[]; withoutKnowledge: { id: string; name: string }[] }> {
  const sources = new Map<WaterParameter, Source[]>(WATER_PARAMETER_KEYS.map((p) => [p, []]));
  const living = await tx.execute<{ id: string; name: string; species_id: string | null }>(sql`
    select id, name, species_id from customer_aquarium_inhabitants
    where aquarium_id = ${aquariumId}::uuid and removed_on is null order by name, id`);
  const withoutKnowledge: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const l of living) {
    const s = l.species_id ? await publishedSpecies(tx, l.species_id) : null;
    if (!s) {
      withoutKnowledge.push({ id: l.id, name: l.name });
      continue;
    }
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    for (const [param, fact] of Object.entries(SPECIES_RANGE_FACTS) as [WaterParameter, keyof typeof s][]) {
      const r = s[fact] as Range | null;
      if (r)
        sources
          .get(param)!
          .push({ kind: 'species', label: s.scientificName, min: r.min, max: r.max, note: null });
    }
  }
  const latest = await tx.execute<{
    parameter: WaterParameter;
    value: string;
    measured_at: string;
    test_id: string;
  }>(sql`
    select distinct on (parameter) parameter, value, measured_at, test_id
    from customer_water_readings where aquarium_id = ${aquariumId}::uuid
    order by parameter, measured_at desc, id desc`);
  const byParam = new Map(latest.map((r) => [r.parameter, r]));
  const water = WATER_PARAMETER_KEYS.map((p): TankParameterView => {
    const list = sources.get(p)!;
    const combined = combineRanges(list);
    const l = byParam.get(p);
    return {
      parameter: p,
      name: WATER_PARAMETERS[p].name,
      unit: WATER_PARAMETERS[p].unit,
      ...combined,
      sources: list,
      latest: l
        ? {
            value: Number(l.value),
            measuredAt: iso(l.measured_at),
            testId: l.test_id,
            evaluation: evaluateReading(Number(l.value), combined.range),
          }
        : null,
    };
  });
  return { water, withoutKnowledge };
}

const outOfRange = (water: TankParameterView[]) =>
  water.filter((w) => w.latest && (w.latest.evaluation === 'low' || w.latest.evaluation === 'high')).length;

function summary(r: AquariumRow, water: TankParameterView[]): AquariumSummary {
  return {
    id: r.id,
    name: r.name,
    waterType: r.water_type,
    volumeLiters: numOrNull(r.volume_liters),
    lengthCm: numOrNull(r.length_cm),
    widthCm: numOrNull(r.width_cm),
    heightCm: numOrNull(r.height_cm),
    setUpOn: r.set_up_on,
    notes: r.notes,
    counts: { fish: r.fish, invertebrate: r.invertebrate, plant: r.plant, coral: r.coral },
    outOfRange: outOfRange(water),
    lastTestAt: isoOrNull(r.last_test_at),
    sharedWith: r.shared_with,
    createdAt: iso(r.created_at),
  };
}

export async function ownerAquariums(tx: Tx, userId: string): Promise<AquariumSummary[]> {
  const rows = await aquariumRows(tx, sql`a.owner_user_id = ${userId}::uuid`);
  const out: AquariumSummary[] = [];
  for (const r of rows) out.push(summary(r, (await aquariumWater(tx, r.id)).water));
  return out;
}

export async function equipmentOf(tx: Tx, aquariumId: string): Promise<EquipmentView[]> {
  const rows = await tx.execute<{
    id: string;
    kind: EquipmentView['kind'];
    name: string;
    installed_on: string | null;
    notes: string | null;
    created_at: string;
  }>(sql`
    select id, kind, name, installed_on::text as installed_on, notes, created_at
    from customer_aquarium_equipment where aquarium_id = ${aquariumId}::uuid order by kind, name, id`);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    name: r.name,
    installedOn: r.installed_on,
    notes: r.notes,
    createdAt: iso(r.created_at),
  }));
}

export async function inhabitantsOf(tx: Tx, aquariumId: string, only?: string): Promise<InhabitantView[]> {
  const rows = await tx.execute<{
    id: string;
    kind: InhabitantView['kind'];
    species_id: string | null;
    name: string;
    count: number;
    added_on: string | null;
    removed_on: string | null;
    notes: string | null;
    created_at: string;
  }>(sql`
    select id, kind, species_id, name, count, added_on::text as added_on, removed_on::text as removed_on, notes, created_at
    from customer_aquarium_inhabitants
    where aquarium_id = ${aquariumId}::uuid ${only ? sql`and id = ${only}::uuid` : sql``}
    order by removed_on nulls first, kind, name, id`);
  const out: InhabitantView[] = [];
  for (const r of rows) {
    const s = r.species_id ? await publishedSpecies(tx, r.species_id) : null;
    out.push({
      id: r.id,
      kind: r.kind,
      speciesId: r.species_id,
      species: s
        ? { id: s.id, scientificName: s.scientificName, commonName: s.commonNames[0] ?? null }
        : null,
      name: r.name,
      count: r.count,
      addedOn: r.added_on,
      removedOn: r.removed_on,
      notes: r.notes,
      createdAt: iso(r.created_at),
    });
  }
  return out;
}

export async function sharesOf(tx: Tx, aquariumId: string): Promise<AquariumShareView[]> {
  const rows = await tx.execute<{
    id: string;
    link_id: string;
    tenant_id: string;
    name: string;
    granted_at: string;
  }>(sql`
    select g.id, g.link_id, g.tenant_id, s.name, g.granted_at
    from aquarium_share_grants g join app_my_linked_shops() s on s.tenant_id = g.tenant_id
    where g.aquarium_id = ${aquariumId}::uuid and g.status = 'active'
    order by s.name, g.id`);
  return rows.map((r) => ({
    id: r.id,
    linkId: r.link_id,
    shop: { id: r.tenant_id, name: r.name },
    grantedAt: iso(r.granted_at),
  }));
}

/** The whole aquarium as its owner sees it, or null when the caller cannot see it. */
export async function aquariumDetail(tx: Tx, id: string, owner: boolean): Promise<AquariumDetail | null> {
  const r = (await aquariumRows(tx, sql`a.id = ${id}::uuid`))[0];
  if (!r) return null;
  const { water, withoutKnowledge } = await aquariumWater(tx, id);
  return {
    ...summary(r, water),
    equipment: await equipmentOf(tx, id),
    inhabitants: await inhabitantsOf(tx, id),
    water,
    withoutKnowledge,
    shares: owner ? await sharesOf(tx, id) : [],
  };
}

type TestRow = {
  id: string;
  aquarium_id: string;
  measured_at: string;
  method: TestMethod;
  notes: string | null;
  created_at: string;
  vals: { parameter: WaterParameter; value: number }[];
};

/** Water tests newest first; each value judged against the aquarium's range now. */
export async function testsOf(
  tx: Tx,
  aquariumId: string,
  q: { cursor?: string; limit: number },
  water?: TankParameterView[],
): Promise<{ items: CustomerTest[]; nextCursor: string | null }> {
  const cursor = idCursor(q.cursor);
  const ranges = new Map(
    (water ?? (await aquariumWater(tx, aquariumId)).water).map((w) => [w.parameter, w.range]),
  );
  const rows = await tx.execute<TestRow>(sql`
    select t.id, t.aquarium_id, t.measured_at, t.method, t.notes, t.created_at,
           coalesce(json_agg(json_build_object('parameter', r.parameter, 'value', r.value) order by r.parameter)
                    filter (where r.id is not null), '[]') as vals
    from customer_water_tests t left join customer_water_readings r on r.test_id = t.id
    where t.aquarium_id = ${aquariumId}::uuid
      ${cursor ? sql`and (t.measured_at, t.id) < (select measured_at, id from customer_water_tests where id = ${cursor}::uuid)` : sql``}
    group by t.id
    order by t.measured_at desc, t.id desc
    limit ${q.limit + 1}`);
  const page = rows.slice(0, q.limit);
  return {
    items: page.map((t) => ({
      id: t.id,
      aquariumId: t.aquarium_id,
      measuredAt: iso(t.measured_at),
      method: t.method,
      notes: t.notes,
      values: t.vals.map((v) => ({
        parameter: v.parameter,
        value: Number(v.value),
        unit: WATER_PARAMETERS[v.parameter].unit,
        evaluation: evaluateReading(Number(v.value), ranges.get(v.parameter) ?? null),
      })),
      createdAt: iso(t.created_at),
    })),
    nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
  };
}

export async function maintenanceOf(
  tx: Tx,
  aquariumId: string,
  q: { cursor?: string; limit: number },
): Promise<{ items: CustomerMaintenance[]; nextCursor: string | null }> {
  const cursor = idCursor(q.cursor);
  const rows = await tx.execute<{
    id: string;
    aquarium_id: string;
    task: MaintenanceTask;
    done_at: string;
    notes: string | null;
    reminder_id: string | null;
    created_at: string;
  }>(sql`
    select id, aquarium_id, task, done_at, notes, reminder_id, created_at from customer_maintenance_logs
    where aquarium_id = ${aquariumId}::uuid
      ${cursor ? sql`and (done_at, id) < (select done_at, id from customer_maintenance_logs where id = ${cursor}::uuid)` : sql``}
    order by done_at desc, id desc
    limit ${q.limit + 1}`);
  const page = rows.slice(0, q.limit);
  return {
    items: page.map((r) => ({
      id: r.id,
      aquariumId: r.aquarium_id,
      task: r.task,
      doneAt: iso(r.done_at),
      notes: r.notes,
      reminderId: r.reminder_id,
      createdAt: iso(r.created_at),
    })),
    nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
  };
}
