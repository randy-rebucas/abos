export * from './errors.js';
export * from './permissions.js';
export * from './common.js';
export * from './auth.js';
export * from './tenancy.js';
export * from './entitlements.js';
export * from './billing.js';
export * from './catalog.js';
export * from './platform.js';
export * from './inventory.js';
export * from './procurement.js';
export * from './imports.js';

/** Header that selects the tenant for tenant-scoped routes. */
export const TENANT_HEADER = 'x-tenant-id';
/** Optional header that selects the working branch. */
export const BRANCH_HEADER = 'x-branch-id';
/** Header that makes a write safe to retry. */
export const IDEMPOTENCY_HEADER = 'idempotency-key';
export * from './pos.js';
export * from './crm.js';
export * from './finance.js';
export * from './finance-reports.js';
export * from './knowledge.js';
export * from './livestock.js';
export * from './care.js';
export * from './breeding.js';
export * from './ai.js';
export * from './compatibility.js';
export * from './identification.js';
export * from './assistants.js';
export * from './consultant.js';
export * from './business-assistant.js';
export * from './assistant-threads.js';
export * from './customer-app.js';
export * from './customer-shop.js';
export * from './services.js';
export * from './commerce.js';
export * as pricing from './pos-pricing.js';
export * from './iot.js';
export * from './iot-control.js';
