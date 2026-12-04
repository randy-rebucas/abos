export * from './errors.js';
export * from './permissions.js';
export * from './common.js';
export * from './auth.js';
export * from './tenancy.js';

/** Header that selects the tenant for tenant-scoped routes. */
export const TENANT_HEADER = 'x-tenant-id';
/** Optional header that selects the working branch. */
export const BRANCH_HEADER = 'x-branch-id';
/** Header that makes a write safe to retry. */
export const IDEMPOTENCY_HEADER = 'idempotency-key';
