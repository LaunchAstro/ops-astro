// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the sign-in definers migrated by a login shaped like the hosted admin (no superuser): each grant and revoke lands before the owner takes them, so neither keeps PUBLIC or an API role's execute
//
// #2717, the security review's finding: on the hosted project the migrating
// login is no superuser (20261005063514), so a grant or revoke on a function
// it no longer owns only warns and changes nothing. 20261208230000 hands both
// sign-in definers to `ops_astro_sign_in_owner`; each grant and revoke must
// land while the migrator still can make it, or the hosted catalogue keeps
// PUBLIC's execute, and the API roles' from the hosted default, on both.
//
// Asked here of a login shaped like hosted's admin: no superuser, CREATEROLE
// and BYPASSRLS, ADMIN on the two roles as their maker holds it, owner of
// what the migration grants on, with hosted's default execute for the API
// roles. Earlier migrations run as the owner, this one as that login.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  readMigrations,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';

const serverUrl = databaseUrlFromEnvironment();
const VERSION = '20261208230000_sign_in_lookup';
const SHIM = readFileSync(new URL('../support/realtime-shim.sql', import.meta.url), 'utf8');
const API_ROLES = ['anon', 'authenticated', 'service_role'] as const;

let db: EmptyDatabase;
let login = '';
let sql: postgres.Sql | undefined;

/** Each definer's grants, as `grantee:privilege/grantor`, sorted. */
async function grantsOn(signature: string): Promise<readonly string[]> {
  const rows = await db.admin.execute<{ readonly line: string }>(
    `select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
            || ':' || a.privilege_type || '/' || pg_get_userbyid(a.grantor) as line
       from pg_proc p cross join lateral aclexplode(p.proacl) a
      where p.oid = $1::regprocedure
      order by 1`,
    [signature],
  );
  return rows.map((row) => row.line);
}

/**
 * A database migrated up to this migration as the owner, then this one as a
 * login shaped like hosted's admin.
 */
async function migrateAsAHostedLogin(): Promise<void> {
  const all = readMigrations('migrations');
  const at = all.findIndex((one) => one.version === VERSION);
  const migration = all[at];
  if (migration === undefined) throw new Error(`no migration ${VERSION}`);
  db = await createEmptyDatabase({ part: 'signin_hosted' });
  await db.admin.transaction(async (execute) => {
    await execute(SHIM);
    // The cluster's API roles, made as hosted-definer-grants makes them (the shim makes
    // `authenticated`): logins, so the role census sorts them as outsiders.
    for (const role of ['anon', 'service_role']) {
      // oxlint-disable-next-line no-await-in-loop -- one role after another
      await execute(
        `do $$ begin create role ${role} login;
       exception when duplicate_object or unique_violation then null; end $$`,
      );
    }
  });
  await applyMigrations(db.admin, all.slice(0, at));

  const password = await makeTheHostedLogin();
  const url = new URL(serverUrl ?? '');
  url.pathname = `/${db.name}`;
  url.username = login;
  url.password = password;
  sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await sql.begin(async (tx) => {
    for (const statement of migration.statements) {
      // oxlint-disable-next-line no-await-in-loop -- in the file's order
      await tx.unsafe(statement);
    }
  });
}

/**
 * The login shaped like hosted's admin: no superuser, CREATEROLE and
 * BYPASSRLS, ADMIN on the two roles as their maker holds it, owner of what the
 * migration grants on, with hosted's default execute for the API roles. Its
 * password, for the one connection that migrates.
 */
async function makeTheHostedLogin(): Promise<string> {
  login = `${db.name}_migrator`;
  const password = randomBytes(18).toString('base64url');
  await db.admin.execute(
    `create role "${login}" login nosuperuser createrole bypassrls inherit password '${password}'`,
  );
  for (const role of ['ops_astro_sign_in_owner', 'ops_astro_sign_in']) {
    // oxlint-disable-next-line no-await-in-loop -- one role after another
    await db.admin.execute(
      `do $$ begin
       if exists (select 1 from pg_roles where rolname = '${role}') then
         grant ${role} to "${login}" with admin true, inherit false, set false;
       end if;
     end $$`,
    );
  }
  // As on the project: the migrator owns what it grants on and the schemas it makes in.
  for (const statement of [
    `alter database "${db.name}" owner to "${login}"`,
    `alter schema public owner to "${login}"`,
    `alter schema ops owner to "${login}"`,
    `do $$ declare one record; begin
     for one in select c.oid::regclass::text as name from pg_class c
                  join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname in ('public', 'ops') and c.relkind in ('r', 'p', 'v')
     loop execute format('alter table %s owner to %I', one.name, '${login}'); end loop;
     for one in select p.oid::regprocedure::text as name from pg_proc p
                  join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname in ('public', 'ops') and p.prokind = 'f'
     loop execute format('alter function %s owner to %I', one.name, '${login}'); end loop;
   end $$`,
    `grant ops_astro_app to "${login}" with admin true, inherit false, set false`,
    `alter default privileges for role "${login}" in schema public
     grant execute on functions to ${API_ROLES.join(', ')}`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    await db.admin.execute(statement);
  }
  return password;
}

/** The database, and the hosted-shaped login with every membership it gave or holds. */
async function dropTheHostedLogin(): Promise<void> {
  await sql?.end();
  await db?.drop();
  if (login === '') return;
  const cleanup = postgres(serverUrl ?? '', { max: 1, onnotice: () => {} });
  try {
    await cleanup.unsafe(
      `do $$ declare held record; begin
       for held in select roleid::regrole::text as role, member::regrole::text as member,
                          grantor::regrole::text as grantor
                     from pg_auth_members
                    where grantor = (select oid from pg_roles where rolname = '${login}')
                       or member = (select oid from pg_roles where rolname = '${login}')
       loop execute format('revoke %s from %s granted by %s cascade', held.role, held.member,
                           held.grantor);
       end loop; end $$`,
    );
    await cleanup.unsafe(`drop role if exists "${login}"`);
  } finally {
    await cleanup.end();
  }
}

describe.skipIf(serverUrl === undefined)('the sign-in definers on a hosted-shaped migrator', () => {
  beforeAll(async () => {
    await migrateAsAHostedLogin();
  }, 240_000);

  afterAll(async () => {
    await dropTheHostedLogin();
  });

  it('the sign-in function runs for its owner and the sign-in role alone', async () => {
    expect(await grantsOn('ops.sign_in_businesses(text,text)')).toStrictEqual([
      'ops_astro_sign_in:EXECUTE/ops_astro_sign_in_owner',
      'ops_astro_sign_in_owner:EXECUTE/ops_astro_sign_in_owner',
    ]);
  });

  it('the address check runs for its owner and the application alone, never an API role', async () => {
    expect(await grantsOn('public.login_address_held_elsewhere(text)')).toStrictEqual([
      'ops_astro_app:EXECUTE/ops_astro_sign_in_owner',
      'ops_astro_sign_in_owner:EXECUTE/ops_astro_sign_in_owner',
    ]);
  });

  it('both belong to the owner, and the migrator keeps no hold on it', async () => {
    const [row] = await db.admin.execute<{ readonly owners: string; readonly held: boolean }>(
      `select string_agg(distinct pg_get_userbyid(p.proowner), ',') as owners,
              exists (select 1 from pg_auth_members m
                       where m.roleid = 'ops_astro_sign_in_owner'::regrole
                         and m.member = (select oid from pg_roles where rolname = $1)
                         and (m.set_option or m.inherit_option)) as held
         from pg_proc p
        where p.oid in ('ops.sign_in_businesses(text,text)'::regprocedure,
                        'public.login_address_held_elsewhere(text)'::regprocedure)`,
      [login],
    );
    expect(row).toEqual({ owners: 'ops_astro_sign_in_owner', held: false });
  });
});
