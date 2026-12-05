import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  createShipmentRequest,
  type Shipment,
  SHIPMENT_DOCUMENT_MAX_BYTES,
  SHIPMENT_DOCUMENT_TYPES,
  shipmentDocumentQuery,
  type ShipmentSummary,
  shipmentQuery,
  updateShipmentRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { idCursor, LedgerService } from '../inventory/ledger.js';
import { assertSupplier, PROCUREMENT } from './suppliers.js';

const WRITERS = ['procurement.manage', 'procurement.receive'] as const;
type DocType = (typeof SHIPMENT_DOCUMENT_TYPES)[number];

/** Detects a document's type from its first bytes; the Content-Type header alone is not trusted. */
export function sniffDocument(buf: Buffer): DocType | null {
  if (buf.length >= 5 && buf.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  return null;
}

/**
 * Inbound shipments (spec §3.7: shipment tracking and import documents): the airway bill or
 * tracking number, expected arrival, and its papers (supplier invoice, packing list, permits,
 * health certificates, customs). Receipts linked to a shipment mark it arrived when posted.
 */
@Injectable()
export class ShipmentsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  list(req: AppRequest, query: z.infer<typeof shipmentQuery>) {
    const cursor = idCursor(query.cursor);
    return this.scope.run(
      req,
      'procurement.read',
      async (tx, ctx) => {
        const rows = await tx.execute<HeadRow>(sql`
          ${headSelect}
          where sh.tenant_id = ${ctx.tenantId}::uuid
            ${query.status ? sql`and sh.status = ${query.status}` : sql``}
            ${query.supplierId ? sql`and sh.supplier_id = ${query.supplierId}::uuid` : sql``}
            ${query.purchaseOrderId ? sql`and sh.purchase_order_id = ${query.purchaseOrderId}::uuid` : sql``}
            ${cursor ? sql`and sh.id < ${cursor}::uuid` : sql``}
          order by sh.id desc limit ${query.limit + 1}`);
        const page = rows.slice(0, query.limit);
        return {
          items: page.map(head),
          nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      PROCUREMENT,
    );
  }

  get(req: AppRequest, id: string): Promise<Shipment> {
    return this.scope.run(req, 'procurement.read', (tx, ctx) => this.load(tx, ctx, id), PROCUREMENT);
  }

  create(req: AppRequest, input: z.infer<typeof createShipmentRequest>): Promise<Shipment> {
    return this.scope.run(
      req,
      WRITERS,
      async (tx, ctx) => {
        await assertSupplier(tx, ctx, input.supplierId);
        if (input.purchaseOrderId) {
          const po = await tx.execute<{ supplier_id: string }>(sql`
            select supplier_id from purchase_orders where tenant_id = ${ctx.tenantId}::uuid and id = ${input.purchaseOrderId}::uuid`);
          if (!po[0]) throw new AppError('not_found', 'Purchase order not found.');
          if (po[0].supplier_id !== input.supplierId)
            throw new AppError('validation_failed', 'The purchase order is for another supplier.');
        }
        const number = await this.ledger.nextNumber(tx, 'shipment', 'SHP');
        const rows = await tx.execute<{ id: string }>(sql`
          insert into shipments (tenant_id, number, supplier_id, purchase_order_id, reference, carrier, expected_arrival,
                                 note, created_by)
          values (${ctx.tenantId}::uuid, ${number}, ${input.supplierId}::uuid, ${input.purchaseOrderId}::uuid,
                  ${input.reference}, ${input.carrier}, ${input.expectedArrival}::date, ${input.note}, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        await this.audit(tx, ctx, 'shipment.created', id, { number });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  update(req: AppRequest, id: string, input: z.infer<typeof updateShipmentRequest>): Promise<Shipment> {
    return this.scope.run(
      req,
      WRITERS,
      async (tx, ctx) => {
        const rows = await tx.execute<{ status: string }>(
          sql`select status from shipments where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`,
        );
        if (!rows[0]) throw new AppError('not_found');
        if (rows[0].status === 'cancelled') throw new AppError('invalid_status');
        const keep = (col: string) => sql.identifier(col);
        await tx.execute(sql`
          update shipments set
            reference = ${input.reference === undefined ? keep('reference') : sql`${input.reference}`},
            carrier = ${input.carrier === undefined ? keep('carrier') : sql`${input.carrier}`},
            expected_arrival = ${input.expectedArrival === undefined ? keep('expected_arrival') : sql`${input.expectedArrival}::date`},
            note = ${input.note === undefined ? keep('note') : sql`${input.note}`},
            status = ${input.status ?? keep('status')},
            arrived_at = case when ${input.status ?? null}::text = 'arrived' then coalesce(arrived_at, now())
                              when ${input.status ?? null}::text = 'expected' then null else arrived_at end
          where id = ${id}::uuid`);
        await this.audit(tx, ctx, 'shipment.updated', id, { fields: Object.keys(input) });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
  }

  uploadDocument(
    req: AppRequest,
    id: string,
    query: z.infer<typeof shipmentDocumentQuery>,
    body: unknown,
  ): Promise<Shipment> {
    if (!this.storage.configured)
      throw new AppError('provider_not_configured', 'File storage is not set up on the server.');
    const declared = String(req.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim();
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > SHIPMENT_DOCUMENT_MAX_BYTES)
      throw new AppError('file_invalid', 'Upload a PDF, JPEG or PNG file of at most 10 MB.');
    const type = sniffDocument(body);
    if (!type || type !== declared)
      throw new AppError('file_invalid', 'Upload a PDF, JPEG or PNG file of at most 10 MB.');
    return this.scope.run(
      req,
      WRITERS,
      async (tx, ctx) => {
        const exists = await tx.execute(
          sql`select 1 from shipments where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
        );
        if (exists.length === 0) throw new AppError('not_found');
        const ext = type === 'application/pdf' ? 'pdf' : type.split('/')[1]!;
        const key = StorageService.tenantKey(ctx.tenantId, 'shipments', id, `${randomUUID()}.${ext}`);
        await this.storage.put(key, body, type);
        try {
          const rows = await tx.execute<{ id: string }>(sql`
            insert into shipment_documents (tenant_id, shipment_id, kind, file_name, storage_key, content_type, size_bytes, created_by)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${query.kind}, ${query.fileName}, ${key}, ${type}, ${body.length},
                    ${ctx.userId}::uuid)
            returning id`);
          await this.audit(tx, ctx, 'shipment.document_added', id, {
            documentId: rows[0]!.id,
            kind: query.kind,
            sizeBytes: body.length,
          });
          return await this.load(tx, ctx, id);
        } catch (e) {
          await this.storage.remove(key);
          throw e;
        }
      },
      PROCUREMENT,
    );
  }

  async removeDocument(req: AppRequest, id: string, documentId: string): Promise<Shipment> {
    let key: string | null = null;
    const result = await this.scope.run(
      req,
      WRITERS,
      async (tx, ctx) => {
        const rows = await tx.execute<{ storage_key: string }>(sql`
          delete from shipment_documents
          where tenant_id = ${ctx.tenantId}::uuid and shipment_id = ${id}::uuid and id = ${documentId}::uuid
          returning storage_key`);
        if (!rows[0]) throw new AppError('not_found');
        key = rows[0].storage_key;
        await this.audit(tx, ctx, 'shipment.document_removed', id, { documentId });
        return this.load(tx, ctx, id);
      },
      PROCUREMENT,
    );
    // Only after the row is gone for good.
    if (key) await this.storage.remove(key);
    return result;
  }

  private audit(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'shipment',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }

  private async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Shipment> {
    const rows = await tx.execute<HeadRow>(
      sql`${headSelect} where sh.tenant_id = ${ctx.tenantId}::uuid and sh.id = ${id}::uuid`,
    );
    const r = rows[0];
    if (!r) throw new AppError('not_found');
    const docs = await tx.execute<{
      id: string;
      kind: Shipment['documents'][number]['kind'];
      file_name: string;
      content_type: string;
      size_bytes: number;
      storage_key: string;
      created_at: string;
    }>(sql`
      select id, kind, file_name, content_type, size_bytes, storage_key, created_at from shipment_documents
      where shipment_id = ${id}::uuid order by id`);
    const { documentCount: _n, ...rest } = head(r);
    return {
      ...rest,
      documents: await Promise.all(
        docs.map(async (d) => ({
          id: d.id,
          kind: d.kind,
          fileName: d.file_name,
          contentType: d.content_type,
          sizeBytes: Number(d.size_bytes),
          url: (await this.storage.signedUrl(d.storage_key)) ?? '',
          createdAt: new Date(d.created_at).toISOString(),
        })),
      ),
    };
  }
}

interface HeadRow extends Record<string, unknown> {
  id: string;
  number: string;
  supplier_id: string;
  supplier_name: string;
  purchase_order_id: string | null;
  purchase_order_number: string | null;
  reference: string | null;
  carrier: string | null;
  expected_arrival: string | null;
  arrived_at: string | null;
  status: Shipment['status'];
  note: string | null;
  created_at: string;
  document_count: string;
}

const headSelect = sql`
  select sh.id, sh.number, sh.supplier_id, s.name as supplier_name, sh.purchase_order_id,
         po.number as purchase_order_number, sh.reference, sh.carrier, sh.expected_arrival::text as expected_arrival,
         sh.arrived_at, sh.status, sh.note, sh.created_at,
         (select count(*) from shipment_documents d where d.shipment_id = sh.id) as document_count
  from shipments sh
  join suppliers s on s.id = sh.supplier_id
  left join purchase_orders po on po.id = sh.purchase_order_id`;

function head(r: HeadRow): ShipmentSummary {
  return {
    id: r.id,
    number: r.number,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    purchaseOrderId: r.purchase_order_id,
    purchaseOrderNumber: r.purchase_order_number,
    reference: r.reference,
    carrier: r.carrier,
    expectedArrival: r.expected_arrival,
    arrivedAt: r.arrived_at === null ? null : new Date(r.arrived_at).toISOString(),
    status: r.status,
    note: r.note,
    createdAt: new Date(r.created_at).toISOString(),
    documentCount: Number(r.document_count),
  };
}

@Controller('shipments')
export class ShipmentsController {
  constructor(@Inject(ShipmentsService) private readonly svc: ShipmentsService) {}

  @Get()
  list(@Query(new ZodPipe(shipmentQuery)) q: z.infer<typeof shipmentQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post()
  create(
    @Body(new ZodPipe(createShipmentRequest)) body: z.infer<typeof createShipmentRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get(':id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateShipmentRequest)) body: z.infer<typeof updateShipmentRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Post(':id/documents')
  uploadDocument(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Query(new ZodPipe(shipmentDocumentQuery)) q: z.infer<typeof shipmentDocumentQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.uploadDocument(req, id, q, req.body);
  }

  @Delete(':id/documents/:documentId')
  removeDocument(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('documentId', new ZodPipe(uuid)) documentId: string,
    @Req() req: AppRequest,
  ) {
    return this.svc.removeDocument(req, id, documentId);
  }
}
