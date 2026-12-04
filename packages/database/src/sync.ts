import { PERMISSIONS, SYSTEM_ROLES } from '@abos/contracts';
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
  });
}
