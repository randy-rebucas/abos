import {
  type AssistantKind,
  type AssistantSource,
  type EscalationFacts,
  type Permission,
  SYMPTOMS,
  type Symptom,
  WATER_PARAMETERS,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { TenantCtx } from '../common/tenant-scope.js';
import { tankWaterView } from '../tanks/water.js';

/** What a thread is about, checked against the business's records. */
export interface ThreadContext {
  tank: { id: string; code: string; name: string } | null;
  batch: { id: string; number: string; listingName: string } | null;
  species: { id: string; scientificName: string; commonName: string | null } | null;
  /** The branch whose prices and stock the consultant uses (Milestone 9b). */
  branch: { id: string; code: string; name: string } | null;
}

/** A source before it is numbered; `water` marks water records (environment statements cite one). */
export interface DraftSource extends Omit<AssistantSource, 'id'> {
  water: boolean;
}

const fmtDate = (v: string | Date) => new Date(v).toISOString().slice(0, 10);

async function has(tx: Tx, permissions: readonly Permission[]): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`
    select (${sql.join(
      permissions.map((p) => sql`app_has_permission(${p})`),
      sql` or `,
    )}) as ok`);
  return rows[0]?.ok ?? false;
}

async function feature(tx: Tx, key: string): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`select app_has_feature(${key}) as ok`);
  return rows[0]?.ok ?? false;
}

/** Validates the ids a new thread names and returns what they are. */
export async function resolveContext(
  tx: Tx,
  ctx: TenantCtx,
  ids: { tankId: string | null; batchId: string | null; speciesId: string | null; branchId?: string | null },
): Promise<ThreadContext> {
  let branch: ThreadContext['branch'] = null;
  if (ids.branchId) {
    branch = await loadBranch(tx, ctx, ids.branchId);
    if (!branch) throw new AppError('not_found', 'Branch not found.');
  }
  let tank: ThreadContext['tank'] = null;
  if (ids.tankId) {
    tank =
      (
        await tx.execute<{ id: string; code: string; name: string }>(sql`
          select id, code, name from tanks where tenant_id = ${ctx.tenantId}::uuid and id = ${ids.tankId}::uuid`)
      )[0] ?? null;
    if (!tank) throw new AppError('not_found', 'Tank not found.');
  }
  let batch: ThreadContext['batch'] = null;
  if (ids.batchId) {
    const r = (
      await tx.execute<{ id: string; number: string; listing_name: string }>(sql`
        select b.id, b.number, l.name as listing_name
        from livestock_batches b join species_listings l on l.tenant_id = b.tenant_id and l.id = b.listing_id
        where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${ids.batchId}::uuid`)
    )[0];
    if (!r) throw new AppError('not_found', 'Batch not found.');
    batch = { id: r.id, number: r.number, listingName: r.listing_name };
  }
  let species: ThreadContext['species'] = null;
  if (ids.speciesId) {
    const r = (
      await tx.execute<{ id: string; scientific_name: string; common: string | null }>(sql`
        select s.id, v.data->'fields'->>'scientificName' as scientific_name,
               v.data->'fields'->'commonNames'->>0 as common
        from species s
        join knowledge_versions v on v.entity_type = 'species' and v.entity_id = s.id and v.version = s.published_version
        where s.id = ${ids.speciesId}::uuid and s.status = 'published'`)
    )[0];
    if (!r) throw new AppError('not_found', 'Species not found in published knowledge.');
    species = { id: r.id, scientificName: r.scientific_name, commonName: r.common };
  }
  return { tank, batch, species, branch };
}

/** A branch the caller may see (RLS and branch access), or null. */
async function loadBranch(tx: Tx, ctx: TenantCtx, id: string): Promise<ThreadContext['branch']> {
  return (
    (
      await tx.execute<{ id: string; code: string; name: string }>(sql`
        select id, code, name from branches
        where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid and app_branch_visible(id)`)
    )[0] ?? null
  );
}

/** A saved thread's context, as it is now (a tank or batch is never deleted; a species may be unpublished). */
export async function loadContext(
  tx: Tx,
  ctx: TenantCtx,
  row: {
    tank_id: string | null;
    batch_id: string | null;
    species_id: string | null;
    branch_id?: string | null;
  },
): Promise<ThreadContext> {
  const tank = row.tank_id
    ? ((
        await tx.execute<{ id: string; code: string; name: string }>(sql`
          select id, code, name from tanks where tenant_id = ${ctx.tenantId}::uuid and id = ${row.tank_id}::uuid`)
      )[0] ?? null)
    : null;
  const b = row.batch_id
    ? (
        await tx.execute<{ id: string; number: string; listing_name: string }>(sql`
          select b.id, b.number, l.name as listing_name
          from livestock_batches b join species_listings l on l.tenant_id = b.tenant_id and l.id = b.listing_id
          where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${row.batch_id}::uuid`)
      )[0]
    : undefined;
  let species: ThreadContext['species'] = null;
  if (row.species_id) {
    const r = (
      await tx.execute<{ id: string; scientific_name: string; common: string | null }>(sql`
        select s.id, v.data->'fields'->>'scientificName' as scientific_name,
               v.data->'fields'->'commonNames'->>0 as common
        from species s
        join knowledge_versions v on v.entity_type = 'species' and v.entity_id = s.id and v.version = s.published_version
        where s.id = ${row.species_id}::uuid and s.status = 'published'`)
    )[0];
    species = r ? { id: r.id, scientificName: r.scientific_name, commonName: r.common } : null;
  }
  return {
    tank,
    batch: b ? { id: b.id, number: b.number, listingName: b.listing_name } : null,
    species,
    branch: row.branch_id ? await loadBranch(tx, ctx, row.branch_id) : null,
  };
}

/** Published species the thread is about: named, the batch's, and the tank's current livestock. */
export async function contextSpecies(
  tx: Tx,
  ctx: TenantCtx,
  c: ThreadContext,
): Promise<{ id: string; scientificName: string }[]> {
  const rows = await tx.execute<{ id: string; scientific_name: string }>(sql`
    with ids as (
      select ${c.species?.id ?? null}::uuid as id
      union
      select coalesce(b.species_id, l.species_id) from livestock_batches b
        join species_listings l on l.tenant_id = b.tenant_id and l.id = b.listing_id
        where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${c.batch?.id ?? null}::uuid
      union
      select coalesce(b.species_id, l.species_id) from livestock_positions p
        join livestock_batches b on b.tenant_id = p.tenant_id and b.id = p.batch_id
        join species_listings l on l.tenant_id = b.tenant_id and l.id = b.listing_id
        where p.tenant_id = ${ctx.tenantId}::uuid and p.tank_id = ${c.tank?.id ?? null}::uuid and p.on_hand > 0
    )
    select s.id, v.data->'fields'->>'scientificName' as scientific_name
    from ids join species s on s.id = ids.id and s.status = 'published'
    join knowledge_versions v on v.entity_type = 'species' and v.entity_id = s.id and v.version = s.published_version
    order by 2
    limit 6`);
  return rows.map((r) => ({ id: r.id, scientificName: r.scientific_name }));
}

const record = (
  title: string,
  detail: string,
  link: AssistantSource['link'],
  water = false,
): DraftSource => ({
  kind: 'record',
  title,
  detail,
  scope: null,
  documentId: null,
  version: null,
  references: [],
  link,
  photoId: null,
  water,
});

/**
 * The business's own records about the thread, as sources the model may cite. A kind of record is
 * included only when the person may read it (livestock, tanks, health), and only within the plan.
 * Free text that may name a medication (treatment reasons, notes on treatments) is never included.
 */
export async function recordSources(
  tx: Tx,
  ctx: TenantCtx,
  c: ThreadContext,
  assistant: AssistantKind,
): Promise<DraftSource[]> {
  const out: DraftSource[] = [];
  const canLivestock = await has(tx, ['livestock.read', 'livestock.manage']);
  const canTanks =
    (await feature(tx, 'tanks')) && (await has(tx, ['tanks.read', 'tanks.manage', 'tanks.maintain']));
  const canHealth =
    (await feature(tx, 'health')) && (await has(tx, ['health.read', 'health.record', 'health.treat']));

  if (c.batch && canLivestock) {
    const b = (
      await tx.execute<{
        number: string;
        listing_name: string;
        scientific_name: string | null;
        status: string;
        on_hand: number;
        acquired_on: string;
        quarantine_until: string | null;
        origin: string;
        places: string | null;
      }>(sql`
        select b.number, l.name as listing_name, l.scientific_name, b.status, b.on_hand, b.acquired_on::text,
               b.quarantine_until::text, b.origin,
               (select string_agg(coalesce(t.code, 'no tank') || ' (' || p.on_hand || ')', ', ' order by t.code)
                  from livestock_positions p left join tanks t on t.tenant_id = p.tenant_id and t.id = p.tank_id
                  where p.tenant_id = b.tenant_id and p.batch_id = b.id and p.on_hand > 0) as places
        from livestock_batches b join species_listings l on l.tenant_id = b.tenant_id and l.id = b.listing_id
        where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${c.batch.id}::uuid`)
    )[0];
    if (b) {
      out.push(
        record(
          `Batch ${b.number}`,
          [
            `${b.listing_name}${b.scientific_name ? ` (${b.scientific_name})` : ''}`,
            `${b.on_hand} alive`,
            `status ${b.status.replace(/_/g, ' ')}`,
            `acquired ${b.acquired_on} (${b.origin.replace(/_/g, ' ')})`,
            b.quarantine_until ? `quarantine until ${b.quarantine_until}` : null,
            b.places ? `in ${b.places}` : null,
          ]
            .filter(Boolean)
            .join('; '),
          { type: 'batch', id: c.batch.id },
        ),
      );
    }
  }

  if (c.tank && canTanks) {
    const t = (
      await tx.execute<{
        code: string;
        name: string;
        water_type: string;
        volume_liters: string | null;
        status: string;
      }>(sql`
        select code, name, water_type, volume_liters, status from tanks
        where tenant_id = ${ctx.tenantId}::uuid and id = ${c.tank.id}::uuid`)
    )[0];
    if (t) {
      const stock = await tx.execute<{ name: string; heads: number }>(sql`
        select min(l.name) as name, sum(p.on_hand)::int as heads
        from livestock_positions p
        join livestock_batches b on b.tenant_id = p.tenant_id and b.id = p.batch_id
        join species_listings l on l.tenant_id = b.tenant_id and l.id = b.listing_id
        where p.tenant_id = ${ctx.tenantId}::uuid and p.tank_id = ${c.tank.id}::uuid and p.on_hand > 0
        group by l.id order by 1 limit 12`);
      out.push(
        record(
          `Tank ${t.code} · ${t.name}`,
          [
            `${t.water_type}`,
            t.volume_liters ? `${Number(t.volume_liters)} litres` : 'volume not recorded',
            `status ${t.status}`,
            stock.length > 0
              ? `livestock now: ${stock.map((s) => `${s.name} (${s.heads})`).join(', ')}`
              : 'no livestock now',
          ].join('; '),
          { type: 'tank', id: c.tank.id },
        ),
      );
      const water = await tankWaterView(tx, ctx, c.tank.id);
      const lines = water.parameters
        .filter((p) => p.latest)
        .map((p) => {
          const l = p.latest!;
          const unit = p.parameter === 'ph' ? '' : WATER_PARAMETERS[p.parameter].unit;
          const range = p.range
            ? `safe range ${p.range.min}–${p.range.max}${unit ? ` ${unit}` : ''}`
            : 'no reference range';
          const verdict =
            l.evaluation === 'in_range'
              ? 'in range'
              : l.evaluation === 'no_reference'
                ? 'no reference'
                : l.evaluation === 'low'
                  ? 'LOW'
                  : 'HIGH';
          return `${p.name}: ${l.value}${unit ? ` ${unit}` : ''} (${range}; ${verdict}; measured ${l.measuredAt.slice(0, 16).replace('T', ' ')} UTC)`;
        });
      out.push(
        record(
          `Water in tank ${t.code}, latest readings`,
          lines.length > 0 ? lines.join('\n') : 'No water tests recorded for this tank.',
          { type: 'water', id: c.tank.id },
          true,
        ),
      );
    }
  }

  if (assistant === 'health' && canHealth && (c.batch || c.tank)) {
    const where = sql`o.tenant_id = ${ctx.tenantId}::uuid and (
      o.batch_id = ${c.batch?.id ?? null}::uuid or o.tank_id = ${c.tank?.id ?? null}::uuid)`;
    const obs = await tx.execute<{
      id: string;
      number: string;
      observed_at: string;
      severity: string;
      symptoms: Symptom[];
      affected_count: number | null;
      notes: string | null;
    }>(sql`
      select o.id, o.number, o.observed_at, o.severity, o.symptoms, o.affected_count, o.notes
      from health_observations o
      where ${where} and o.observed_at > now() - interval '30 days'
      order by o.observed_at desc limit 5`);
    for (const o of obs) {
      out.push(
        record(
          `Health observation ${o.number}`,
          [
            `${fmtDate(o.observed_at)}, ${o.severity}`,
            o.symptoms.length > 0 ? `signs: ${o.symptoms.map((s) => SYMPTOMS[s] ?? s).join(', ')}` : null,
            o.affected_count !== null ? `${o.affected_count} affected` : null,
            o.notes ? `notes: ${o.notes}` : null,
          ]
            .filter(Boolean)
            .join('; '),
          { type: 'observation', id: o.id },
        ),
      );
    }
    const deaths = await tx.execute<{ d30: number; d72: number; causes: string | null }>(sql`
      select coalesce(sum(m.quantity), 0)::int as d30,
             coalesce(sum(m.quantity) filter (where m.created_at > now() - interval '72 hours'), 0)::int as d72,
             string_agg(distinct m.cause, ', ') as causes
      from livestock_mortalities m
      where m.tenant_id = ${ctx.tenantId}::uuid and m.voided_at is null
        and m.occurred_on > current_date - 30
        and (m.batch_id = ${c.batch?.id ?? null}::uuid or m.tank_id = ${c.tank?.id ?? null}::uuid)`);
    const d = deaths[0]!;
    out.push(
      record(
        'Deaths in the last 30 days',
        d.d30 === 0
          ? 'No deaths recorded in the last 30 days.'
          : `${d.d30} recorded in the last 30 days, ${d.d72} of them in the last 72 hours; causes recorded: ${(d.causes ?? 'unknown').replace(/_/g, ' ')}.`,
        c.batch ? { type: 'batch', id: c.batch.id } : null,
      ),
    );
    const active = await tx.execute<{ number: string; started_at: string }>(sql`
      select distinct t.number, t.started_at from livestock_treatments t
      left join treatment_batches tb on tb.tenant_id = t.tenant_id and tb.treatment_id = t.id
      where t.tenant_id = ${ctx.tenantId}::uuid and t.status = 'active'
        and (tb.batch_id = ${c.batch?.id ?? null}::uuid or t.tank_id = ${c.tank?.id ?? null}::uuid)
      order by t.started_at desc limit 3`);
    for (const t of active) {
      out.push(
        record(
          `Treatment ${t.number} in progress`,
          `A treatment recorded by the shop has been in progress since ${fmtDate(t.started_at)}. Its details are not shown to the assistant.`,
          null,
        ),
      );
    }
  }
  return out;
}

/** What the records say about urgency, for the escalation floor (health assistant). */
export async function escalationFacts(tx: Tx, ctx: TenantCtx, c: ThreadContext): Promise<EscalationFacts> {
  if (!c.batch && !c.tank) return { deaths72h: 0, worstSeverity7d: null };
  const rows = await tx.execute<{ d72: number; worst: number | null }>(sql`
    select
      (select coalesce(sum(m.quantity), 0)::int from livestock_mortalities m
        where m.tenant_id = ${ctx.tenantId}::uuid and m.voided_at is null and m.created_at > now() - interval '72 hours'
          and (m.batch_id = ${c.batch?.id ?? null}::uuid or m.tank_id = ${c.tank?.id ?? null}::uuid)) as d72,
      (select max(case o.severity when 'severe' then 3 when 'moderate' then 2 else 1 end) from health_observations o
        where o.tenant_id = ${ctx.tenantId}::uuid and o.observed_at > now() - interval '7 days'
          and (o.batch_id = ${c.batch?.id ?? null}::uuid or o.tank_id = ${c.tank?.id ?? null}::uuid)) as worst`);
  const r = rows[0]!;
  return {
    deaths72h: r.d72,
    worstSeverity7d: r.worst === 3 ? 'severe' : r.worst === 2 ? 'moderate' : r.worst === 1 ? 'mild' : null,
  };
}

/** The batch a proposed observation would be recorded on (in the thread's tank, when it names one). */
export async function proposalBatch(
  tx: Tx,
  ctx: TenantCtx,
  c: ThreadContext,
): Promise<{ id: string; onHand: number; tankId: string | null } | null> {
  if (!c.batch) return null;
  const rows = await tx.execute<{ on_hand: number; status: string; in_tank: boolean }>(sql`
    select b.on_hand, b.status,
           exists (select 1 from livestock_positions p where p.tenant_id = b.tenant_id and p.batch_id = b.id
                   and p.tank_id = ${c.tank?.id ?? null}::uuid and p.on_hand > 0) as in_tank
    from livestock_batches b where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${c.batch.id}::uuid`);
  const r = rows[0];
  if (!r || r.status === 'depleted') return null;
  return { id: c.batch.id, onHand: r.on_hand, tankId: r.in_tank ? c.tank!.id : null };
}
