import type { ErrorCode } from '@abos/contracts';

export const STATUS: Record<ErrorCode, number> = {
  validation_failed: 400,
  not_found: 404,
  unauthenticated: 401,
  invalid_credentials: 401,
  session_expired: 401,
  mfa_required: 403,
  mfa_invalid_code: 400,
  mfa_already_enabled: 409,
  mfa_not_enabled: 409,
  mfa_setup_not_started: 409,
  email_not_verified: 403,
  email_taken: 409,
  token_invalid: 400,
  forbidden: 403,
  tenant_required: 400,
  tenant_not_member: 403,
  tenant_suspended: 403,
  slug_taken: 409,
  code_taken: 409,
  name_taken: 409,
  branch_not_visible: 403,
  already_member: 409,
  invitation_pending: 409,
  invitation_email_mismatch: 403,
  cannot_change_owner: 409,
  role_escalation: 403,
  system_role_readonly: 409,
  role_in_use: 409,
  idempotency_key_reused: 422,
  idempotency_in_progress: 409,
  rate_limited: 429,
  feature_not_in_plan: 403,
  subscription_inactive: 402,
  plan_limit_reached: 409,
  plan_not_configured: 503,
  support_read_only: 403,
  sku_taken: 409,
  barcode_taken: 409,
  barcode_invalid: 400,
  image_invalid: 400,
  insufficient_stock: 409,
  not_stockable: 400,
  lot_required: 400,
  lot_mismatch: 409,
  invalid_status: 409,
  quantity_exceeded: 409,
  invoice_number_taken: 409,
  file_invalid: 400,
  provider_not_configured: 503,
  idempotency_required: 400,
  session_required: 409,
  session_open: 409,
  payment_short: 422,
  payment_invalid: 422,
  sale_not_voidable: 409,
  return_exceeds_sale: 422,
  number_unavailable: 409,
  sync_pending: 409,
  setup_complete: 409,
  customer_exists: 409,
  points_insufficient: 409,
  credit_unavailable: 409,
  credit_limit_exceeded: 409,
  allocation_invalid: 422,
  balance_outstanding: 409,
  journal_unbalanced: 422,
  period_locked: 409,
  account_in_use: 409,
  invoice_has_payments: 409,
  setup_code_invalid: 403,
  quarantine_not_complete: 409,
  batch_not_saleable: 409,
  tank_not_empty: 409,
  facts_uncited: 422,
  ai_disabled: 403,
  ai_credits_exhausted: 402,
  ai_refused: 422,
  ai_output_invalid: 502,
  ai_provider_error: 502,
  proposal_not_pending: 409,
  photo_unavailable: 409,
  shop_code_invalid: 404,
  shop_already_linked: 409,
  link_not_active: 409,
  customer_limit_reached: 409,
  customer_ai_off: 403,
  customer_ai_cap_reached: 402,
  crm_link_exists: 409,
  crm_link_not_open: 409,
  quotation_expired: 409,
  bill_mismatch: 422,
  crm_link_required: 403,
  store_unavailable: 404,
  not_sold_online: 422,
  delivery_unavailable: 422,
  payment_gateway_error: 502,
  order_mismatch: 422,
  order_not_payable: 409,
  invitation_invalid: 410,
  wholesale_unavailable: 403,
  buyer_exists: 409,
  device_unauthorized: 401,
  device_not_assigned: 409,
  output_overridden: 409,
  safety_limit: 422,
  device_offline: 409,
  internal_error: 500,
};

const DEFAULT_MESSAGES: Partial<Record<ErrorCode, string>> = {
  unauthenticated: 'Sign in to continue.',
  invalid_credentials: 'The email or password is wrong.',
  session_expired: 'Your session has ended. Sign in again.',
  forbidden: 'You do not have permission to do this.',
  tenant_not_member: 'You are not a member of this business.',
  tenant_suspended: 'This business is suspended.',
  email_not_verified: 'Verify your email address first.',
  token_invalid: 'This link is invalid or has expired.',
  slug_taken: 'That web address is already in use.',
  code_taken: 'That code is already in use.',
  name_taken: 'That name is already in use.',
  email_taken: 'An account with this email already exists.',
  already_member: 'This person is already a member.',
  invitation_pending: 'This person already has a pending invitation.',
  invitation_email_mismatch: 'This invitation was sent to a different email address.',
  cannot_change_owner: 'The owner cannot be changed, suspended or removed.',
  role_escalation: 'You cannot grant permissions you do not have.',
  system_role_readonly: 'Built-in roles cannot be changed. Create a custom role instead.',
  role_in_use: 'Remove this role from its members first.',
  rate_limited: 'Too many requests. Try again shortly.',
  feature_not_in_plan: 'Your plan does not include this. Upgrade to use it.',
  subscription_inactive: 'Your subscription is not active. Renew it to use this.',
  plan_limit_reached: "You have reached your plan's limit for this. Upgrade or ask for a higher limit.",
  plan_not_configured: 'No plan is set up for new businesses yet. Contact support.',
  support_read_only: 'Support access is read-only.',
  sku_taken: 'That SKU is already in use.',
  barcode_taken: 'That barcode is already on another product.',
  barcode_invalid: 'That barcode is not valid.',
  image_invalid: 'Upload a JPEG, PNG or WebP image of at most 5 MB.',
  insufficient_stock: 'There is not enough stock for this.',
  not_stockable: 'Services do not hold stock.',
  lot_required: 'This product tracks expiry: give a lot code and expiry date.',
  lot_mismatch: 'That lot code is already recorded with a different expiry date.',
  invalid_status: "This cannot be done in the document's current status.",
  quantity_exceeded: 'The quantity is more than is left to receive or return.',
  invoice_number_taken: 'This supplier already has an invoice with that number.',
  file_invalid: 'The file could not be read.',
  provider_not_configured: 'This service is not set up on the server yet.',
  idempotency_required: 'This request needs an Idempotency-Key header.',
  session_required: 'Open a cash session on this terminal first.',
  session_open: 'This terminal still has an open cash session.',
  payment_short: 'The payments do not cover the total.',
  payment_invalid: 'A payment is not valid for this sale.',
  sale_not_voidable: 'This sale can no longer be voided.',
  return_exceeds_sale: 'That is more than was sold and not yet returned.',
  number_unavailable: 'That invoice number is not free on this terminal.',
  sync_pending: 'Some invoice numbers have not reached the server yet. Sync the till first.',
  setup_complete: 'This installation is already set up. Sign in instead.',
  setup_code_invalid: 'That setup code is not right. Use the code the API printed when it started.',
  customer_exists: 'A customer with this email already exists.',
  points_insufficient: 'The customer does not have enough loyalty points.',
  credit_unavailable: 'This customer cannot buy on account (no credit limit, on hold or archived).',
  credit_limit_exceeded: 'This would take the customer over their credit limit.',
  allocation_invalid: 'The amounts do not match what is open on the account.',
  balance_outstanding: 'The customer still owes money or has points. Settle the account first.',
  journal_unbalanced: 'Debits and credits must be equal.',
  period_locked:
    'That date is in a locked month. Use a date after the lock, or ask an accountant to reopen the month.',
  account_in_use:
    'This account already has entries, so its type cannot change. Archive it and add a new one.',
  invoice_has_payments: 'Payments are recorded against this invoice. Void them first.',
  batch_not_saleable:
    'This livestock batch is not saleable: animals in quarantine, on hold or sick are never sold.',
  quarantine_not_complete:
    'The quarantine period has not ended. Releasing early needs the early-release permission and a reason.',
  tank_not_empty: 'This tank still holds livestock. Move or record them first.',
  facts_uncited: 'Every fact needs a source before the species can be published.',
  ai_disabled: 'AI is switched off for this business or for this feature.',
  ai_credits_exhausted:
    'This month’s AI credits are used up. They renew on the first of next month, or ask for add-on credits.',
  ai_refused: 'The AI model declined this request.',
  ai_output_invalid: 'The AI answer could not be used. Nothing was saved; try again.',
  ai_provider_error: 'The AI service is not answering right now. Try again shortly.',
  proposal_not_pending: 'This proposal has already been confirmed, rejected or has expired.',
  photo_unavailable: 'This photo has been used already or has expired. Upload it again.',
  shop_code_invalid: 'No shop uses this code for the customer app. Check the code with the shop.',
  shop_already_linked: 'You are already linked to this shop.',
  link_not_active: 'This shop link has ended. Link to the shop again first.',
  customer_limit_reached: 'You have reached the most you can add here. Remove one first.',
  customer_ai_off: 'This shop does not offer AI in the customer app.',
  customer_ai_cap_reached:
    "You have used this month's AI allowance at this shop. It renews at the start of next month.",
  crm_link_exists: 'This customer already has a linked or pending customer record at this shop.',
  crm_link_not_open: 'This customer record request is no longer open.',
  quotation_expired: 'This quotation is past its valid-until date. Ask the shop for a new one.',
  bill_mismatch:
    'A service bill is charged whole, to its own customer: add every line of the bill and no others from it.',
  crm_link_required: 'Link your customer record at this shop first.',
  store_unavailable: 'This shop is not taking online orders.',
  not_sold_online: 'Something in the cart is not sold online.',
  delivery_unavailable: 'This order cannot be delivered there. Choose pickup or another address.',
  payment_gateway_error: 'The payment provider did not answer. Try again in a moment.',
  order_mismatch: 'The sale must carry the whole online order as it was placed.',
  order_not_payable: 'This order cannot be paid now.',
  invitation_invalid: 'This invitation is no longer open. Ask the shop for a new one.',
  wholesale_unavailable: 'You are not set up to order for a business at this shop.',
  device_unauthorized: 'The device id or secret is wrong, or the device is not active.',
  device_not_assigned: 'Place the device on a tank first.',
  output_overridden:
    'Someone switched this output by hand at the device; ABOS does not override a local switch.',
  safety_limit: 'Refused: this is outside the output’s safety limits.',
  device_offline: 'The device is disabled or retired, or the business has no IoT in its plan.',
  not_found: 'Not found.',
  internal_error: 'Something went wrong.',
};

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message?: string,
    readonly details?: unknown,
  ) {
    super(message ?? DEFAULT_MESSAGES[code] ?? code);
  }

  get status(): number {
    return STATUS[this.code];
  }
}

/** Unique constraints whose violation is a user-facing conflict. */
const UNIQUE_CODES: Record<string, ErrorCode> = {
  tenants_slug_key: 'slug_taken',
  branches_tenant_code_key: 'code_taken',
  warehouses_tenant_code_key: 'code_taken',
  pos_terminals_tenant_code_key: 'code_taken',
  cash_sessions_one_open: 'session_open',
  roles_tenant_name_key: 'name_taken',
  users_email_key: 'email_taken',
  invitations_one_pending: 'invitation_pending',
  memberships_tenant_user_key: 'already_member',
  product_variants_tenant_sku_key: 'sku_taken',
  product_barcodes_tenant_code_key: 'barcode_taken',
  product_categories_tenant_name_key: 'name_taken',
  subscription_plans_code_key: 'code_taken',
  suppliers_tenant_code_key: 'code_taken',
  supplier_invoices_number_key: 'invoice_number_taken',
  sales_invoice_key: 'number_unavailable',
  customers_tenant_email_key: 'customer_exists',
  price_lists_tenant_name_key: 'name_taken',
  gl_accounts_tenant_code_key: 'code_taken',
  expense_categories_tenant_name_key: 'name_taken',
  tanks_tenant_code_key: 'code_taken',
  species_listings_tenant_code_key: 'sku_taken',
  livestock_items_tenant_tag_key: 'code_taken',
  species_scientific_name_key: 'name_taken',
  customer_shop_links_active_key: 'shop_already_linked',
};

interface PgLike {
  code?: string;
  message?: string;
  constraint_name?: string;
  constraint?: string;
  detail?: string;
}

function pgError(e: unknown): PgLike | null {
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur; i++) {
    const c = cur as PgLike & { cause?: unknown };
    if (typeof c.code === 'string' && /^[0-9A-Z]{5}$/.test(c.code)) return c;
    cur = c.cause;
  }
  return null;
}

/** Turns database errors raised by guards, RLS and constraints into API errors. */
export function fromDatabaseError(e: unknown): AppError | null {
  const pg = pgError(e);
  if (!pg) return null;
  const constraint = pg.constraint_name ?? pg.constraint ?? '';
  if (pg.code === 'AB000') {
    const code = (pg.message ?? '') as ErrorCode;
    // DETAIL carries the subject, e.g. which limit was reached.
    const details = pg.detail ? { subject: pg.detail } : undefined;
    return code in STATUS
      ? new AppError(code, undefined, details)
      : new AppError('validation_failed', pg.message, details);
  }
  if (pg.code === '23505') return new AppError(UNIQUE_CODES[constraint] ?? 'validation_failed');
  if (pg.code === '23503') {
    if (constraint === 'membership_roles_role_fk') return new AppError('role_in_use');
    return new AppError('validation_failed', 'A referenced record does not exist.');
  }
  if (pg.code === '42501') return new AppError('forbidden');
  if (pg.code === '23514' || pg.code === '22P02') return new AppError('validation_failed');
  return null;
}
