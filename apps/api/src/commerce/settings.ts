import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  bulkPublishRequest,
  type BulkPublishResult,
  connectGatewayRequest,
  createZoneRequest,
  type DeliveryZone,
  gatewayMethodsRequest,
  type OnlineMethod,
  publishItemRequest,
  type StorefrontBranch,
  type StorefrontItem,
  storefrontItemKind,
  storefrontItemQuery,
  type StorefrontSettings,
  updateStorefrontSettingsRequest,
  updateZoneRequest,
  upsertStorefrontBranchRequest,
  uuid,
} from '@abos/contracts';
import type { Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { CONFIG } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  COMMERCE,
  commerceAudit,
  GatewayKeys,
  gatewayFailure,
  ORDERS_READ,
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from './common.js';

type SettingsPatch = z.infer<typeof updateStorefrontSettingsRequest>;
type ConnectInput = z.infer<typeof connectGatewayRequest>;
type BranchInput = z.infer<typeof upsertStorefrontBranchRequest>;
type ZoneInput = z.infer<typeof createZoneRequest>;
type ZonePatch = z.infer<typeof updateZoneRequest>;
type ItemQuery = z.infer<typeof storefrontItemQuery>;
type PublishInput = z.infer<typeof publishItemRequest>;
type BulkPublishInput = z.infer<typeof bulkPublishRequest>;

const SETTINGS_READ = ['storefront.manage', ...ORDERS_READ] as const;

type SettingsRow = {
  enabled: boolean;
  display_name: string;
  tagline: string | null;
  about: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  pay_at_pickup: boolean;
  checkout_hold_minutes: number;
  pickup_hold_days: number;
  fee_variant_id: string | null;
  fee_sku: string | null;
  fee_name: string | null;
  gateway_public_key: string | null;
  gateway_live: boolean;
  gateway_methods: string[];
  gateway_webhook_id: string | null;
  connected: boolean;
};

/**
 * The storefront's settings, the shop's PayMongo account, branches that take online orders, delivery
 * zones and what is published (ADR-039). Everything here needs storefront.manage, except reading.
 */
@Injectable()
export class StorefrontSettingsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(GatewayKeys) private readonly keys: GatewayKeys,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async settingsView(tx: Tx, ctx: TenantCtx): Promise<StorefrontSettings> {
    const t = await tx.execute<{ slug: string; name: string }>(
      sql`select slug, name from tenants where id = ${ctx.tenantId}::uuid`,
    );
    const rows = await tx.execute<SettingsRow>(sql`
      select s.enabled, s.display_name, s.tagline, s.about, s.contact_email, s.contact_phone, s.pay_at_pickup,
             s.checkout_hold_minutes, s.pickup_hold_days, s.fee_variant_id, v.sku as fee_sku, p.name as fee_name,
             s.gateway_public_key, s.gateway_live, s.gateway_methods, s.gateway_webhook_id,
             s.gateway_secret_enc is not null as connected
      from storefront_settings s
      left join product_variants v on v.id = s.fee_variant_id
      left join products p on p.id = v.product_id
      where s.tenant_id = ${ctx.tenantId}::uuid`);
    const r = rows[0];
    return {
      enabled: r?.enabled ?? false,
      slug: t[0]!.slug,
      displayName: r?.display_name ?? t[0]!.name,
      tagline: r?.tagline ?? null,
      about: r?.about ?? null,
      contactEmail: r?.contact_email ?? null,
      contactPhone: r?.contact_phone ?? null,
      payAtPickup: r?.pay_at_pickup ?? true,
      checkoutHoldMinutes: r?.checkout_hold_minutes ?? 30,
      pickupHoldDays: r?.pickup_hold_days ?? 3,
      feeItem:
        r?.fee_variant_id && r.fee_sku
          ? { variantId: r.fee_variant_id, sku: r.fee_sku, name: r.fee_name ?? r.fee_sku }
          : null,
      gateway: {
        connected: r?.connected ?? false,
        live: r?.gateway_live ?? false,
        publicKey: r?.gateway_public_key ?? null,
        methods: (r?.gateway_methods ?? []) as OnlineMethod[],
        webhook: r?.gateway_webhook_id != null,
      },
    };
  }

  /** The row, made on first use with the business name. */
  private async ensureRow(tx: Tx, ctx: TenantCtx): Promise<void> {
    await tx.execute(sql`
      insert into storefront_settings (tenant_id, display_name)
      select ${ctx.tenantId}::uuid, t.name from tenants t where t.id = ${ctx.tenantId}::uuid
      on conflict (tenant_id) do nothing`);
  }

  get(req: AppRequest): Promise<StorefrontSettings> {
    return this.scope.run(req, SETTINGS_READ, (tx, ctx) => this.settingsView(tx, ctx), COMMERCE);
  }

  update(req: AppRequest, input: SettingsPatch): Promise<StorefrontSettings> {
    return this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        if (input.feeVariantId) {
          const v = await tx.execute<{ ok: boolean }>(sql`
            select (v.status = 'active' and p.status = 'active' and p.kind = 'service') as ok
            from product_variants v join products p on p.id = v.product_id
            where v.tenant_id = ${ctx.tenantId}::uuid and v.id = ${input.feeVariantId}::uuid`);
          if (!v[0]?.ok)
            throw new AppError('validation_failed', 'The delivery fee item must be an active service item.', {
              field: 'feeVariantId',
            });
        }
        await this.ensureRow(tx, ctx);
        const sets = [
          input.enabled !== undefined && sql`enabled = ${input.enabled}`,
          input.displayName !== undefined && sql`display_name = ${input.displayName}`,
          input.tagline !== undefined && sql`tagline = ${input.tagline}`,
          input.about !== undefined && sql`about = ${input.about}`,
          input.contactEmail !== undefined && sql`contact_email = ${input.contactEmail}`,
          input.contactPhone !== undefined && sql`contact_phone = ${input.contactPhone}`,
          input.payAtPickup !== undefined && sql`pay_at_pickup = ${input.payAtPickup}`,
          input.checkoutHoldMinutes !== undefined &&
            sql`checkout_hold_minutes = ${input.checkoutHoldMinutes}`,
          input.pickupHoldDays !== undefined && sql`pickup_hold_days = ${input.pickupHoldDays}`,
          input.feeVariantId !== undefined && sql`fee_variant_id = ${input.feeVariantId}::uuid`,
        ].filter((s) => s !== false);
        if (sets.length > 0)
          await tx.execute(sql`update storefront_settings set ${sql.join(sets, sql`, `)}, updated_at = now()
            where tenant_id = ${ctx.tenantId}::uuid`);
        await commerceAudit(tx, ctx, 'storefront.settings_updated', 'storefront', ctx.tenantId, {
          fields: Object.keys(input),
        });
        return this.settingsView(tx, ctx);
      },
      COMMERCE,
    );
  }

  /**
   * Connects the shop's own PayMongo account: the key is tried first, then stored encrypted. With a
   * public API address the payment webhook is registered too (otherwise payments are confirmed when
   * the buyer comes back and by the worker).
   */
  async connect(req: AppRequest, input: ConnectInput): Promise<StorefrontSettings> {
    const previous = await this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ secret: string | null; hook: string | null }>(sql`
          select gateway_secret_enc as secret, gateway_webhook_id as hook from storefront_settings
          where tenant_id = ${ctx.tenantId}::uuid`);
        return { tenantId: ctx.tenantId, ...(rows[0] ?? { secret: null, hook: null }) };
      },
      COMMERCE,
    );
    const live = input.secretKey.startsWith('sk_live_');
    if (input.publicKey.startsWith('pk_live_') !== live)
      throw new AppError(
        'validation_failed',
        'Use the public and secret keys of the same mode (test or live).',
      );
    try {
      await this.gateway.verifyKey(input.secretKey);
    } catch (err) {
      throw gatewayFailure(err);
    }
    let hook: { id: string; secret: string } | null = null;
    if (this.config.PUBLIC_API_URL) {
      try {
        hook = await this.gateway.createWebhook(
          input.secretKey,
          `${this.config.PUBLIC_API_URL.replace(/\/$/, '')}/webhooks/paymongo/${previous.tenantId}`,
        );
      } catch (err) {
        throw gatewayFailure(err);
      }
    }
    if (previous.secret && previous.hook) {
      // Best effort: the old account's webhook would only send events nobody can match any more.
      try {
        await this.gateway.disableWebhook(this.keys.open(previous.secret), previous.hook);
      } catch {
        // Ignored.
      }
    }
    return this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        await this.ensureRow(tx, ctx);
        await tx.execute(sql`
          update storefront_settings set gateway_public_key = ${input.publicKey},
            gateway_secret_enc = ${this.keys.seal(input.secretKey)}, gateway_live = ${live},
            gateway_methods = ${sql.raw(`'{${input.methods.join(',')}}'::text[]`)},
            gateway_webhook_id = ${hook?.id ?? null},
            gateway_webhook_secret_enc = ${hook ? this.keys.seal(hook.secret) : null}, updated_at = now()
          where tenant_id = ${ctx.tenantId}::uuid`);
        await commerceAudit(tx, ctx, 'storefront.gateway_connected', 'storefront', ctx.tenantId, {
          provider: 'paymongo',
          live,
          methods: input.methods,
          webhook: hook !== null,
        });
        return this.settingsView(tx, ctx);
      },
      COMMERCE,
    );
  }

  setMethods(req: AppRequest, methods: OnlineMethod[]): Promise<StorefrontSettings> {
    return this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        const n = await tx.execute(sql`
          update storefront_settings set gateway_methods = ${sql.raw(`'{${methods.join(',')}}'::text[]`)},
            updated_at = now()
          where tenant_id = ${ctx.tenantId}::uuid and gateway_secret_enc is not null returning id`);
        if (n.length === 0) throw new AppError('invalid_status', 'Connect PayMongo first.');
        await commerceAudit(tx, ctx, 'storefront.gateway_methods', 'storefront', ctx.tenantId, { methods });
        return this.settingsView(tx, ctx);
      },
      COMMERCE,
    );
  }

  async disconnect(req: AppRequest): Promise<StorefrontSettings> {
    const old = await this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ secret: string | null; hook: string | null }>(sql`
          select gateway_secret_enc as secret, gateway_webhook_id as hook from storefront_settings
          where tenant_id = ${ctx.tenantId}::uuid`);
        await tx.execute(sql`
          update storefront_settings set gateway_public_key = null, gateway_secret_enc = null, gateway_live = false,
            gateway_webhook_id = null, gateway_webhook_secret_enc = null, updated_at = now()
          where tenant_id = ${ctx.tenantId}::uuid`);
        await commerceAudit(tx, ctx, 'storefront.gateway_disconnected', 'storefront', ctx.tenantId);
        return { rows: rows[0], view: await this.settingsView(tx, ctx) };
      },
      COMMERCE,
    );
    if (old.rows?.secret && old.rows.hook) {
      try {
        await this.gateway.disableWebhook(this.keys.open(old.rows.secret), old.rows.hook);
      } catch {
        // Best effort.
      }
    }
    return old.view;
  }

  // Branches ---------------------------------------------------------------------------------------------

  private async branchesView(tx: Tx, ctx: TenantCtx, branchId?: string): Promise<StorefrontBranch[]> {
    const rows = await tx.execute<{
      branch_id: string;
      branch_name: string;
      warehouse_id: string;
      warehouse_name: string;
      pickup: boolean;
      delivery: boolean;
      pickup_note: string | null;
      active: boolean;
    }>(sql`
      select sb.branch_id, b.name as branch_name, sb.warehouse_id, w.name as warehouse_name, sb.pickup, sb.delivery,
             sb.pickup_note, sb.active
      from storefront_branches sb join branches b on b.id = sb.branch_id join warehouses w on w.id = sb.warehouse_id
      where sb.tenant_id = ${ctx.tenantId}::uuid ${branchId ? sql`and sb.branch_id = ${branchId}::uuid` : sql``}
      order by b.name`);
    return rows.map((r) => ({
      branch: { id: r.branch_id, name: r.branch_name },
      warehouse: { id: r.warehouse_id, name: r.warehouse_name },
      pickup: r.pickup,
      delivery: r.delivery,
      pickupNote: r.pickup_note,
      active: r.active,
    }));
  }

  branches(req: AppRequest): Promise<StorefrontBranch[]> {
    return this.scope.run(req, SETTINGS_READ, (tx, ctx) => this.branchesView(tx, ctx), COMMERCE);
  }

  upsertBranch(req: AppRequest, branchId: string, input: BranchInput): Promise<StorefrontBranch> {
    return this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        const ok = await tx.execute<{ branch: boolean; warehouse: boolean }>(sql`
          select exists (select 1 from branches b where b.tenant_id = ${ctx.tenantId}::uuid and b.id = ${branchId}::uuid
                           and b.status = 'active') as branch,
                 exists (select 1 from warehouses w where w.tenant_id = ${ctx.tenantId}::uuid
                           and w.id = ${input.warehouseId}::uuid and w.status = 'active') as warehouse`);
        if (!ok[0]?.branch) throw new AppError('not_found', 'Branch not found.');
        if (!ok[0]?.warehouse) throw new AppError('not_found', 'Warehouse not found.');
        await tx.execute(sql`
          insert into storefront_branches (tenant_id, branch_id, warehouse_id, pickup, delivery, pickup_note, active)
          values (${ctx.tenantId}::uuid, ${branchId}::uuid, ${input.warehouseId}::uuid, ${input.pickup},
                  ${input.delivery}, ${input.pickupNote}, ${input.active})
          on conflict (tenant_id, branch_id) do update set warehouse_id = excluded.warehouse_id,
            pickup = excluded.pickup, delivery = excluded.delivery, pickup_note = excluded.pickup_note,
            active = excluded.active, updated_at = now()`);
        await commerceAudit(tx, ctx, 'storefront.branch_saved', 'branch', branchId, { ...input });
        return (await this.branchesView(tx, ctx, branchId))[0]!;
      },
      COMMERCE,
    );
  }

  // Delivery zones ----------------------------------------------------------------------------------------

  private async zonesView(tx: Tx, ctx: TenantCtx, where = sql``): Promise<DeliveryZone[]> {
    const rows = await tx.execute<{
      id: string;
      branch_id: string;
      branch_name: string;
      name: string;
      method: 'delivery' | 'courier';
      postal_codes: string[];
      fee: string;
      free_over: string | null;
      min_order: string | null;
      livestock_allowed: boolean;
      blocked: { id: string; code: string; name: string }[] | null;
      eta_note: string | null;
      status: 'active' | 'archived';
    }>(sql`
      select z.id, z.branch_id, b.name as branch_name, z.name, z.method, z.postal_codes, z.fee, z.free_over, z.min_order,
             z.livestock_allowed, z.eta_note, z.status,
             (select json_agg(json_build_object('id', l.id, 'code', l.code, 'name', l.name) order by l.name)
              from species_listings l where l.id = any (z.blocked_listing_ids)) as blocked
      from delivery_zones z join branches b on b.id = z.branch_id
      where z.tenant_id = ${ctx.tenantId}::uuid ${where}
      order by b.name, z.method, z.name`);
    return rows.map((r) => ({
      id: r.id,
      branch: { id: r.branch_id, name: r.branch_name },
      name: r.name,
      method: r.method,
      postalCodes: r.postal_codes,
      fee: Number(r.fee),
      freeOver: r.free_over === null ? null : Number(r.free_over),
      minOrder: r.min_order === null ? null : Number(r.min_order),
      livestockAllowed: r.livestock_allowed,
      blockedListings: r.blocked ?? [],
      etaNote: r.eta_note,
      status: r.status,
    }));
  }

  private async checkListings(tx: Tx, ctx: TenantCtx, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const rows = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from species_listings
      where tenant_id = ${ctx.tenantId}::uuid and id in (${sql.join(
        [...new Set(ids)].map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`);
    if (rows[0]!.n !== new Set(ids).size)
      throw new AppError('not_found', 'A livestock listing was not found.');
  }

  private static uuidArray(ids: readonly string[]) {
    for (const i of ids) uuid.parse(i);
    return sql.raw(`'{${ids.join(',')}}'::uuid[]`);
  }

  private static textArray(codes: readonly string[]) {
    for (const c of codes) if (!/^\d{4}(-\d{4})?$/.test(c)) throw new AppError('validation_failed');
    return sql.raw(`'{${codes.join(',')}}'::text[]`);
  }

  zones(req: AppRequest, branchId?: string): Promise<DeliveryZone[]> {
    return this.scope.run(
      req,
      SETTINGS_READ,
      (tx, ctx) => this.zonesView(tx, ctx, branchId ? sql`and z.branch_id = ${branchId}::uuid` : sql``),
      COMMERCE,
    );
  }

  createZone(req: AppRequest, input: ZoneInput): Promise<DeliveryZone> {
    return this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        const b = await tx.execute(
          sql`select 1 from branches where tenant_id = ${ctx.tenantId}::uuid and id = ${input.branchId}::uuid`,
        );
        if (b.length === 0) throw new AppError('not_found', 'Branch not found.');
        await this.checkListings(tx, ctx, input.blockedListingIds);
        const rows = await tx.execute<{ id: string }>(sql`
          insert into delivery_zones (tenant_id, branch_id, name, method, postal_codes, fee, free_over, min_order,
            livestock_allowed, blocked_listing_ids, eta_note)
          values (${ctx.tenantId}::uuid, ${input.branchId}::uuid, ${input.name}, ${input.method},
            ${StorefrontSettingsService.textArray(input.postalCodes)}, ${input.fee}, ${input.freeOver}, ${input.minOrder},
            ${input.livestockAllowed}, ${StorefrontSettingsService.uuidArray(input.blockedListingIds)}, ${input.etaNote})
          returning id`);
        const id = rows[0]!.id;
        await commerceAudit(tx, ctx, 'storefront.zone_created', 'delivery_zone', id, { name: input.name });
        return (await this.zonesView(tx, ctx, sql`and z.id = ${id}::uuid`))[0]!;
      },
      COMMERCE,
    );
  }

  updateZone(req: AppRequest, id: string, input: ZonePatch): Promise<DeliveryZone> {
    return this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        const cur = await tx.execute<{ method: string }>(sql`
          select method from delivery_zones where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`);
        if (!cur[0]) throw new AppError('not_found');
        if (input.livestockAllowed && cur[0].method === 'courier')
          throw new AppError('validation_failed', 'Live animals never go by courier.', {
            field: 'livestockAllowed',
          });
        if (input.blockedListingIds) await this.checkListings(tx, ctx, input.blockedListingIds);
        const sets = [
          input.name !== undefined && sql`name = ${input.name}`,
          input.postalCodes !== undefined &&
            sql`postal_codes = ${StorefrontSettingsService.textArray(input.postalCodes)}`,
          input.fee !== undefined && sql`fee = ${input.fee}`,
          input.freeOver !== undefined && sql`free_over = ${input.freeOver}`,
          input.minOrder !== undefined && sql`min_order = ${input.minOrder}`,
          input.livestockAllowed !== undefined && sql`livestock_allowed = ${input.livestockAllowed}`,
          input.blockedListingIds !== undefined &&
            sql`blocked_listing_ids = ${StorefrontSettingsService.uuidArray(input.blockedListingIds)}`,
          input.etaNote !== undefined && sql`eta_note = ${input.etaNote}`,
          input.status !== undefined && sql`status = ${input.status}`,
        ].filter((s) => s !== false);
        if (sets.length > 0)
          await tx.execute(sql`update delivery_zones set ${sql.join(sets, sql`, `)}, updated_at = now()
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await commerceAudit(tx, ctx, 'storefront.zone_updated', 'delivery_zone', id, {
          fields: Object.keys(input),
        });
        return (await this.zonesView(tx, ctx, sql`and z.id = ${id}::uuid`))[0]!;
      },
      COMMERCE,
    );
  }

  // Published items -------------------------------------------------------------------------------------

  items(req: AppRequest, q: ItemQuery): Promise<{ items: StorefrontItem[]; nextCursor: string | null }> {
    return this.scope.run(
      req,
      SETTINGS_READ,
      async (tx, ctx) => {
        const after = q.cursor ? decodeCursor(q.cursor) : null;
        const term = q.q ? `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
        const rows = await tx.execute<{
          kind: 'product' | 'livestock';
          id: string;
          code: string;
          name: string;
          category: string | null;
          published: boolean | null;
          featured: boolean | null;
          online_note: string | null;
          livestock_mode: 'pickup_only' | 'pickup_and_delivery' | null;
          active: boolean;
        }>(sql`
          select * from (
            select 'product' as kind, p.id,
                   coalesce((select min(v.sku) from product_variants v where v.product_id = p.id), '') as code,
                   p.name, c.name as category, si.published, si.featured, si.online_note, null as livestock_mode,
                   p.status = 'active' as active
            from products p left join product_categories c on c.id = p.category_id
            left join storefront_items si on si.tenant_id = p.tenant_id and si.product_id = p.id
            where p.tenant_id = ${ctx.tenantId}::uuid and p.kind = 'product'
            union all
            select 'livestock', l.id, l.code, l.name, null, si.published, si.featured, si.online_note,
                   coalesce(si.livestock_mode, 'pickup_only'), l.status = 'active'
            from species_listings l
            left join storefront_items si on si.tenant_id = l.tenant_id and si.listing_id = l.id
            where l.tenant_id = ${ctx.tenantId}::uuid
          ) x
          where true
            ${q.kind ? sql`and x.kind = ${q.kind}` : sql``}
            ${term ? sql`and (x.name ilike ${term} or x.code ilike ${term})` : sql``}
            ${q.published === 'true' ? sql`and coalesce(x.published, false)` : sql``}
            ${q.published === 'false' ? sql`and not coalesce(x.published, false)` : sql``}
            ${after ? sql`and (x.name, x.id) > (${after.n}, ${after.i}::uuid)` : sql``}
          order by x.name, x.id
          limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        const last = page[page.length - 1];
        return {
          items: page.map((r) => ({
            kind: r.kind,
            id: r.id,
            code: r.code,
            name: r.name,
            category: r.category,
            published: r.published ?? false,
            featured: r.featured ?? false,
            onlineNote: r.online_note,
            livestockMode: r.kind === 'livestock' ? (r.livestock_mode ?? 'pickup_only') : null,
            active: r.active,
          })),
          nextCursor: rows.length > q.limit && last ? encodeCursor(last.name, last.id) : null,
        };
      },
      COMMERCE,
    );
  }

  publish(
    req: AppRequest,
    kind: 'product' | 'livestock',
    id: string,
    input: PublishInput,
  ): Promise<StorefrontItem> {
    return this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        if (kind === 'product') {
          const p = await tx.execute<{ kind: string }>(
            sql`select kind from products where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
          );
          if (!p[0]) throw new AppError('not_found');
          if (p[0].kind !== 'product')
            throw new AppError('validation_failed', 'Services are not sold on the storefront.');
          await tx.execute(sql`
            insert into storefront_items (tenant_id, product_id, published, featured, online_note)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${input.published}, ${input.featured}, ${input.onlineNote})
            on conflict (tenant_id, product_id) where product_id is not null do update set published = excluded.published,
              featured = excluded.featured, online_note = excluded.online_note, updated_at = now()`);
        } else {
          const l = await tx.execute<{ individual_tracking: boolean }>(
            sql`select individual_tracking from species_listings where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
          );
          if (l.length === 0) throw new AppError('not_found');
          // Each tracked animal is chosen by hand at the till; online orders carry heads, not animals.
          if (input.published && l[0]!.individual_tracking)
            throw new AppError(
              'validation_failed',
              'Listings sold one named animal at a time are sold in the shop only, not online.',
            );
          await tx.execute(sql`
            insert into storefront_items (tenant_id, listing_id, published, featured, online_note, livestock_mode)
            values (${ctx.tenantId}::uuid, ${id}::uuid, ${input.published}, ${input.featured}, ${input.onlineNote},
                    ${input.livestockMode})
            on conflict (tenant_id, listing_id) where listing_id is not null do update set published = excluded.published,
              featured = excluded.featured, online_note = excluded.online_note,
              livestock_mode = excluded.livestock_mode, updated_at = now()`);
        }
        await commerceAudit(
          tx,
          ctx,
          input.published ? 'storefront.item_published' : 'storefront.item_hidden',
          kind === 'product' ? 'product' : 'species_listing',
          id,
          { ...input },
        );
        const page = await this.itemRow(tx, ctx, kind, id);
        return page;
      },
      COMMERCE,
    );
  }

  /**
   * Publishes or hides many items in one transaction: the chosen ones, or all matching a filter. Only the
   * published flag changes; each changed item gets its own audit row, as with one at a time.
   */
  bulkPublish(req: AppRequest, input: BulkPublishInput): Promise<BulkPublishResult> {
    return this.scope.run(
      req,
      'storefront.manage',
      async (tx, ctx) => {
        const term = input.filter?.q ? `%${input.filter.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
        const chosen = input.items ? JSON.stringify(input.items.map((i) => ({ k: i.kind, i: i.id }))) : null;
        const rows = await tx.execute<{
          kind: 'product' | 'livestock';
          id: string;
          published: boolean;
          active: boolean;
          tracked: boolean;
        }>(sql`
          select * from (
            select 'product' as kind, p.id, p.name, coalesce(si.published, false) as published,
                   p.status = 'active' as active, false as tracked,
                   coalesce((select min(v.sku) from product_variants v where v.product_id = p.id), '') as code
            from products p
            left join storefront_items si on si.tenant_id = p.tenant_id and si.product_id = p.id
            where p.tenant_id = ${ctx.tenantId}::uuid and p.kind = 'product'
            union all
            select 'livestock', l.id, l.name, coalesce(si.published, false), l.status = 'active',
                   l.individual_tracking, l.code
            from species_listings l
            left join storefront_items si on si.tenant_id = l.tenant_id and si.listing_id = l.id
            where l.tenant_id = ${ctx.tenantId}::uuid
          ) x
          where true
            ${input.filter?.kind ? sql`and x.kind = ${input.filter.kind}` : sql``}
            ${term ? sql`and (x.name ilike ${term} or x.code ilike ${term})` : sql``}
            ${
              chosen
                ? sql`and (x.kind, x.id) in (select r.k, r.i::uuid from jsonb_to_recordset(${chosen}::jsonb) as r(k text, i text))`
                : sql``
            }`);

        const result: BulkPublishResult = {
          changed: 0,
          unchanged: 0,
          skipped: {
            inactive: 0,
            individuallyTracked: 0,
            notFound: input.items
              ? new Set(input.items.map((i) => `${i.kind}:${i.id}`)).size - rows.length
              : 0,
          },
        };
        const change: { product: string[]; livestock: string[] } = { product: [], livestock: [] };
        for (const r of rows) {
          if (r.published === input.published) result.unchanged += 1;
          else if (input.published && !r.active) result.skipped.inactive += 1;
          // Each tracked animal is chosen by hand at the till; online orders carry heads, not animals.
          else if (input.published && r.tracked) result.skipped.individuallyTracked += 1;
          else change[r.kind].push(r.id);
        }

        if (change.product.length > 0)
          await tx.execute(sql`
            insert into storefront_items (tenant_id, product_id, published)
            select ${ctx.tenantId}::uuid, id, ${input.published}
            from unnest(${`{${change.product.join(',')}}`}::uuid[]) as id
            on conflict (tenant_id, product_id) where product_id is not null
            do update set published = excluded.published, updated_at = now()`);
        if (change.livestock.length > 0)
          await tx.execute(sql`
            insert into storefront_items (tenant_id, listing_id, published, livestock_mode)
            select ${ctx.tenantId}::uuid, id, ${input.published}, 'pickup_only'
            from unnest(${`{${change.livestock.join(',')}}`}::uuid[]) as id
            on conflict (tenant_id, listing_id) where listing_id is not null
            do update set published = excluded.published, updated_at = now()`);

        const action = input.published ? 'storefront.item_published' : 'storefront.item_hidden';
        for (const kind of ['product', 'livestock'] as const)
          for (const id of change[kind])
            await commerceAudit(tx, ctx, action, kind === 'product' ? 'product' : 'species_listing', id, {
              published: input.published,
              bulk: true,
            });
        result.changed = change.product.length + change.livestock.length;
        return result;
      },
      COMMERCE,
    );
  }

  private async itemRow(
    tx: Tx,
    ctx: TenantCtx,
    kind: 'product' | 'livestock',
    id: string,
  ): Promise<StorefrontItem> {
    const rows = await tx.execute<{
      code: string;
      name: string;
      category: string | null;
      published: boolean;
      featured: boolean;
      online_note: string | null;
      livestock_mode: 'pickup_only' | 'pickup_and_delivery' | null;
      active: boolean;
    }>(
      kind === 'product'
        ? sql`select coalesce((select min(v.sku) from product_variants v where v.product_id = p.id), '') as code,
                 p.name, c.name as category, si.published, si.featured, si.online_note, null as livestock_mode,
                 p.status = 'active' as active
              from products p left join product_categories c on c.id = p.category_id
              join storefront_items si on si.product_id = p.id
              where p.tenant_id = ${ctx.tenantId}::uuid and p.id = ${id}::uuid`
        : sql`select l.code, l.name, null as category, si.published, si.featured, si.online_note, si.livestock_mode,
                 l.status = 'active' as active
              from species_listings l join storefront_items si on si.listing_id = l.id
              where l.tenant_id = ${ctx.tenantId}::uuid and l.id = ${id}::uuid`,
    );
    const r = rows[0]!;
    return {
      kind,
      id,
      code: r.code,
      name: r.name,
      category: r.category,
      published: r.published,
      featured: r.featured,
      onlineNote: r.online_note,
      livestockMode: kind === 'livestock' ? r.livestock_mode : null,
      active: r.active,
    };
  }
}

export function encodeCursor(n: string, i: string): string {
  return Buffer.from(JSON.stringify({ n, i })).toString('base64url');
}

export function decodeCursor(c: string): { n: string; i: string } {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as { n?: unknown; i?: unknown };
    if (typeof v.n === 'string' && typeof v.i === 'string' && uuid.safeParse(v.i).success)
      return { n: v.n, i: v.i };
  } catch {
    // Falls through.
  }
  throw new AppError('validation_failed', 'Invalid cursor.');
}

@Controller('storefront')
export class StorefrontSettingsController {
  constructor(@Inject(StorefrontSettingsService) private readonly svc: StorefrontSettingsService) {}

  @Get('settings')
  get(@Req() req: AppRequest) {
    return this.svc.get(req);
  }

  @Patch('settings')
  update(@Body(new ZodPipe(updateStorefrontSettingsRequest)) body: SettingsPatch, @Req() req: AppRequest) {
    return this.svc.update(req, body);
  }

  @Put('gateway')
  connect(@Body(new ZodPipe(connectGatewayRequest)) body: ConnectInput, @Req() req: AppRequest) {
    return this.svc.connect(req, body);
  }

  @Patch('gateway')
  methods(
    @Body(new ZodPipe(gatewayMethodsRequest)) body: z.infer<typeof gatewayMethodsRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setMethods(req, body.methods);
  }

  @Delete('gateway')
  @HttpCode(200)
  disconnect(@Req() req: AppRequest) {
    return this.svc.disconnect(req);
  }

  @Get('branches')
  branches(@Req() req: AppRequest) {
    return this.svc.branches(req);
  }

  @Put('branches/:branchId')
  upsertBranch(
    @Param('branchId', new ZodPipe(uuid)) branchId: string,
    @Body(new ZodPipe(upsertStorefrontBranchRequest)) body: BranchInput,
    @Req() req: AppRequest,
  ) {
    return this.svc.upsertBranch(req, branchId, body);
  }

  @Get('zones')
  zones(
    // The query object, not the single parameter: ZodPipe reads a missing value as {} (for empty bodies).
    @Query(new ZodPipe(z.object({ branchId: uuid.optional() }))) { branchId }: { branchId?: string },
    @Req() req: AppRequest,
  ) {
    return this.svc.zones(req, branchId);
  }

  @Post('zones')
  createZone(@Body(new ZodPipe(createZoneRequest)) body: ZoneInput, @Req() req: AppRequest) {
    return this.svc.createZone(req, body);
  }

  @Patch('zones/:id')
  updateZone(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateZoneRequest)) body: ZonePatch,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateZone(req, id, body);
  }

  @Get('items')
  items(@Query(new ZodPipe(storefrontItemQuery)) q: ItemQuery, @Req() req: AppRequest) {
    return this.svc.items(req, q);
  }

  @Post('items/bulk')
  @HttpCode(200)
  bulkPublish(@Body(new ZodPipe(bulkPublishRequest)) body: BulkPublishInput, @Req() req: AppRequest) {
    return this.svc.bulkPublish(req, body);
  }

  @Put('items/:kind/:id')
  publish(
    @Param('kind', new ZodPipe(storefrontItemKind)) kind: 'product' | 'livestock',
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(publishItemRequest)) body: PublishInput,
    @Req() req: AppRequest,
  ) {
    return this.svc.publish(req, kind, id, body);
  }
}
