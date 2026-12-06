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
  addressRequest,
  createCustomerRequest,
  type Customer,
  type CustomerSummary,
  customerQuery,
  type PosCustomer,
  posCustomerQuery,
  quickCustomerRequest,
  setCreditRequest,
  updateAddressRequest,
  updateCustomerRequest,
  uuid,
  memberCode,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  CRM,
  creditAvailable,
  hasFeature,
  iso,
  likeOf,
  loadCustomerRow,
  openItems,
  tenantToday,
} from './common.js';

type CreateCustomer = z.infer<typeof createCustomerRequest>;
type UpdateCustomer = z.infer<typeof updateCustomerRequest>;
type AddressInput = z.infer<typeof addressRequest>;

/**
 * Customer records (spec §3.8): contact details, classification, communication preferences and
 * marketing consent, addresses, purchase statistics, loyalty points and the amount owed. The till
 * looks customers up and adds new ones quickly; credit terms and price lists need their own
 * permissions, which a database trigger checks again column by column (ADR-024).
 */
@Injectable()
export class CustomersService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  list(req: AppRequest, q: z.infer<typeof customerQuery>) {
    return this.scope.run(
      req,
      'customers.read',
      async (tx, ctx) => {
        const term = q.q ? likeOf(q.q) : null;
        const rows = await tx.execute<SummaryRow>(sql`${summarySelect}
          where c.tenant_id = ${ctx.tenantId}::uuid
            ${q.status ? sql`and c.status = ${q.status}` : sql``}
            ${q.classification ? sql`and c.classification = ${q.classification}` : sql``}
            ${q.credit === undefined ? sql`` : q.credit ? sql`and c.credit_limit is not null` : sql`and c.credit_limit is null`}
            ${q.priceListId ? sql`and c.price_list_id = ${q.priceListId}::uuid` : sql``}
            ${
              term
                ? sql`and (c.name ilike ${term} or c.code ilike ${term} or c.email ilike ${term}
                    or c.phone ilike ${term} or c.contact_name ilike ${term})`
                : sql``
            }
            ${q.cursor ? sql`and c.id < ${q.cursor}::uuid` : sql``}
          order by c.id desc limit ${q.limit + 1}`);
        const page = rows.slice(0, q.limit);
        return {
          items: page.map(toSummary),
          nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
        };
      },
      CRM,
    );
  }

  get(req: AppRequest, id: string): Promise<Customer> {
    return this.scope.run(req, 'customers.read', (tx, ctx) => this.load(tx, ctx, id), CRM);
  }

  create(req: AppRequest, input: CreateCustomer): Promise<Customer> {
    return this.scope.run(
      req,
      'customers.manage',
      async (tx, ctx) => {
        const id = await this.createIn(tx, ctx, input);
        return this.load(tx, ctx, id);
      },
      CRM,
    );
  }

  /** Creates a customer in the caller's transaction (also used by the till and the import). */
  async createIn(tx: Tx, ctx: TenantCtx, input: CreateCustomer): Promise<string> {
    if (input.priceListId) await this.assertPriceList(tx, ctx, input.priceListId);
    const codes = await tx.execute<{ n: string }>(sql`select app_next_number('customer', 'CUS') as n`);
    const rows = await tx.execute<{ id: string }>(sql`
      insert into customers (tenant_id, code, name, kind, contact_name, email, phone, tin, classification,
        preferred_channel, marketing_opt_in, notes, price_list_id, created_by)
      values (${ctx.tenantId}::uuid, ${codes[0]!.n}, ${input.name}, ${input.kind}, ${input.contactName},
        ${input.email}, ${input.phone}, ${input.tin}, ${input.classification}, ${input.preferredChannel},
        ${input.marketingOptIn}, ${input.notes}, ${input.priceListId}::uuid, ${ctx.userId}::uuid)
      returning id`);
    const id = rows[0]!.id;
    if (input.address) await this.insertAddress(tx, ctx, id, { ...input.address, isDefault: true });
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'customer.created',
      entityType: 'customer',
      entityId: id,
      metadata: {
        code: codes[0]!.n,
        classification: input.classification,
        marketingOptIn: input.marketingOptIn,
      },
      ip: ctx.ip,
    });
    return id;
  }

  update(req: AppRequest, id: string, input: UpdateCustomer): Promise<Customer> {
    return this.scope.run(
      req,
      ['customers.manage', 'price_lists.manage'],
      async (tx, ctx) => {
        await loadCustomerRow(tx, ctx, id);
        if (input.priceListId) await this.assertPriceList(tx, ctx, input.priceListId);
        const cols: Record<string, string> = {
          name: 'name',
          kind: 'kind',
          contactName: 'contact_name',
          email: 'email',
          phone: 'phone',
          tin: 'tin',
          classification: 'classification',
          preferredChannel: 'preferred_channel',
          marketingOptIn: 'marketing_opt_in',
          notes: 'notes',
          status: 'status',
          priceListId: 'price_list_id',
        };
        const sets = Object.entries(input)
          .filter(([k, v]) => v !== undefined && cols[k])
          .map(([k, v]) =>
            k === 'priceListId'
              ? sql`price_list_id = ${v as string | null}::uuid`
              : sql`${sql.identifier(cols[k]!)} = ${v as string | boolean | null}`,
          );
        await tx.execute(
          sql`update customers set ${sql.join(sets, sql`, `)} where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
        );
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: input.status === 'archived' ? 'customer.archived' : 'customer.updated',
          entityType: 'customer',
          entityId: id,
          metadata: { fields: Object.keys(input) },
          ip: ctx.ip,
        });
        return this.load(tx, ctx, id);
      },
      CRM,
    );
  }

  /** Credit limit, payment terms and hold (customers.credit, wholesale). */
  setCredit(req: AppRequest, id: string, input: z.infer<typeof setCreditRequest>): Promise<Customer> {
    return this.scope.run(
      req,
      'customers.credit',
      async (tx, ctx) => {
        if (!(await hasFeature(tx, 'wholesale')))
          throw new AppError('feature_not_in_plan', undefined, { feature: 'wholesale' });
        const before = await loadCustomerRow(tx, ctx, id);
        await tx.execute(sql`
          update customers set credit_limit = ${input.creditLimit}, payment_terms_days = ${input.paymentTermsDays},
            credit_hold = ${input.creditHold}
          where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`);
        await appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'customer.credit_set',
          entityType: 'customer',
          entityId: id,
          metadata: {
            from: {
              creditLimit: before.credit_limit === null ? null : Number(before.credit_limit),
              paymentTermsDays: before.payment_terms_days,
              creditHold: before.credit_hold,
            },
            to: input,
          },
          ip: ctx.ip,
        });
        return this.load(tx, ctx, id);
      },
      CRM,
    );
  }

  addAddress(req: AppRequest, id: string, input: AddressInput): Promise<Customer> {
    return this.scope.run(
      req,
      'customers.manage',
      async (tx, ctx) => {
        await loadCustomerRow(tx, ctx, id);
        const addressId = await this.insertAddress(tx, ctx, id, input);
        await this.auditAddress(tx, ctx, id, 'customer.address_added', addressId);
        return this.load(tx, ctx, id);
      },
      CRM,
    );
  }

  updateAddress(
    req: AppRequest,
    id: string,
    addressId: string,
    input: z.infer<typeof updateAddressRequest>,
  ): Promise<Customer> {
    return this.scope.run(
      req,
      'customers.manage',
      async (tx, ctx) => {
        await this.assertAddress(tx, ctx, id, addressId);
        if (input.isDefault) await this.clearDefault(tx, id);
        const cols: Record<string, string> = {
          label: 'label',
          line1: 'line1',
          line2: 'line2',
          city: 'city',
          province: 'province',
          postalCode: 'postal_code',
          country: 'country',
          isDefault: 'is_default',
        };
        const sets = Object.entries(input)
          .filter(([k, v]) => v !== undefined && cols[k])
          .map(([k, v]) => sql`${sql.identifier(cols[k]!)} = ${v as string | boolean | null}`);
        await tx.execute(
          sql`update customer_addresses set ${sql.join(sets, sql`, `)} where id = ${addressId}::uuid`,
        );
        await this.auditAddress(tx, ctx, id, 'customer.address_updated', addressId);
        return this.load(tx, ctx, id);
      },
      CRM,
    );
  }

  removeAddress(req: AppRequest, id: string, addressId: string): Promise<void> {
    return this.scope.run(
      req,
      'customers.manage',
      async (tx, ctx) => {
        await this.assertAddress(tx, ctx, id, addressId);
        await tx.execute(sql`delete from customer_addresses where id = ${addressId}::uuid`);
        await this.auditAddress(tx, ctx, id, 'customer.address_removed', addressId);
      },
      CRM,
    );
  }

  /** The till's search: code, name, phone or email; active customers only. */
  posLookup(req: AppRequest, q: z.infer<typeof posCustomerQuery>): Promise<{ items: PosCustomer[] }> {
    return this.scope.run(
      req,
      ['pos.sell', 'customers.read'],
      async (tx, ctx) => {
        // A scanned or typed member card from the customer app (Milestone 10b) finds that customer only.
        const member = memberCode.safeParse(q.q);
        if (member.success) {
          const found = await tx.execute<{ id: string | null }>(
            sql`select app_customer_by_member_code(${member.data}) as id`,
          );
          const id = found[0]?.id;
          return {
            items: id ? [await this.posCustomer(tx, ctx, id, await hasFeature(tx, 'wholesale'))] : [],
          };
        }
        const term = likeOf(q.q);
        const rows = await tx.execute<{ id: string }>(sql`
          select c.id from customers c
          where c.tenant_id = ${ctx.tenantId}::uuid and c.status = 'active'
            and (upper(c.code) = upper(${q.q}) or c.name ilike ${term} or c.phone ilike ${term} or c.email ilike ${term})
          order by (upper(c.code) = upper(${q.q})) desc, c.name, c.id limit ${q.limit}`);
        const wholesale = await hasFeature(tx, 'wholesale');
        const items: PosCustomer[] = [];
        for (const r of rows) items.push(await this.posCustomer(tx, ctx, r.id, wholesale));
        return { items };
      },
      CRM,
    );
  }

  /** Adds a customer from the till with only the basics (pos.sell). */
  quickAdd(req: AppRequest, input: z.infer<typeof quickCustomerRequest>): Promise<PosCustomer> {
    return this.scope.run(
      req,
      ['pos.sell', 'customers.manage'],
      async (tx, ctx) => {
        const id = await this.createIn(tx, ctx, {
          name: input.name,
          kind: 'individual',
          contactName: null,
          email: input.email,
          phone: input.phone,
          tin: null,
          classification: 'retail',
          preferredChannel: 'none',
          marketingOptIn: input.marketingOptIn,
          notes: null,
          address: null,
          priceListId: null,
        });
        return this.posCustomer(tx, ctx, id, await hasFeature(tx, 'wholesale'));
      },
      CRM,
    );
  }

  async posCustomer(tx: Tx, ctx: TenantCtx, id: string, wholesale: boolean): Promise<PosCustomer> {
    const r = await loadCustomerRow(tx, ctx, id);
    const extra = await tx.execute<{
      phone: string | null;
      email: string | null;
      classification: PosCustomer['classification'];
      price_list_name: string | null;
    }>(sql`
      select c.phone, c.email, c.classification, pl.name as price_list_name
      from customers c left join price_lists pl on pl.id = c.price_list_id and pl.status = 'active'
      where c.id = ${id}::uuid`);
    const e = extra[0]!;
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      phone: e.phone,
      email: e.email,
      tin: r.tin,
      address: r.address,
      classification: e.classification,
      priceListName: wholesale ? e.price_list_name : null,
      points: Number(r.points),
      creditAvailable: wholesale ? creditAvailable(r) : null,
    };
  }

  async load(tx: Tx, ctx: TenantCtx, id: string): Promise<Customer> {
    const rows = await tx.execute<
      SummaryRow & {
        contact_name: string | null;
        notes: string | null;
        preferred_channel: Customer['preferredChannel'];
        marketing_opt_in: boolean;
        marketing_opt_in_at: string | null;
        payment_terms_days: number;
        credit_hold: boolean;
        updated_at: string;
      }
    >(sql`${summarySelect} where c.tenant_id = ${ctx.tenantId}::uuid and c.id = ${id}::uuid`);
    const r = rows[0];
    if (!r) throw new AppError('not_found', 'Customer not found.');
    const addresses = await tx.execute<{
      id: string;
      label: string | null;
      line1: string;
      line2: string | null;
      city: string | null;
      province: string | null;
      postal_code: string | null;
      country: string;
      is_default: boolean;
    }>(sql`
      select id, label, line1, line2, city, province, postal_code, country, is_default from customer_addresses
      where tenant_id = ${ctx.tenantId}::uuid and customer_id = ${id}::uuid order by is_default desc, id`);
    const stats = await tx.execute<{ n: string; spent: string; last: string | null }>(sql`
      select count(*) as n,
             coalesce(sum(s.total), 0) - coalesce(sum((select coalesce(sum(x.refund_total), 0) from sale_returns x
               where x.sale_id = s.id)), 0) as spent,
             max(s.sold_at) as last
      from sales s where s.tenant_id = ${ctx.tenantId}::uuid and s.customer_id = ${id}::uuid and s.status = 'completed'`);
    const today = await tenantToday(tx, ctx);
    const overdue = (await openItems(tx, ctx, id, today))
      .filter((i) => i.daysOverdue > 0)
      .reduce((a, i) => a + i.open, 0);
    const summary = toSummary(r);
    return {
      ...summary,
      contactName: r.contact_name,
      notes: r.notes,
      preferredChannel: r.preferred_channel,
      marketingOptIn: r.marketing_opt_in,
      marketingOptInAt: iso(r.marketing_opt_in_at),
      addresses: addresses.map((a) => ({
        id: a.id,
        label: a.label,
        line1: a.line1,
        line2: a.line2,
        city: a.city,
        province: a.province,
        postalCode: a.postal_code,
        country: a.country,
        isDefault: a.is_default,
      })),
      credit: {
        creditLimit: summary.creditLimit,
        paymentTermsDays: r.payment_terms_days,
        creditHold: r.credit_hold,
        balance: summary.accountBalance,
        available:
          summary.creditLimit === null ? null : Math.max(0, summary.creditLimit - summary.accountBalance),
        overdue,
      },
      stats: {
        salesCount: Number(stats[0]!.n),
        totalSpent: Number(stats[0]!.spent),
        lastPurchaseAt: iso(stats[0]!.last),
      },
      updatedAt: iso(r.updated_at)!,
    };
  }

  private async insertAddress(tx: Tx, ctx: TenantCtx, customerId: string, a: AddressInput): Promise<string> {
    const existing = await tx.execute<{ n: string }>(
      sql`select count(*) as n from customer_addresses where customer_id = ${customerId}::uuid`,
    );
    const isDefault = a.isDefault || Number(existing[0]!.n) === 0;
    if (isDefault) await this.clearDefault(tx, customerId);
    const rows = await tx.execute<{ id: string }>(sql`
      insert into customer_addresses (tenant_id, customer_id, label, line1, line2, city, province, postal_code, country,
        is_default)
      values (${ctx.tenantId}::uuid, ${customerId}::uuid, ${a.label}, ${a.line1}, ${a.line2}, ${a.city}, ${a.province},
        ${a.postalCode}, ${a.country}, ${isDefault})
      returning id`);
    return rows[0]!.id;
  }

  private async clearDefault(tx: Tx, customerId: string) {
    await tx.execute(
      sql`update customer_addresses set is_default = false where customer_id = ${customerId}::uuid and is_default`,
    );
  }

  private async assertAddress(tx: Tx, ctx: TenantCtx, customerId: string, addressId: string) {
    const rows = await tx.execute<{ id: string }>(sql`
      select id from customer_addresses
      where tenant_id = ${ctx.tenantId}::uuid and customer_id = ${customerId}::uuid and id = ${addressId}::uuid`);
    if (!rows[0]) throw new AppError('not_found', 'Address not found.');
  }

  private async auditAddress(tx: Tx, ctx: TenantCtx, customerId: string, action: string, addressId: string) {
    await appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'customer',
      entityId: customerId,
      metadata: { addressId },
      ip: ctx.ip,
    });
  }

  private async assertPriceList(tx: Tx, ctx: TenantCtx, id: string) {
    const rows = await tx.execute<{ status: string }>(
      sql`select status from price_lists where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid`,
    );
    if (!rows[0]) throw new AppError('not_found', 'Price list not found.');
    if (rows[0].status !== 'active') throw new AppError('validation_failed', 'That price list is archived.');
  }
}

interface SummaryRow extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  kind: CustomerSummary['kind'];
  email: string | null;
  phone: string | null;
  tin: string | null;
  classification: CustomerSummary['classification'];
  status: CustomerSummary['status'];
  price_list_id: string | null;
  price_list_name: string | null;
  points: string;
  account: string;
  credit_limit: string | null;
  created_at: string;
}

const summarySelect = sql`
  select c.id, c.code, c.name, c.kind, c.email, c.phone, c.tin, c.classification, c.status, c.price_list_id,
         pl.name as price_list_name, coalesce(b.points, 0) - app_loyalty_due(c.id) as points,
         coalesce(b.account, 0) as account, c.credit_limit, c.created_at, c.contact_name, c.notes,
         c.preferred_channel, c.marketing_opt_in, c.marketing_opt_in_at, c.payment_terms_days, c.credit_hold,
         c.updated_at
  from customers c
  left join customer_balances b on b.customer_id = c.id
  left join price_lists pl on pl.id = c.price_list_id`;

function toSummary(r: SummaryRow): CustomerSummary {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    kind: r.kind,
    email: r.email,
    phone: r.phone,
    tin: r.tin,
    classification: r.classification,
    status: r.status,
    priceListId: r.price_list_id,
    priceListName: r.price_list_name,
    points: Number(r.points),
    accountBalance: Number(r.account),
    creditLimit: r.credit_limit === null ? null : Number(r.credit_limit),
    createdAt: iso(r.created_at)!,
  };
}

@Controller()
export class CustomersController {
  constructor(@Inject(CustomersService) private readonly svc: CustomersService) {}

  @Get('customers')
  list(@Query(new ZodPipe(customerQuery)) q: z.infer<typeof customerQuery>, @Req() req: AppRequest) {
    return this.svc.list(req, q);
  }

  @Post('customers')
  create(@Body(new ZodPipe(createCustomerRequest)) body: CreateCustomer, @Req() req: AppRequest) {
    return this.svc.create(req, body);
  }

  @Get('customers/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch('customers/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateCustomerRequest)) body: UpdateCustomer,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Put('customers/:id/credit')
  credit(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(setCreditRequest)) body: z.infer<typeof setCreditRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.setCredit(req, id, body);
  }

  @Post('customers/:id/addresses')
  addAddress(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(addressRequest)) body: AddressInput,
    @Req() req: AppRequest,
  ) {
    return this.svc.addAddress(req, id, body);
  }

  @Patch('customers/:id/addresses/:addressId')
  updateAddress(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('addressId', new ZodPipe(uuid)) addressId: string,
    @Body(new ZodPipe(updateAddressRequest)) body: z.infer<typeof updateAddressRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.updateAddress(req, id, addressId, body);
  }

  @Delete('customers/:id/addresses/:addressId')
  @HttpCode(204)
  removeAddress(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Param('addressId', new ZodPipe(uuid)) addressId: string,
    @Req() req: AppRequest,
  ) {
    return this.svc.removeAddress(req, id, addressId);
  }

  @Get('pos/customers')
  posLookup(
    @Query(new ZodPipe(posCustomerQuery)) q: z.infer<typeof posCustomerQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.posLookup(req, q);
  }

  @Post('pos/customers')
  quickAdd(
    @Body(new ZodPipe(quickCustomerRequest)) body: z.infer<typeof quickCustomerRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.quickAdd(req, body);
  }
}
