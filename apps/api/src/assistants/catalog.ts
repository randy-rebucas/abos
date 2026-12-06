import {
  type CatalogEntry,
  CONSULTANT_MAX_LISTINGS,
  CONSULTANT_MAX_PRODUCTS,
  mentionsMedication,
  SPECIES_GROUPS,
  type SpeciesGroup,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { TenantCtx } from '../common/tenant-scope.js';

/**
 * What the aquarium consultant may put on a shopping list (Milestone 9b, ADR-035): the business's
 * active products and services, and the species listings it sells, with the price and stock at the
 * thread's branch (or across the business when no branch is chosen). Products are ranked by how well
 * they match the question and the usual equipment of an aquarium, so a filter or heater is offered
 * even when the person did not name one. Medication and treatment products are never offered.
 */

/** Words that find the usual equipment and supplies of a new aquarium. */
const EQUIPMENT_WORDS =
  'aquarium tank stand cabinet filter sponge canister heater thermometer light lighting led substrate gravel sand soil rock stone driftwood wood decor background lid cover pump air airstone tubing co2 fertilizer conditioner dechlorinator bacteria test kit food flakes pellets net siphon cleaner scraper salt refractometer skimmer powerhead';

/** Search words: letters and digits only, so the text is safe in a tsquery. */
export function searchWords(text: string, extra = ''): string[] {
  const words = `${text} ${extra}`.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return [...new Set(words)].slice(0, 120);
}

export interface CatalogSource {
  entry: CatalogEntry;
  /** The entry as the model reads it. */
  detail: string;
  title: string;
}

const money = (v: number, currency: string) =>
  `${currency} ${(v / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

type Range = { min: number; max: number } | null;
const range = (r: Range, unit: string) => (r ? `${r.min}–${r.max}${unit}` : null);

/** The catalog sources for a question, products (C) first, then listings (L). */
export async function catalogSources(
  tx: Tx,
  ctx: TenantCtx,
  question: string,
  branchId: string | null,
  currency: string,
): Promise<CatalogSource[]> {
  const productQuery = searchWords(question, EQUIPMENT_WORDS).join(' | ');
  const listingQuery = searchWords(question).join(' | ') || 'fish';
  // Stock locations counted: the branch's, or every one the person may see.
  const warehouses = branchId
    ? sql`select id from warehouses where tenant_id = ${ctx.tenantId}::uuid and branch_id = ${branchId}::uuid`
    : sql`select id from warehouses where tenant_id = ${ctx.tenantId}::uuid`;

  const products = await tx.execute<{
    variant_id: string;
    sku: string;
    product_name: string;
    variant_name: string | null;
    kind: 'product' | 'service';
    stock_unit: string;
    category: string | null;
    brand: string | null;
    price: string;
    on_hand: string | null;
    rank: number;
  }>(sql`
    with v as (
      select pv.id as variant_id, pv.sku, p.name as product_name, pv.name as variant_name, p.kind, p.stock_unit,
             c.name as category, p.brand,
             coalesce(${branchId ? sql`(select bp.price from variant_branch_prices bp where bp.variant_id = pv.id and bp.branch_id = ${branchId}::uuid)` : sql`null`}, pv.price) as price,
             case when p.kind = 'service' then null else
               coalesce((select sum(b.on_hand) from inventory_balances b
                         where b.tenant_id = pv.tenant_id and b.variant_id = pv.id and b.warehouse_id in (${warehouses})), 0)
             end as on_hand,
             ts_rank(
               to_tsvector('simple', concat_ws(' ', p.name, pv.name, p.description, p.brand, c.name)),
               to_tsquery('simple', ${productQuery})) as rank
      from product_variants pv
      join products p on p.tenant_id = pv.tenant_id and p.id = pv.product_id
      left join product_categories c on c.tenant_id = p.tenant_id and c.id = p.category_id
      where pv.tenant_id = ${ctx.tenantId}::uuid and pv.status = 'active' and p.status = 'active'
    )
    select * from v where rank > 0
    order by rank desc, (coalesce(on_hand, 1) > 0) desc, product_name, sku
    limit ${CONSULTANT_MAX_PRODUCTS * 2}`);

  const listings = await tx.execute<{
    listing_id: string;
    code: string;
    name: string;
    species_id: string | null;
    scientific_name: string | null;
    species_group: SpeciesGroup;
    size_grade: string | null;
    price: string;
    saleable: string;
    fields: {
      commonNames?: string[];
      waterType?: string | null;
      temperature?: Range;
      ph?: Range;
      adultSizeCm?: number | null;
      minTankLiters?: number | null;
      temperament?: string | null;
      diet?: string | null;
      minGroupSize?: number | null;
      careLevel?: string | null;
      reefSafe?: boolean | null;
    } | null;
    rank: number;
  }>(sql`
    select l.id as listing_id, l.code, l.name, l.species_id, coalesce(v.data->'fields'->>'scientificName', l.scientific_name) as scientific_name,
           l.species_group, l.size_grade, l.price,
           coalesce((select sum(b.on_hand) from livestock_batches b
                     where b.tenant_id = l.tenant_id and b.listing_id = l.id and b.status = 'saleable'
                       and b.warehouse_id in (${warehouses})), 0) as saleable,
           v.data->'fields' as fields,
           ts_rank(
             to_tsvector('simple', concat_ws(' ', l.name, l.scientific_name, l.description, l.species_group,
               v.data->'fields'->>'scientificName', v.data->'fields'->>'commonNames')),
             to_tsquery('simple', ${listingQuery})) as rank
    from species_listings l
    left join species s on s.id = l.species_id and s.status = 'published'
    left join knowledge_versions v on v.entity_type = 'species' and v.entity_id = s.id and v.version = s.published_version
    where l.tenant_id = ${ctx.tenantId}::uuid and l.status = 'active'
    order by rank desc, (select count(*) from livestock_batches b where b.tenant_id = l.tenant_id and b.listing_id = l.id and b.status = 'saleable') > 0 desc, l.name, l.code
    limit ${CONSULTANT_MAX_LISTINGS}`);

  const out: CatalogSource[] = [];
  for (const p of products) {
    const name = p.variant_name ? `${p.product_name} (${p.variant_name})` : p.product_name;
    if (mentionsMedication(name)) continue;
    if (out.length >= CONSULTANT_MAX_PRODUCTS) break;
    const id = `C${out.length + 1}`;
    const price = Number(p.price);
    const onHand = p.on_hand === null ? null : Number(p.on_hand);
    out.push({
      title: `${p.sku} ${name}`,
      detail: [
        `SKU ${p.sku}: ${name}`,
        p.brand ? `brand ${p.brand}` : null,
        p.category ? `category ${p.category}` : null,
        `price ${money(price, currency)} per ${p.stock_unit}`,
        p.kind === 'service'
          ? 'a service'
          : onHand !== null && onHand > 0
            ? `${onHand} in stock`
            : 'out of stock',
      ]
        .filter(Boolean)
        .join('; '),
      entry: {
        id,
        kind: 'product',
        variantId: p.variant_id,
        listingId: null,
        speciesId: null,
        sku: p.sku,
        name,
        price,
        productKind: p.kind,
        onHand,
        group: null,
      },
    });
  }
  let n = 0;
  for (const l of listings) {
    if (mentionsMedication(l.name)) continue;
    const id = `L${++n}`;
    const f = l.fields;
    const price = Number(l.price);
    const saleable = Number(l.saleable);
    const facts = f
      ? [
          f.waterType,
          range(f.temperature ?? null, ' °C'),
          range(f.ph ?? null, ' pH'),
          f.adultSizeCm ? `adult size ${f.adultSizeCm} cm` : null,
          f.minTankLiters ? `minimum tank ${f.minTankLiters} L` : null,
          f.temperament,
          f.diet,
          f.minGroupSize ? `groups of at least ${f.minGroupSize}` : null,
          f.careLevel ? `care level ${f.careLevel}` : null,
          f.reefSafe === true ? 'reef safe' : f.reefSafe === false ? 'not reef safe' : null,
        ].filter(Boolean)
      : [];
    out.push({
      title: `${l.code} ${l.name}`,
      detail: [
        `Listing ${l.code}: ${l.name}${l.size_grade ? `, size ${l.size_grade}` : ''}`,
        l.scientific_name ? `species ${l.scientific_name}` : null,
        SPECIES_GROUPS[l.species_group],
        `price ${money(price, currency)} each`,
        saleable > 0 ? `${saleable} saleable` : 'none saleable now',
        f
          ? `published species facts: ${facts.length > 0 ? facts.join(', ') : 'none yet'}`
          : 'no published species knowledge',
      ]
        .filter(Boolean)
        .join('; '),
      entry: {
        id,
        kind: 'listing',
        variantId: null,
        listingId: l.listing_id,
        speciesId: l.species_id,
        sku: l.code,
        name: l.name,
        price,
        productKind: 'livestock',
        onHand: saleable,
        group: l.species_group,
      },
    });
  }
  return out;
}
