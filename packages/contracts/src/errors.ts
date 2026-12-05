/**
 * Every error code the API returns. Clients branch on `code`, never on the message.
 * The body of every error response is `{ error: { code, message, details? } }`.
 */
export const ERROR_CODES = [
  'validation_failed',
  'not_found',
  'unauthenticated',
  'invalid_credentials',
  'session_expired',
  'mfa_required',
  'mfa_invalid_code',
  'mfa_already_enabled',
  'mfa_not_enabled',
  'mfa_setup_not_started',
  'email_not_verified',
  'email_taken',
  'token_invalid',
  'forbidden',
  'tenant_required',
  'tenant_not_member',
  'tenant_suspended',
  'slug_taken',
  'code_taken',
  'name_taken',
  'branch_not_visible',
  'already_member',
  'invitation_pending',
  'invitation_email_mismatch',
  'cannot_change_owner',
  'role_escalation',
  'system_role_readonly',
  'role_in_use',
  'idempotency_key_reused',
  'idempotency_in_progress',
  'rate_limited',
  'feature_not_in_plan',
  'subscription_inactive',
  'plan_limit_reached',
  'plan_not_configured',
  'support_read_only',
  'sku_taken',
  'barcode_taken',
  'barcode_invalid',
  'image_invalid',
  'insufficient_stock',
  'not_stockable',
  'lot_required',
  'lot_mismatch',
  'invalid_status',
  'quantity_exceeded',
  'invoice_number_taken',
  'file_invalid',
  'provider_not_configured',
  'internal_error',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  error: { code: ErrorCode; message: string; details?: unknown };
}
