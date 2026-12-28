// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: with a hosted project's default grants in place before the migrations, the reach check refuses each route into public that names no API role (a grant to PUBLIC, membership in an owner, a superuser, a predefined role, the migrating role's defaults to PUBLIC) over public's relations, their partitions and children and every parent of those, cannot be blinded by an earlier migration's shadowed catalogue or set role, passes on the migrated database leaving search_path as found, and passes where no API role exists
//
// #2678 and #2677: reach into `public` that names no API role (`anon`,
// `authenticated`, `service_role`), on a database shaped as a hosted project
// (`hosted-shaped-database.ts`). `20261208130000_api_roles_public_revoke.sql`
// refuses a grant naming one (`hosted-api-role-grants.test.ts`);
// `20261208150000_api_roles_reach_check.sql` refuses the rest: a grant to
// PUBLIC, membership in an owner, a superuser, a predefined role that reaches
// data around the grants, and the migrating role's defaults to PUBLIC, over
// public's relations, their partitions and children in any schema and every
// parent of those, read with the catalogue an earlier migration cannot
// shadow. Plain Postgres, with no API role, passes it.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { INDIRECT_REACH_CHECK as INDIRECT } from '../support/storage-routines-check.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

/**
 * #2678's check, run again by the cases that plant reach that names no API role. INDIRECT, #2682's,
 * refuses every one of those routes again (`hosted-api-role-indirect-reach.test.ts`).
 */
const REACH = readFileSync(
  new URL('../../migrations/20261208150000_api_roles_reach_check.sql', import.meta.url),
  'utf8',
);

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role reach into public, hosted-shaped', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_reach');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Reach that names no API role still stops #2678's check, each route with its
  // own message: planted, then rolled back whatever the migration does. R is a
  // role made for the case.
  it.each([
    [
      'a grant to PUBLIC',
      'on a public table',
      'grant select, truncate on public.businesses to public',
    ],
    [
      'a grant to PUBLIC',
      'on one column of a public table',
      'grant select (id) on public.businesses to public',
    ],
    [
      'a grant to PUBLIC',
      'on a table in another schema that a public table inherits',
      `create schema R_s; create table R_s.p (id int); create table public.R_c () inherits (R_s.p);
       grant select, truncate on R_s.p to public`,
    ],
    [
      'membership in an owner',
      'of a public table that revoked its own privileges',
      `create table public.R_t (id int); alter table public.R_t owner to R;
       revoke all on public.R_t from R; grant R to anon`,
    ],
    [
      'membership in an owner',
      'of a table in another schema that a public table inherits',
      `create schema R_s; create table R_s.p (id int); alter table R_s.p owner to R;
       revoke all on R_s.p from R; create table public.R_c () inherits (R_s.p); grant R to anon`,
    ],
    [
      'membership in an owner',
      'of a public function',
      `create function public.R_f() returns int language sql as 'select 1';
       alter function public.R_f() owner to R; revoke all on function public.R_f() from R, public;
       grant R to service_role with inherit false, set true`,
    ],
    ['a superuser', 'by membership', 'alter role R superuser; grant R to authenticated'],
    ['a superuser', 'itself', 'alter role anon superuser'],
    ['a predefined role', 'that reads every table', 'grant pg_read_all_data to anon'],
    ['a predefined role', 'that writes every table', 'grant pg_write_all_data to authenticated'],
    ['a predefined role', 'that maintains every table', 'grant pg_maintain to service_role'],
    ['a predefined role', 'that runs server programs', 'grant pg_execute_server_program to anon'],
    ['a predefined role', 'that reads server files', 'grant pg_read_server_files to anon'],
    ['a predefined role', 'that writes server files', 'grant pg_write_server_files to anon'],
    [
      "the migrating role's defaults to PUBLIC",
      'for every new table',
      'alter default privileges grant select, truncate on tables to public',
    ],
    [
      "the migrating role's defaults to PUBLIC",
      'for every new sequence in public',
      'alter default privileges in schema public grant usage, select on sequences to public',
    ],
    // The race at fe3bc9c (W1): a public table's partitions and inheritance
    // children in another schema hold rows the public table shows.
    [
      'a grant to PUBLIC',
      'on a partition in another schema of a public table',
      `create table public.R_pt (id int) partition by list (id); create schema R_s;
       create table R_s.p1 partition of public.R_pt for values in (1);
       grant select, truncate on R_s.p1 to public`,
    ],
    [
      'a grant to PUBLIC',
      "on another parent of a public table's inheritance child",
      `create table public.R_t (id int); create schema R_s; create table R_s.o (id int);
       create table R_s.d () inherits (public.R_t, R_s.o); grant select, truncate on R_s.o to public`,
    ],
    [
      'membership in an owner',
      'of an inheritance child in another schema of a public table',
      `create table public.R_t (id int); create schema R_s; create table R_s.c () inherits (public.R_t);
       alter table R_s.c owner to R; revoke all on R_s.c from R; grant R to anon`,
    ],
    [
      'a privilege naming it',
      'on a partition in another schema of a public table',
      `create table public.R_pt (id int) partition by list (id); create schema R_s;
       create table R_s.p1 partition of public.R_pt for values in (1);
       grant select, truncate on R_s.p1 to anon`,
    ],
    // W3: an earlier migration in the same transaction shadows the catalogue.
    [
      'a predefined role',
      'with pg_has_role shadowed on the search path',
      `create function public.pg_has_role(oid, oid, text) returns boolean language sql as 'select false';
       set local search_path = public, pg_catalog; grant pg_read_all_data to anon`,
    ],
    [
      'a grant to PUBLIC',
      'with pg_roles shadowed by a temporary view',
      `create temporary view pg_roles as select * from pg_catalog.pg_roles where false;
       grant select, truncate on public.businesses to public`,
    ],
    [
      'a privilege naming it',
      'on a public table with aclexplode shadowed on the search path',
      `create function public.aclexplode(aclitem[])
         returns table (grantor oid, grantee oid, privilege_type text, is_grantable boolean)
         language sql as 'select null::oid, null::oid, null::text, null::boolean where false';
       set local search_path = public, pg_catalog;
       grant select, truncate on public.businesses to R; grant R to anon`,
    ],
    // W5: the owner of schema public, or of the database, may drop and swap its tables.
    [
      'membership in an owner',
      'of the schema public',
      'alter schema public owner to R; grant R to anon',
    ],
    [
      'membership in an owner',
      'of the database',
      // Schema public is pg_database_owner's, so it gets an owner of its own
      // here: the case then fails only through the database's owner (S2686-1).
      `alter schema public owner to current_user;
       do $d$ begin execute format('alter database %I owner to R', current_database()); end $d$;
       grant R to anon`,
    ],
    // W6: a role set before the check does not hide the migrating role's defaults.
    [
      "the migrating role's defaults to PUBLIC",
      'behind a set role',
      'alter default privileges grant select, truncate on tables to public; set local role R',
    ],
    [
      'a privilege naming it',
      "in the migrating role's defaults behind a set role",
      'alter default privileges grant select, truncate on tables to anon; set local role R',
    ],
    [
      'membership in an owner',
      'held with admin only',
      `create table public.R_t (id int); alter table public.R_t owner to R;
       revoke all on public.R_t from R; grant R to anon with admin true, inherit false, set false`,
    ],
  ])('fails the reach check through %s, %s', async (route, _, plant) => {
    for (const check of [REACH, INDIRECT]) {
      const role = `planted_api_reach_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
      // eslint-disable-next-line no-await-in-loop -- one at a time: plants change shared objects
      await expect(
        db.admin.transaction(async (execute) => {
          await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
          await execute(check);
          throw new Error('the migration ran');
        }),
        check === REACH ? 'the reach check' : 'the indirect reach check',
      ).rejects.toThrow(`an API role may reach public through ${route}`);
    }
  });

  it('passes the reach check on the migrated database with nothing planted', async () => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(REACH);
        const [row] = await execute<{ path: string }>(
          `select current_setting('search_path') as path`,
        );
        throw new Error(`the migration ran; search_path ${String(row?.path)}`);
      }),
    ).rejects.toThrow('the migration ran; search_path "$user", public');
  });

  it('puts back the search_path a migration before it set', async () => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute('set local search_path = public, pg_catalog');
        await execute(REACH);
        const [row] = await execute<{ path: string }>(
          `select current_setting('search_path') as path`,
        );
        throw new Error(`the migration ran; search_path ${String(row?.path)}`);
      }),
    ).rejects.toThrow('the migration ran; search_path public, pg_catalog');
  });

  // S2670-1: PUBLIC counts only where an API role exists.
  it('passes the reach check where no API role exists, whatever PUBLIC holds', async () => {
    const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const text = REACH.replaceAll(/\b(anon|authenticated|service_role)\b/gu, `$1${absent}`);
    await expect(
      db.admin.transaction(async (execute) => {
        await execute('grant select (id) on public.businesses to public');
        await execute('grant select, truncate on public.businesses to public');
        await execute('alter default privileges grant select, truncate on tables to public');
        await execute(text);
        throw new Error('the migration ran');
      }),
    ).rejects.toThrow('the migration ran');
  });
});
