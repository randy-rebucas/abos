import { describe, expect, it } from 'vitest';
import {
  createTenantRequest,
  ERROR_CODES,
  isPermission,
  PERMISSION_KEYS,
  registerRequest,
  slug,
  SYSTEM_ROLES,
} from '../src/index.js';

describe('permission registry', () => {
  it('has system roles that only use known permissions', () => {
    for (const [key, role] of Object.entries(SYSTEM_ROLES)) {
      for (const p of role.permissions) expect(isPermission(p), `${key}: ${p}`).toBe(true);
    }
  });

  it('uses dotted lowercase keys', () => {
    for (const k of PERMISSION_KEYS) expect(k).toMatch(/^[a-z][a-z_]*(\.[a-z_]+)+$/);
  });

  it('has unique error codes', () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });
});

describe('schemas', () => {
  it('normalizes emails and refuses short passwords', () => {
    expect(
      registerRequest.parse({ email: ' Ana@Example.COM ', password: 'x'.repeat(12), name: 'Ana' }).email,
    ).toBe('ana@example.com');
    expect(registerRequest.safeParse({ email: 'a@b.co', password: 'short', name: 'A' }).success).toBe(false);
  });

  it('accepts only clean slugs', () => {
    expect(slug.safeParse('reef-corner').success).toBe(true);
    for (const bad of ['ab', '-reef', 'reef-', 'reef--corner', 'Reef Corner', 'x'.repeat(49)]) {
      expect(slug.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('fills Philippine defaults for a new tenant and rejects unknown time zones', () => {
    const t = createTenantRequest.parse({ name: 'Shop', slug: 'shop-1' });
    expect(t).toMatchObject({
      country: 'PH',
      baseCurrency: 'PHP',
      timezone: 'Asia/Manila',
      branch: { code: 'MAIN' },
    });
    expect(
      createTenantRequest.safeParse({ name: 'Shop', slug: 'shop-1', timezone: 'Mars/Olympus' }).success,
    ).toBe(false);
  });
});

describe('partial update schemas', () => {
  it('never fill in defaults for fields a PATCH leaves out', async () => {
    const c = await import('../src/index.js');
    const cases: [string, import('zod').ZodType, Record<string, unknown>][] = [
      ['plan', c.updatePlanRequest, { name: 'X' }],
      ['product', c.updateProductRequest, { name: 'X' }],
      ['variant', c.updateVariantRequest, { price: 1 }],
      ['category', c.updateCategoryRequest, { name: 'X' }],
      ['branch', c.updateBranchRequest, { name: 'X' }],
      ['warehouse', c.updateWarehouseRequest, { name: 'X' }],
      ['role', c.updateRoleRequest, { name: 'X' }],
      ['member', c.updateMemberRequest, { status: 'active' }],
      ['subscription', c.updateSubscriptionRequest, { note: 'abc', status: 'active' }],
      ['tenant', c.updateTenantSettingsRequest, { name: 'X' }],
    ];
    for (const [name, schema, input] of cases) {
      expect(schema.parse(input), name).toEqual(input);
    }
  });
});
