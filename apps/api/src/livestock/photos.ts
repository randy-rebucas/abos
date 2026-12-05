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
import {
  attachIdentificationPhotoRequest,
  LIVESTOCK_PHOTOS_MAX,
  type LivestockPhoto,
  livestockPhotoUploadQuery,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import { encodePhoto } from '../common/photos.js';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';

const LIVESTOCK = { feature: 'livestock.basic' } as const;
const READ = ['livestock.read', 'livestock.manage'] as const;

type Row = {
  id: string;
  batch_id: string;
  storage_key: string;
  width: number;
  height: number;
  size_bytes: number;
  caption: string | null;
  source: 'upload' | 'identification';
  identification_id: string | null;
  created_by_name: string | null;
  created_at: string;
};

/**
 * A batch's photograph history (spec §3.3; Milestone 8b). Photos are re-encoded without metadata.
 * A photo from an identification is copied, so it stays after the identification's photos expire.
 */
@Injectable()
export class LivestockPhotosService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  list(req: AppRequest, batchId: string) {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        await this.batchOf(tx, ctx, batchId);
        const rows = await this.rows(tx, ctx, sql`p.batch_id = ${batchId}::uuid`);
        return { items: await Promise.all(rows.map((r) => this.view(r))) };
      },
      LIVESTOCK,
    );
  }

  async upload(
    req: AppRequest,
    batchId: string,
    q: z.infer<typeof livestockPhotoUploadQuery>,
    body: unknown,
  ) {
    this.requireStorage();
    const photo = await encodePhoto(req, body);
    return this.add(req, batchId, photo, { caption: q.caption ?? null, identificationId: null });
  }

  async attach(req: AppRequest, batchId: string, input: z.infer<typeof attachIdentificationPhotoRequest>) {
    this.requireStorage();
    // Read the identification photo first (the caller must be able to see it), then copy it.
    const source = await this.scope.run(
      req,
      'livestock.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{
          storage_key: string;
          width: number;
          height: number;
          identification_id: string | null;
          deleted_at: string | null;
        }>(sql`
          select storage_key, width, height, identification_id, deleted_at from ai_photos
          where tenant_id = ${ctx.tenantId}::uuid and id = ${input.photoId}::uuid`);
        const p = rows[0];
        if (!p || !p.identification_id) throw new AppError('not_found', 'Photo not found.');
        if (p.deleted_at) throw new AppError('photo_unavailable', 'This photo has expired and was deleted.');
        return p;
      },
      LIVESTOCK,
    );
    const data = await this.storage.get(source.storage_key);
    if (!data) throw new AppError('photo_unavailable', 'This photo has expired and was deleted.');
    return this.add(
      req,
      batchId,
      { data, width: source.width, height: source.height },
      { caption: input.caption, identificationId: source.identification_id },
    );
  }

  remove(req: AppRequest, id: string) {
    return this.scope
      .run(
        req,
        'livestock.manage',
        async (tx, ctx) => {
          const rows = await tx.execute<{ storage_key: string; batch_id: string }>(sql`
            delete from livestock_photos where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid
            returning storage_key, batch_id`);
          const r = rows[0];
          if (!r) throw new AppError('not_found', 'Photo not found.');
          await appendAudit(tx, {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: 'livestock.photo_deleted',
            entityType: 'livestock_batch',
            entityId: r.batch_id,
            metadata: { photoId: id },
            ip: ctx.ip,
          });
          return r.storage_key;
        },
        LIVESTOCK,
      )
      .then(async (key) => {
        await this.storage.remove(key);
      });
  }

  private add(
    req: AppRequest,
    batchId: string,
    photo: { data: Buffer; width: number; height: number },
    meta: { caption: string | null; identificationId: string | null },
  ): Promise<LivestockPhoto> {
    return this.scope.run(
      req,
      'livestock.manage',
      async (tx, ctx) => {
        await this.batchOf(tx, ctx, batchId);
        const n = await tx.execute<{ n: number }>(sql`
          select count(*)::int as n from livestock_photos
          where tenant_id = ${ctx.tenantId}::uuid and batch_id = ${batchId}::uuid`);
        if ((n[0]?.n ?? 0) >= LIVESTOCK_PHOTOS_MAX)
          throw new AppError('validation_failed', `A batch can have at most ${LIVESTOCK_PHOTOS_MAX} photos.`);
        const key = StorageService.tenantKey(
          ctx.tenantId,
          'livestock',
          batchId,
          `${crypto.randomUUID()}.jpg`,
        );
        const source = meta.identificationId ? 'identification' : 'upload';
        const rows = await tx.execute<{ id: string }>(sql`
          insert into livestock_photos (tenant_id, batch_id, storage_key, content_type, size_bytes, width, height,
            caption, source, identification_id, created_by)
          values (${ctx.tenantId}::uuid, ${batchId}::uuid, ${key}, 'image/jpeg', ${photo.data.length}, ${photo.width},
            ${photo.height}, ${meta.caption}, ${source}, ${meta.identificationId}::uuid, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await this.storage.put(key, photo.data, 'image/jpeg');
        try {
          await appendAudit(tx, {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: 'livestock.photo_added',
            entityType: 'livestock_batch',
            entityId: batchId,
            metadata: {
              photoId: id,
              source,
              identificationId: meta.identificationId,
              sizeBytes: photo.data.length,
            },
            ip: ctx.ip,
          });
          const [row] = await this.rows(tx, ctx, sql`p.id = ${id}::uuid`);
          return await this.view(row!);
        } catch (e) {
          await this.storage.remove(key);
          throw e;
        }
      },
      LIVESTOCK,
    );
  }

  private requireStorage() {
    if (!this.storage.configured)
      throw new AppError('provider_not_configured', 'File storage is not set up on the server.');
  }

  private async batchOf(tx: Tx, ctx: TenantCtx, batchId: string) {
    const rows = await tx.execute(sql`
      select 1 from livestock_batches where tenant_id = ${ctx.tenantId}::uuid and id = ${batchId}::uuid`);
    if (rows.length === 0) throw new AppError('not_found', 'Batch not found.');
  }

  private rows(tx: Tx, ctx: TenantCtx, where: ReturnType<typeof sql>) {
    return tx.execute<Row>(sql`
      select p.id, p.batch_id, p.storage_key, p.width, p.height, p.size_bytes, p.caption, p.source,
             p.identification_id, u.name as created_by_name, p.created_at
      from livestock_photos p
      left join users u on u.id = p.created_by
      where p.tenant_id = ${ctx.tenantId}::uuid and ${where}
      order by p.created_at desc, p.id desc`);
  }

  private async view(r: Row): Promise<LivestockPhoto> {
    return {
      id: r.id,
      batchId: r.batch_id,
      url: await this.storage.signedUrl(r.storage_key),
      width: r.width,
      height: r.height,
      sizeBytes: r.size_bytes,
      caption: r.caption,
      source: r.source,
      identificationId: r.identification_id,
      createdByName: r.created_by_name,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }
}

@Controller()
export class LivestockPhotosController {
  constructor(@Inject(LivestockPhotosService) private readonly svc: LivestockPhotosService) {}

  @Get('livestock/batches/:id/photos')
  list(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.list(req, id);
  }

  /** The photo itself is the body (JPEG, PNG or WebP); an optional caption goes in the query. */
  @Post('livestock/batches/:id/photos')
  upload(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(livestockPhotoUploadQuery)) q: z.infer<typeof livestockPhotoUploadQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.upload(req, id, q, req.body);
  }

  @Post('livestock/batches/:id/photos/from-identification')
  attach(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(attachIdentificationPhotoRequest))
    body: z.infer<typeof attachIdentificationPhotoRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.attach(req, id, body);
  }

  @Delete('livestock-photos/:id')
  @HttpCode(204)
  async remove(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    await this.svc.remove(req, id);
  }
}
