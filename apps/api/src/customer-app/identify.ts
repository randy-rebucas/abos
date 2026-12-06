import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { ContentPart } from '@abos/ai-sdk';
import {
  AI_PHOTO_UNUSED_HOURS,
  type AiPhoto,
  type CustomerIdentification,
  customerIdentifyRequest,
  cursorQuery,
  finalizeIdentification,
  type IdentificationOutcome,
  type ModelIdentification,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import { encodePhoto } from '../common/photos.js';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  CUSTOMER_IDENTIFY_PROMPT_VERSION,
  identificationRequest,
  speciesByNames,
} from '../livestock/identification.js';
import { CustomerAiRunner } from './ai-runner.js';
import { type CustomerCtx, customerAudit, CustomerScope, idCursor, iso } from './common.js';

type PhotoRow = {
  id: string;
  storage_key: string;
  width: number;
  height: number;
  size_bytes: number;
  expires_at: string;
  deleted_at: string | null;
};

interface Prepared {
  identificationId: string;
  photos: PhotoRow[];
  aquarium: { id: string; name: string; water_type: 'freshwater' | 'brackish' | 'marine' } | null;
  waterType: 'freshwater' | 'brackish' | 'marine' | null;
  body: z.infer<typeof customerIdentifyRequest>;
}

/**
 * Fish identification in the customer app (Milestone 10b, ADR-037): the same model request and the
 * same rules as the shop's (ADR-033), worded for a keeper, on a linked shop's credits. Photos are
 * re-encoded without metadata and stored under the customer's own key; they and the result are
 * the customer's, invisible to the shop.
 */
@Injectable()
export class CustomerIdentifyService {
  constructor(
    @Inject(CustomerScope) private readonly scope: CustomerScope,
    @Inject(CustomerAiRunner) private readonly ai: CustomerAiRunner,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  async uploadPhoto(req: AppRequest, body: unknown): Promise<AiPhoto> {
    if (!this.storage.configured)
      throw new AppError('provider_not_configured', 'File storage is not set up on the server.');
    const photo = await encodePhoto(req, body);
    return this.scope.run(
      req,
      async (tx, ctx) => {
        const key = ['users', ctx.userId, 'ai-photos', `${crypto.randomUUID()}.jpg`].join('/');
        const rows = await tx.execute<PhotoRow>(sql`
          insert into customer_ai_photos (owner_user_id, storage_key, size_bytes, width, height, sha256, expires_at)
          values (${ctx.userId}::uuid, ${key}, ${photo.data.length}, ${photo.width}, ${photo.height}, ${photo.sha256},
                  now() + make_interval(hours => ${AI_PHOTO_UNUSED_HOURS}))
          returning id, storage_key, width, height, size_bytes, expires_at, deleted_at`);
        await this.storage.put(key, photo.data, 'image/jpeg');
        try {
          await customerAudit(tx, ctx, 'customer_ai.photo_uploaded', 'customer_ai_photo', rows[0]!.id, {
            sizeBytes: photo.data.length,
          });
          return await this.photoView(rows[0]!);
        } catch (e) {
          await this.storage.remove(key);
          throw e;
        }
      },
      { verified: true },
    );
  }

  identify(req: AppRequest, body: z.infer<typeof customerIdentifyRequest>): Promise<CustomerIdentification> {
    return this.ai.run<Prepared, ModelIdentification, CustomerIdentification>(
      req,
      body.linkId,
      'identification',
      {
        provider: 'anthropic',
        promptVersion: CUSTOMER_IDENTIFY_PROMPT_VERSION,
        subjectType: 'customer_identification',
        prepare: async (tx, ctx) => {
          if (!this.storage.configured)
            throw new AppError('provider_not_configured', 'File storage is not set up on the server.');
          const photos = await tx.execute<PhotoRow & { identification_id: string | null }>(sql`
            select id, storage_key, width, height, size_bytes, expires_at, deleted_at, identification_id
            from customer_ai_photos
            where owner_user_id = ${ctx.userId}::uuid and id in (${sql.join(
              body.photoIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`);
          if (photos.length !== body.photoIds.length) throw new AppError('not_found', 'Photo not found.');
          if (
            photos.some(
              (p) =>
                p.identification_id !== null || p.deleted_at !== null || new Date(p.expires_at) <= new Date(),
            )
          )
            throw new AppError('photo_unavailable');
          let aquarium: Prepared['aquarium'] = null;
          if (body.aquariumId) {
            aquarium =
              (
                await tx.execute<NonNullable<Prepared['aquarium']>>(sql`
                  select id, name, water_type from customer_aquariums
                  where id = ${body.aquariumId}::uuid and owner_user_id = ${ctx.userId}::uuid`)
              )[0] ?? null;
            if (!aquarium) throw new AppError('not_found', 'Aquarium not found.');
          }
          const id = (await tx.execute<{ id: string }>(sql`select app_uuid_v7() as id`))[0]!.id;
          return {
            identificationId: id,
            photos: body.photoIds.map((pid) => photos.find((p) => p.id === pid)!),
            aquarium,
            waterType: body.waterType ?? aquarium?.water_type ?? null,
            body,
          };
        },
        call: async (p, clearance) => {
          const images: ContentPart[] = [];
          for (const photo of p.photos) {
            const data = await this.storage.get(photo.storage_key);
            if (!data) throw new AppError('photo_unavailable');
            images.push({ type: 'image', mediaType: 'image/jpeg', data });
          }
          const res = await this.ai.gateway.generate(
            identificationRequest(
              clearance.model,
              clearance.effort,
              {
                photos: p.photos.length,
                origin: null,
                waterType: p.waterType,
                tankName: p.aquarium?.name ?? null,
                notes: p.body.notes,
              },
              images,
              'customer',
            ),
          );
          return { value: res.output, usage: res.usage };
        },
        finish: async (tx, ctx, output, meta, p) => {
          const names = output.candidates.flatMap((c) => [
            c.scientificName,
            ...c.lookAlikes.map((l) => l.scientificName),
          ]);
          const known = await speciesByNames(tx, names);
          const outcome = finalizeIdentification(output, (n) => known.get(n) ?? null, {
            waterType: p.waterType,
            audience: 'customer',
          });
          const top = outcome.candidates[0] ?? null;
          await tx.execute(sql`
            insert into customer_identifications (id, owner_user_id, shop_tenant_id, ai_request_id, aquarium_id, status,
              top_scientific_name, top_confidence, photo_count, water_type, notes, model, prompt_version, result)
            values (${p.identificationId}::uuid, ${ctx.userId}::uuid, ${meta.clearance.shop.id}::uuid, ${meta.requestId}::uuid,
              ${p.aquarium?.id ?? null}::uuid, ${outcome.status}, ${top?.scientificName ?? null},
              ${top ? top.confidence.toFixed(3) : null}, ${p.photos.length}, ${p.waterType}, ${p.body.notes},
              ${meta.model}, ${CUSTOMER_IDENTIFY_PROMPT_VERSION}, ${JSON.stringify(outcome)}::jsonb)`);
          await tx.execute(sql`
            update customer_ai_photos set identification_id = ${p.identificationId}::uuid
            where owner_user_id = ${ctx.userId}::uuid and id in (${sql.join(
              p.photos.map((x) => sql`${x.id}::uuid`),
              sql`, `,
            )})`);
          await customerAudit(
            tx,
            ctx,
            'customer_ai.identified',
            'customer_identification',
            p.identificationId,
            {
              shopId: meta.clearance.shop.id,
              status: outcome.status,
              photos: p.photos.length,
            },
          );
          return this.load(tx, ctx, p.identificationId);
        },
      },
    );
  }

  list(req: AppRequest, q: z.infer<typeof cursorQuery>) {
    return this.scope.run(req, async (tx, ctx) => {
      const cursor = idCursor(q.cursor);
      const rows = await tx.execute<{
        id: string;
        status: CustomerIdentification['status'];
        top_scientific_name: string | null;
        top_confidence: string | null;
        common: string | null;
        photo_count: number;
        created_at: string;
      }>(sql`
        select id, status, top_scientific_name, top_confidence, photo_count, created_at,
               result->'candidates'->0->'commonNames'->>0 as common
        from customer_identifications
        where owner_user_id = ${ctx.userId}::uuid ${cursor ? sql`and id < ${cursor}::uuid` : sql``}
        order by id desc limit ${q.limit + 1}`);
      const page = rows.slice(0, q.limit);
      return {
        items: page.map((r) => ({
          id: r.id,
          status: r.status,
          topScientificName: r.top_scientific_name,
          topCommonName: r.common,
          topConfidence: r.top_confidence === null ? null : Number(r.top_confidence),
          photos: r.photo_count,
          createdAt: iso(r.created_at),
        })),
        nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  get(req: AppRequest, id: string): Promise<CustomerIdentification> {
    return this.scope.run(req, (tx, ctx) => this.load(tx, ctx, id));
  }

  /** Deletes the result; its photos expire now and the worker removes them. */
  remove(req: AppRequest, id: string): Promise<void> {
    return this.scope.run(req, async (tx, ctx) => {
      const rows = await tx.execute(sql`
        delete from customer_identifications where id = ${id}::uuid and owner_user_id = ${ctx.userId}::uuid returning id`);
      if (!rows[0]) throw new AppError('not_found');
      await customerAudit(tx, ctx, 'customer_ai.identification_deleted', 'customer_identification', id);
    });
  }

  private async load(tx: Tx, ctx: CustomerCtx, id: string): Promise<CustomerIdentification> {
    const rows = await tx.execute<{
      id: string;
      shop_tenant_id: string | null;
      aquarium_id: string | null;
      aquarium_name: string | null;
      water_type: CustomerIdentification['waterType'];
      notes: string | null;
      model: string;
      result: IdentificationOutcome;
      created_at: string;
    }>(sql`
      select i.id, i.shop_tenant_id, i.aquarium_id, a.name as aquarium_name, i.water_type, i.notes, i.model,
             i.result, i.created_at
      from customer_identifications i left join customer_aquariums a on a.id = i.aquarium_id
      where i.id = ${id}::uuid and i.owner_user_id = ${ctx.userId}::uuid`);
    const r = rows[0];
    if (!r) throw new AppError('not_found', 'Identification not found.');
    const shop = r.shop_tenant_id
      ? ((
          await tx.execute<{ name: string }>(
            sql`select name from app_my_linked_shops() where tenant_id = ${r.shop_tenant_id}::uuid`,
          )
        )[0] ?? null)
      : null;
    const photos = await tx.execute<PhotoRow>(sql`
      select id, storage_key, width, height, size_bytes, expires_at, deleted_at from customer_ai_photos
      where owner_user_id = ${ctx.userId}::uuid and identification_id = ${id}::uuid order by created_at, id`);
    return {
      ...r.result,
      id: r.id,
      shop: shop && r.shop_tenant_id ? { id: r.shop_tenant_id, name: shop.name } : null,
      aquarium: r.aquarium_id ? { id: r.aquarium_id, name: r.aquarium_name! } : null,
      waterType: r.water_type,
      notes: r.notes,
      photos: await Promise.all(photos.map((p) => this.photoView(p))),
      model: r.model,
      createdAt: iso(r.created_at),
    };
  }

  private async photoView(p: PhotoRow): Promise<AiPhoto> {
    const deleted = p.deleted_at !== null;
    return {
      id: p.id,
      url: deleted ? null : await this.storage.signedUrl(p.storage_key),
      width: p.width,
      height: p.height,
      sizeBytes: p.size_bytes,
      expiresAt: iso(p.expires_at),
      deleted,
    };
  }
}

@Controller('me')
export class CustomerIdentifyController {
  constructor(@Inject(CustomerIdentifyService) private readonly svc: CustomerIdentifyService) {}

  /** The photo itself is the body (JPEG, PNG or WebP). */
  @Post('identification-photos')
  uploadPhoto(@Req() req: AppRequest) {
    return this.svc.uploadPhoto(req, req.body);
  }

  @Post('identifications')
  @HttpCode(201)
  identify(
    @Body(new ZodPipe(customerIdentifyRequest)) body: z.infer<typeof customerIdentifyRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.identify(req, body);
  }

  @Get('identifications')
  list(@Query(new ZodPipe(cursorQuery)) q: z.infer<typeof cursorQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Get('identifications/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Delete('identifications/:id')
  @HttpCode(204)
  async remove(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.svc.remove(req, id);
  }
}
