import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Req } from '@nestjs/common';
import {
  myQuotationDecision,
  type MyServices,
  myServiceRequestCreate,
  type ServiceReport,
  type ServiceReportSnapshot,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { AppRequest } from '../common/request.js';
import { StorageService } from '../common/storage.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { customerAudit, CustomerScope, iso } from './common.js';

type ServicesJson = {
  requests: (Omit<MyServices['requests'][number], 'quotations'> & {
    quotations: (Omit<MyServices['requests'][number]['quotations'][number], 'lines'> & {
      lines: { description: string; quantity: string | number; unitPrice: number; amount: string | number }[];
    })[];
  })[];
  reports: MyServices['reports'];
  upcoming: MyServices['upcoming'];
};

/**
 * Aquarium services in the customer app (ADR-038): on a shop link whose CRM link is active, the
 * customer asks for a service, sees and decides on quotations, and reads their service reports.
 * Everything goes through app_my_service* definer functions keyed by the caller's own links.
 */
@Injectable()
export class CustomerServicesService {
  constructor(
    @Inject(CustomerScope) private readonly scope: CustomerScope,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  services(req: AppRequest, linkId: string): Promise<MyServices> {
    return this.scope.run(req, (tx) => this.servicesIn(tx, linkId));
  }

  private async servicesIn(tx: Tx, linkId: string): Promise<MyServices> {
    const rows = await tx.execute<{ s: ServicesJson }>(sql`select app_my_services(${linkId}::uuid) as s`);
    const s = rows[0]!.s;
    return {
      requests: s.requests.map((r) => ({
        ...r,
        createdAt: iso(r.createdAt),
        quotations: r.quotations.map((q) => ({
          ...q,
          total: Number(q.total),
          sentAt: q.sentAt ? iso(q.sentAt) : null,
          decidedAt: q.decidedAt ? iso(q.decidedAt) : null,
          lines: q.lines.map((l) => ({
            description: l.description,
            quantity: Number(l.quantity),
            unitPrice: Number(l.unitPrice),
            amount: Number(l.amount),
          })),
        })),
        jobs: r.jobs.map((j) => ({ ...j, scheduledStart: iso(j.scheduledStart) })),
      })),
      reports: s.reports.map((r) => ({ ...r, completedAt: iso(r.completedAt) })),
      upcoming: s.upcoming.map((u) => ({ ...u, scheduledStart: iso(u.scheduledStart) })),
    };
  }

  request(
    req: AppRequest,
    linkId: string,
    input: z.infer<typeof myServiceRequestCreate>,
  ): Promise<MyServices> {
    return this.scope.run(
      req,
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          select app_my_service_request(${linkId}::uuid, ${input.kind}, ${input.description},
            ${input.sharedAquariumId}::uuid, ${input.preferredFrom}::date, ${input.preferredTo}::date) as id`);
        // The shop's audit row is written by the function; this one is the customer's own trail.
        await customerAudit(tx, ctx, 'customer_app.service_requested', 'service_request', rows[0]!.id, {
          kind: input.kind,
        });
        return this.servicesIn(tx, linkId);
      },
      { verified: true },
    );
  }

  decide(req: AppRequest, quotationId: string, input: z.infer<typeof myQuotationDecision>) {
    return this.scope.run(
      req,
      async (tx, ctx) => {
        const rows = await tx.execute<{ status: 'approved' | 'declined' }>(sql`
          select app_my_quotation_decide(${quotationId}::uuid, ${input.approve}, ${input.note}) as status`);
        await customerAudit(tx, ctx, 'customer_app.quotation_decided', 'service_quotation', quotationId, {
          approved: input.approve,
        });
        return { status: rows[0]!.status };
      },
      { verified: true },
    );
  }

  report(req: AppRequest, reportId: string): Promise<ServiceReport> {
    return this.scope.run(req, async (tx) => {
      const rows = await tx.execute<{
        r: {
          id: string;
          number: string;
          jobId: string;
          createdAt: string;
          report: ServiceReportSnapshot;
          photos: {
            id: string;
            kind: ServiceReport['photos'][number]['kind'];
            caption: string | null;
            width: number;
            height: number;
            storageKey: string;
            createdAt: string;
          }[];
        };
      }>(sql`select app_my_service_report(${reportId}::uuid) as r`);
      const r = rows[0]!.r;
      const photos: ServiceReport['photos'] = [];
      for (const p of r.photos)
        photos.push({
          id: p.id,
          kind: p.kind,
          caption: p.caption,
          width: p.width,
          height: p.height,
          url: await this.storage.signedUrl(p.storageKey),
          createdAt: iso(p.createdAt),
        });
      return {
        id: r.id,
        number: r.number,
        jobId: r.jobId,
        createdAt: iso(r.createdAt),
        report: r.report,
        photos,
      };
    });
  }
}

@Controller('me')
export class CustomerServicesController {
  constructor(@Inject(CustomerServicesService) private readonly svc: CustomerServicesService) {}

  @Get('shops/:linkId/services')
  services(@Param('linkId', new ZodPipe(uuid)) linkId: string, @Req() req: AppRequest) {
    return this.svc.services(req, linkId);
  }

  @Post('shops/:linkId/service-requests')
  @HttpCode(201)
  request(
    @Param('linkId', new ZodPipe(uuid)) linkId: string,
    @Body(new ZodPipe(myServiceRequestCreate)) body: z.infer<typeof myServiceRequestCreate>,
    @Req() req: AppRequest,
  ) {
    return this.svc.request(req, linkId, body);
  }

  @Post('service-quotations/:id/decision')
  @HttpCode(200)
  decide(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(myQuotationDecision)) body: z.infer<typeof myQuotationDecision>,
    @Req() req: AppRequest,
  ) {
    return this.svc.decide(req, id, body);
  }

  @Get('service-reports/:id')
  report(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.report(req, id);
  }
}
