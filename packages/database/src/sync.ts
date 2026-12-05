import {
  DEFAULT_PLANS,
  DEFAULT_TRIAL_DAYS,
  FEATURES,
  LIMITS,
  PERMISSIONS,
  PLATFORM_ROLES,
  SYSTEM_ROLES,
} from '@abos/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from './client.js';

/**
 * Makes the database's permission catalog and system roles match `@abos/contracts`.
 * Runs as the owner role after migrations. Idempotent.
 *
 * - Adds and updates permissions; removes ones no longer in code (their grants go with them).
 * - Rewrites the system role templates.
 * - Brings every tenant's system roles in line with the templates, adding any new system role.
 *   Custom roles are never touched.
 * - Syncs entitlement keys and platform role permissions.
 * - Creates any default plan that does not exist, and gives existing default plans entitlement keys
 *   they have never had. Plans edited in the control plane keep their edits.
 * - Starts a trial for any tenant without a subscription (tenants created before Milestone 2).
 */
export async function syncAccessCatalog(db: Database): Promise<void> {
  const perms = Object.entries(PERMISSIONS).map(([key, p]) => ({
    key,
    module: p.module,
    description: p.description,
  }));
  const roles = Object.entries(SYSTEM_ROLES).map(([key, r]) => ({
    key,
    name: r.name,
    description: r.description,
  }));
  const grants = Object.entries(SYSTEM_ROLES).flatMap(([roleKey, r]) =>
    r.permissions.map((permissionKey) => ({ roleKey, permissionKey })),
  );

  await db.transaction(async (tx) => {
    await tx.execute(sql`
      insert into permissions (key, module, description)
      select x.key, x.module, x.description
      from jsonb_to_recordset(${JSON.stringify(perms)}::jsonb) as x(key text, module text, description text)
      on conflict (key) do update set module = excluded.module, description = excluded.description`);
    await tx.execute(sql`
      delete from permissions where key not in
        (select x.key from jsonb_to_recordset(${JSON.stringify(perms)}::jsonb) as x(key text))`);

    await tx.execute(sql`
      insert into system_roles (key, name, description)
      select x.key, x.name, x.description
      from jsonb_to_recordset(${JSON.stringify(roles)}::jsonb) as x(key text, name text, description text)
      on conflict (key) do update set name = excluded.name, description = excluded.description`);
    await tx.execute(sql`
      delete from system_roles where key not in
        (select x.key from jsonb_to_recordset(${JSON.stringify(roles)}::jsonb) as x(key text))`);
    await tx.execute(sql`delete from system_role_permissions`);
    if (grants.length > 0) {
      await tx.execute(sql`
        insert into system_role_permissions (role_key, permission_key)
        select x.role_key, x.permission_key
        from jsonb_to_recordset(${JSON.stringify(grants.map((g) => ({ role_key: g.roleKey, permission_key: g.permissionKey })))}::jsonb)
          as x(role_key text, permission_key text)`);
    }

    // Existing tenants: add missing system roles, then align their permissions with the templates.
    await tx.execute(sql`
      insert into roles (tenant_id, key, name, description, is_system)
      select t.id, sr.key, sr.name, sr.description, true
      from tenants t cross join system_roles sr
      on conflict (tenant_id, key) do update set name = excluded.name, description = excluded.description`);
    await tx.execute(sql`
      delete from role_permissions rp using roles r
      where rp.role_id = r.id and r.is_system
        and not exists (select 1 from system_role_permissions s where s.role_key = r.key and s.permission_key = rp.permission_key)`);
    await tx.execute(sql`
      insert into role_permissions (tenant_id, role_id, permission_key)
      select r.tenant_id, r.id, s.permission_key
      from roles r join system_role_permissions s on s.role_key = r.key
      where r.is_system
      on conflict do nothing`);

    // Entitlement keys and platform roles.
    const keys = [
      ...Object.entries(FEATURES).map(([key, f]) => ({ key, kind: 'feature', ...f })),
      ...Object.entries(LIMITS).map(([key, l]) => ({ key, kind: 'limit', ...l })),
    ];
    await tx.execute(sql`
      insert into entitlement_keys (key, kind, name, description)
      select x.key, x.kind, x.name, x.description
      from jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) as x(key text, kind text, name text, description text)
      on conflict (key) do update set kind = excluded.kind, name = excluded.name, description = excluded.description`);
    await tx.execute(sql`
      delete from entitlement_keys where key not in
        (select x.key from jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) as x(key text))`);
    const platformGrants = Object.entries(PLATFORM_ROLES).flatMap(([role_key, r]) =>
      r.permissions.map((permission_key) => ({ role_key, permission_key })),
    );
    await tx.execute(sql`delete from platform_role_permissions`);
    await tx.execute(sql`
      insert into platform_role_permissions (role_key, permission_key)
      select x.role_key, x.permission_key
      from jsonb_to_recordset(${JSON.stringify(platformGrants)}::jsonb) as x(role_key text, permission_key text)`);

    // Default plans: create if missing; add never-seen keys; never overwrite edits.
    for (const [code, p] of Object.entries(DEFAULT_PLANS)) {
      await tx.execute(sql`
        insert into subscription_plans (code, name, description, sort_order, trial_days, trial_default)
        values (${code}, ${p.name}, ${p.description}, ${p.sortOrder}, ${DEFAULT_TRIAL_DAYS},
          ${'trialDefault' in p && p.trialDefault === true}
            and not exists (select 1 from subscription_plans where trial_default))
        on conflict (code) do nothing`);
      const ents = [
        ...Object.keys(FEATURES).map((key) => ({
          key,
          enabled: (p.features as readonly string[]).includes(key),
          limit_value: null,
        })),
        ...Object.entries(p.limits).map(([key, v]) => ({ key, enabled: true, limit_value: v })),
      ];
      await tx.execute(sql`
        insert into plan_entitlements (plan_id, key, enabled, limit_value)
        select sp.id, x.key, x.enabled, x.limit_value
        from subscription_plans sp,
             jsonb_to_recordset(${JSON.stringify(ents)}::jsonb) as x(key text, enabled boolean, limit_value bigint)
        where sp.code = ${code}
        on conflict (plan_id, key) do nothing`);
    }

    // A limit added in a later release reaches plans made in the control plane as unlimited, so
    // nobody loses something they had. Default plans got their own values above. AI credits are
    // the exception: they cost money per use, so such plans start with none until staff set them.
    await tx.execute(sql`
      insert into plan_entitlements (plan_id, key, enabled, limit_value)
      select sp.id, k.key, true, case when k.key = 'ai_credits' then 0 end
      from subscription_plans sp cross join entitlement_keys k
      where k.kind = 'limit'
      on conflict (plan_id, key) do nothing`);

    await tx.execute(sql`
      insert into tenant_subscriptions (tenant_id, plan_id, status, trial_ends_at)
      select t.id, p.id, 'trialing', now() + make_interval(days => p.trial_days)
      from tenants t cross join subscription_plans p
      where p.trial_default and not exists (select 1 from tenant_subscriptions s where s.tenant_id = t.id)`);
  });
}
