// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';
import { scramVerifier, EXISTING_LOGINS, type ExistingLogin } from './staging-logins.ts';

/** One scoped login. An existing login is never silently reconfigured or rotated. */
async function mailLogin(query: AdminConnection['execute'], password: string): Promise<void> {
  if (!/^[A-Za-z0-9_-]{32,128}$/u.test(password)) throw new Error('Invalid mail login password.');
  const [role] = await query<ExistingLogin>(EXISTING_LOGINS, [['ops_astro_mail_login']]);
  if (role !== undefined) {
    const [flags] = await query<{ safe: boolean }>(
      "select rolcanlogin and rolinherit as safe from pg_roles where rolname = 'ops_astro_mail_login'",
    );
    // PostgreSQL gives a non-superuser creator administrative membership without runtime access.
    const members = await query(`select 1 from pg_auth_members m
      join pg_roles r on r.oid = m.roleid join pg_roles member on member.oid = m.member
      where r.rolname = 'ops_astro_mail_login' and not
        (member.rolname = current_user and m.admin_option and not m.inherit_option and not m.set_option)`);
    if (
      flags?.safe !== true ||
      role.powers ||
      role.admin ||
      role.direct ||
      members.length > 0 ||
      role.groups.length !== 1 ||
      role.groups[0] !== 'ops_astro_mail'
    )
      throw new Error('Existing mail login has unexpected authority.');
    return;
  }
  // The existing SCRAM helper emits only the verifier alphabet, never a quoted plaintext password.
  const verifier = scramVerifier(password);
  await query(`create role ops_astro_mail_login login inherit nosuperuser nocreatedb nocreaterole
    noreplication nobypassrls password '${verifier}'`);
  await query('grant ops_astro_mail to ops_astro_mail_login');
  await query("alter role ops_astro_mail_login set idle_in_transaction_session_timeout = '60s'");
}

/** Provisioning leaves the release gate off. No invitation or provider call is made. */
export async function provisionCloudMail(
  admin: AdminConnection,
  business: string,
  password: string,
): Promise<void> {
  await admin.transaction(
    async (query) => {
      const [control] = await query<{ mode: string }>(
        'select mode from ops.mail_control where singleton for update',
      );
      if (control?.mode !== 'off') throw new Error('Pause mail before provisioning.');
      await mailLogin(query, password);
      await query("select set_config('app.business_id', $1, true)", [business]);
      const workers = await query(
        "select id from public.actors where business_id = $1 and kind = 'worker' and active limit 1",
        [business],
      );
      if (workers.length === 0)
        await query(
          "insert into public.actors (business_id, id, kind, active) values ($1, $2, 'worker', true)",
          [business, randomUUID()],
        );
    },
    { deadline: Date.now() + 10000 },
  );
}

/** Supabase's bundled extensions; never changes a plan, installs a cron job or enables sends. */
export async function enableMailScheduling(admin: AdminConnection): Promise<void> {
  await admin.transaction(
    async (query) => {
      const [control] = await query<{ mode: string }>(
        'select mode from ops.mail_control where singleton for update',
      );
      if (control?.mode !== 'off') throw new Error('Pause mail before installing scheduling.');
      const installed = await query<{ extname: string }>(
        "select extname from pg_extension where extname in ('pg_cron', 'pg_net')",
      );
      // Supabase's extension hooks also fire for IF NOT EXISTS; do not rerun their grants.
      if (!installed.some((extension) => extension.extname === 'pg_cron')) {
        await query('create extension pg_cron with schema pg_catalog');
        await query('grant usage on schema cron to postgres');
        await query('grant all privileges on all tables in schema cron to postgres');
      }
      if (!installed.some((extension) => extension.extname === 'pg_net'))
        await query('create extension pg_net with schema extensions');
    },
    { deadline: Date.now() + 15000 },
  );
}
