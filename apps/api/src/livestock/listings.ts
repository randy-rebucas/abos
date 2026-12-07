import { Body, Controller, Delete, Get, Inject, Injectable, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  createListingRequest,
  LISTING_IMAGES_MAX,
  listingQuery,
  PRODUCT_IMAGE_MAX_BYTES,
  type SpeciesListing,
  updateListingRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { sniffImage } from '../catalog/products.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { publishedSpecies } from '../knowledge/species.js';
import { idCursor, iso, LIVESTOCK, LIVESTOCK_READ, LivestockLedger } from './common.js';

/**
 * Species listings: what a shop sells (spec §3.3), such as "Neon tetra, 2–3 cm", with a shelf price.
 * A listing links to a published global species when there is one, or names its own (D-8).
 */
@Injectable()
export class ListingsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LivestockLedger) private readonly ledger: LivestockLedger,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  list(req: AppRequest, q: z.infer<typeof listingQuery>) {
    const cursor = idCursor(q.cursor);
    return this.scope.run(
      req,
      LIVESTOCK_READ,
      async (tx, ctx) => {
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const rows = await loadListings(tx, ctx, {
          where: sql`
            ${q.group ? sql`and l.species_group = ${q.group}` : sql``}
            ${q.status ? sql`and l.status = ${q.status}` : sql``}
            ${term ? sql`and (l.name ilike ${term} or l.code ilike ${term} or l.scientific_name ilike ${term} or s.scientific_name ilike ${term})` : sql``}
            ${cursor ? sql`and l.id < ${cursor}::uuid` : sql``}`,
          limit: q.limit + 1,
        });
        const currency = await this.ledger.currency(tx, ctx);
        const page = rows.slice(0, q.limit);
        const images = await this.imagesOf(tx, ctx, page.map((r) => r.id));
        return {
          items: page.map((r) => toListing(r, currency, images.get(r.id) ?? [])),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      LIVESTOCK,
    );
  }

  get(req: AppRequest, id: string): Promise<SpeciesListing> {
    return this.scope.run(req, LIVESTOCK_READ, (tx, ctx) => this.one(tx, ctx, id), LIVESTOCK);
  }

  create(req: AppRequest, input: z.infer<typeof createListingRequest>): Promise<SpeciesListing> {
    return this.scope.run(
      req,
      'livestock.manage',
      async (tx, ctx) => this.one(tx, ctx, await this.createIn(tx, ctx, input)),
      LIVESTOCK,
    );
  }

  /** Inserts a listing inside the caller's transaction (also used by the spreadsheet import); returns its id. */
  async createIn(tx: Tx, ctx: TenantCtx, input: z.infer<typeof createListingRequest>): Promise<string> {
    let group = input.group;
    if (input.speciesId) {
      const s = await publishedSpecies(tx, input.speciesId);
      if (!s || s.archived) throw new AppError('not_found', 'That species is not published.');
      group ??= s.group;
    }
    const rows = await tx.execute<{ id: string }>(sql`
      insert into species_listings (tenant_id, code, name, species_id, scientific_name, species_group, size_grade,
                                    price, tax_class, individual_tracking, description)
      values (${ctx.tenantId}::uuid, ${input.code}, ${input.name}, ${input.speciesId}::uuid, ${input.scientificName},
              ${group!}, ${input.sizeGrade}, ${input.price}, ${input.taxClass}, ${input.individualTracking},
              ${input.description})
      returning id`);
    const id = rows[0]!.id;
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'species_listing.created',
      entityType: 'species_listing',
      entityId: id,
      metadata: { code: input.code, speciesId: input.speciesId, price: input.price },
      ip: ctx.ip,
    });
    return id;
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateListingRequest>): Promise<SpeciesListing> {
    return this.scope.run(
      req,
      'livestock.manage',
      async (tx, ctx) => {
        const cur = await this.one(tx, ctx, id);
        if (input.speciesId) {
          const s = await publishedSpecies(tx, input.speciesId);
          if (!s || (s.archived && input.speciesId !== cur.speciesId))
            throw new AppError('not_found', 'That species is not published.');
        }
        const linked = input.speciesId !== undefined ? input.speciesId : cur.speciesId;
        const ownName = input.scientificName !== undefined ? input.scientificName : null;
        if (linked !== null && ownName !== null)
          throw new AppError('validation_failed', 'A linked species has its own scientific name.');
        if (input.individualTracking !== undefined && input.individualTracking !== cur.individualTracking) {
          const b = await tx.execute<{ n: string }>(
            sql`select count(*) as n from livestock_batches where tenant_id = ${ctx.tenantId}::uuid and listing_id = ${id}::uuid`,
          );
          if (Number(b[0]!.n) > 0)
            throw new AppError(
              'invalid_status',
              'Individual tracking is fixed once the listing has batches.',
            );
        }
        const cols: Record<keyof typeof input, string> = {
          code: 'code',
          name: 'name',
          speciesId: 'species_id',
          scientificName: 'scientific_name',
          group: 'species_group',
          sizeGrade: 'size_grade',
          price: 'price',
          taxClass: 'tax_class',
          individualTracking: 'individual_tracking',
          description: 'description',
          status: 'status',
        };
        const sets = (Object.keys(input) as (keyof typeof input)[])
          .filter((k) => input[k] !== undefined)
          .map((k) => sql`${sql.identifier(cols[k])} = ${input[k]}`);
        // Linking a species clears the shop's own scientific name.
        if (input.speciesId && input.scientificName === undefined) sets.push(sql`scientific_name = null`);
        if (sets.length > 0)
          await tx.execute(sql`
            update species_listings set ${sql.join(sets, sql`, `)}
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'species_listing.updated',
          entityType: 'species_listing',
          entityId: id,
          metadata: {
            fields: Object.keys(input),
            ...(input.price !== undefined && { price: { from: cur.price, to: input.price } }),
          },
          ip: ctx.ip,
        });
        return this.one(tx, ctx, id);
      },
      LIVESTOCK,
    );
  }

  private async one(tx: Tx, ctx: TenantCtx, id: string): Promise<SpeciesListing> {
    const rows = await loadListings(tx, ctx, { where: sql`and l.id = ${id}::uuid`, limit: 1 });
    if (!rows[0]) throw new AppError('not_found');
    const images = await this.imagesOf(tx, ctx, [id]);
    return toListing(rows[0], await this.ledger.currency(tx, ctx), images.get(id) ?? []);
  }

  /** Adds a catalog picture (JPEG, PNG or WebP, checked by its bytes) to a listing. */
  uploadImage(req: AppRequest, listingId: string, body: unknown): Promise<SpeciesListing> {
    if (!this.storage.configured)
      throw new AppError('provider_not_configured', 'File storage is not set up on the server.');
    const declared = String(req.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim();
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > PRODUCT_IMAGE_MAX_BYTES)
      throw new AppError('image_invalid');
    const type = sniffImage(body);
    if (!type || type !== declared) throw new AppError('image_invalid');
    return this.scope.run(
      req,
      'livestock.manage',
      async (tx, ctx) => {
        const found = await tx.execute<{ n: string }>(sql`
          select (select count(*) from species_listing_images i
                  where i.tenant_id = ${ctx.tenantId}::uuid and i.listing_id = l.id) as n
          from species_listings l where l.tenant_id = ${ctx.tenantId}::uuid and l.id = ${listingId}::uuid
          for update of l`);
        if (!found[0]) throw new AppError('not_found');
        const n = Number(found[0].n);
        if (n >= LISTING_IMAGES_MAX)
          throw new AppError('validation_failed', `A listing can have at most ${LISTING_IMAGES_MAX} images.`);
        const key = StorageService.tenantKey(
          ctx.tenantId,
          'listings',
          listingId,
          `${crypto.randomUUID()}.${type.split('/')[1]!}`,
        );
        await this.storage.put(key, body, type);
        try {
          const rows = await tx.execute<{ id: string }>(sql`
            insert into species_listing_images (tenant_id, listing_id, storage_key, content_type, size_bytes, sort_order)
            values (${ctx.tenantId}::uuid, ${listingId}::uuid, ${key}, ${type}, ${body.length}, ${n})
            returning id`);
          await appendAudit(tx, {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: 'species_listing.image_added',
            entityType: 'species_listing',
            entityId: listingId,
            metadata: { imageId: rows[0]!.id, sizeBytes: body.length },
            ip: ctx.ip,
          });
          return await this.one(tx, ctx, listingId);
        } catch (e) {
          await this.storage.remove(key);
          throw e;
        }
      },
      LIVESTOCK,
    );
  }

  async removeImage(req: AppRequest, imageId: string): Promise<SpeciesListing> {
    let key: string | null = null;
    const result = await this.scope.run(
      req,
      'livestock.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ listing_id: string; storage_key: string }>(sql`
          delete from species_listing_images
          where tenant_id = ${ctx.tenantId}::uuid and id = ${imageId}::uuid
          returning listing_id, storage_key`);
        const img = rows[0];
        if (!img) throw new AppError('not_found');
        key = img.storage_key;
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'species_listing.image_removed',
          entityType: 'species_listing',
          entityId: img.listing_id,
          metadata: { imageId },
          ip: ctx.ip,
        });
        return this.one(tx, ctx, img.listing_id);
      },
      LIVESTOCK,
    );
    // After commit: a failed delete leaves an orphan file, never a row without its file.
    if (key) await this.storage.remove(key);
    return result;
  }

  private async imagesOf(tx: Tx, ctx: TenantCtx, listingIds: string[]): Promise<Map<string, SpeciesListing['images']>> {
    const out = new Map<string, SpeciesListing['images']>();
    if (listingIds.length === 0) return out;
    const rows = await tx.execute<{
      id: string;
      listing_id: string;
      storage_key: string;
      content_type: string;
      size_bytes: number;
      sort_order: number;
    }>(sql`
      select id, listing_id, storage_key, content_type, size_bytes, sort_order from species_listing_images
      where tenant_id = ${ctx.tenantId}::uuid
        and listing_id in (${sql.join(listingIds.map((i) => sql`${i}::uuid`), sql`, `)})
      order by sort_order, id`);
    for (const r of rows) {
      const list = out.get(r.listing_id) ?? [];
      list.push({
        id: r.id,
        url: (await this.storage.signedUrl(r.storage_key)) ?? '',
        contentType: r.content_type,
        sizeBytes: Number(r.size_bytes),
        sortOrder: Number(r.sort_order),
      });
      out.set(r.listing_id, list);
    }
    return out;
  }
}

interface ListingRow extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  species_id: string | null;
  scientific_name: string | null;
  common_name: string | null;
  species_group: SpeciesListing['group'];
  size_grade: string | null;
  price: string;
  tax_class: SpeciesListing['taxClass'];
  individual_tracking: boolean;
  description: string | null;
  status: SpeciesListing['status'];
  on_hand: string;
  saleable: string;
  created_at: string;
  updated_at: string;
}

async function loadListings(
  tx: Tx,
  ctx: TenantCtx,
  opts: { where: ReturnType<typeof sql>; limit: number },
): Promise<ListingRow[]> {
  // The species' names come from its published version, as businesses never see drafts.
  return tx.execute<ListingRow>(sql`
    select l.id, l.code, l.name, l.species_id,
           coalesce(v.data->'fields'->>'scientificName', l.scientific_name) as scientific_name,
           v.data->'fields'->'commonNames'->>0 as common_name,
           l.species_group, l.size_grade, l.price, l.tax_class, l.individual_tracking, l.description, l.status,
           coalesce(b.on_hand, 0) as on_hand, coalesce(b.saleable, 0) as saleable, l.created_at, l.updated_at
    from species_listings l
    left join species s on s.id = l.species_id
    left join knowledge_versions v on v.entity_type = 'species' and v.entity_id = s.id and v.version = s.published_version
    left join (select lb.listing_id, sum(lb.on_hand) as on_hand,
                      sum(lb.on_hand) filter (where lb.status = 'saleable') as saleable
               from livestock_batches lb where lb.tenant_id = ${ctx.tenantId}::uuid group by lb.listing_id) b
      on b.listing_id = l.id
    where l.tenant_id = ${ctx.tenantId}::uuid ${opts.where}
    order by l.id desc
    limit ${opts.limit}`);
}

function toListing(r: ListingRow, currency: string, images: SpeciesListing['images']): SpeciesListing {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    speciesId: r.species_id,
    scientificName: r.scientific_name,
    commonName: r.common_name,
    group: r.species_group,
    sizeGrade: r.size_grade,
    price: Number(r.price),
    currency,
    taxClass: r.tax_class,
    individualTracking: r.individual_tracking,
    description: r.description,
    status: r.status,
    onHand: Number(r.on_hand),
    saleable: Number(r.saleable),
    images,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

@Controller('livestock/listings')
export class ListingsController {
  constructor(@Inject(ListingsService) private readonly svc: ListingsService) {}

  @Get()
  list(@Query(new ZodPipe(listingQuery)) q: z.infer<typeof listingQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  create(
    @Body(new ZodPipe(createListingRequest)) body: z.infer<typeof createListingRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Post(':id/images')
  uploadImage(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.uploadImage(req, id, req.body);
  }

  @Delete('images/:imageId')
  removeImage(@Param('imageId', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.removeImage(req, id);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateListingRequest)) body: z.infer<typeof updateListingRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }
}
