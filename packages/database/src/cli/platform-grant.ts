import { PLATFORM_ROLE_KEYS } from '@abos/contracts';
import postgres from 'postgres';

/**
 * Grants or removes a platform staff role (ADR-006). The API has no route for this on purpose:
 * platform access is given by someone with database owner access, and every change is audited.
 *
 *   pnpm platform:grant <email> <platform_admin|support|billing|knowledge>
 *   pnpm platform:grant <email> revoke
 */
const [email, role] = process.argv.slice(2).filter((a) => a !== '--');
const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  console.error('DATABASE_OWNER_URL is not set (see .env.example).');
  process.exit(1);
}
if (!email || !role || (role !== 'revoke' && !(PLATFORM_ROLE_KEYS as string[]).includes(role))) {
  console.error(`Usage: pnpm platform:grant <email> <${PLATFORM_ROLE_KEYS.join('|')}|revoke>`);
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const users = await sql<{ id: string; mfa_enabled: boolean }[]>`
    select id, mfa_enabled from users where email = ${email.toLowerCase()}`;
  const user = users[0];
  if (!user) {
    console.error(`No account with the email ${email}. The person must sign up first.`);
    process.exitCode = 1;
  } else {
    await sql.begin(async (tx) => {
      if (role === 'revoke') {
        await tx`delete from platform_staff where user_id = ${user.id}`;
      } else {
        await tx`
          insert into platform_staff (user_id, role) values (${user.id}, ${role})
          on conflict (user_id) do update set role = excluded.role`;
      }
      await tx`
        insert into audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, metadata)
        values (null, null, ${role === 'revoke' ? 'platform.staff_revoked' : 'platform.staff_granted'},
          'user', ${user.id}, ${sql.json({ role, via: 'cli' })})`;
    });
    console.log(role === 'revoke' ? `Removed platform access from ${email}.` : `${email} is now ${role}.`);
    if (role !== 'revoke' && !user.mfa_enabled) {
      console.log('They must turn on two-step sign-in before the control plane will open for them.');
    }
  }
} finally {
  await sql.end({ timeout: 5 });
}
