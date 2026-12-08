// SPDX-License-Identifier: AGPL-3.0-only
//
// #2660: what a hosted project's API roles (`anon`, `authenticated`,
// `service_role`) hold in `public`, on a database shaped as a hosted project.
// A hosted project grants them all privileges on every new table and sequence
// in `public` and execute on every new function by default; here those
// defaults are in place before every migration runs, as there. Forced row
// security is then the only barrier on a table, and TRUNCATE ignores it. The
// contract: the API roles hold nothing on a `public` table or sequence, and no
// `public` function names them, except the two Realtime receive checks, which
// Realtime evaluates as `authenticated`. Objects made later start with nothing.
// #2678 and #2677: reach that names no API role (PUBLIC, an owner, a superuser,
// a predefined role, the migrating role's defaults to PUBLIC) fails the reach
// check, and plain Postgres, with no API role, passes it.
//
// The application reaches its tables through its own roles, never an API role;
// its writes are asked again here after the revoke.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../packages/core-records/src/tenancy/migrate.ts';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { insertBusiness } from '../identity/fixture.ts';
import { classify, describeOutcome } from './restricted-calls-cases.ts';

const SHIM = readFileSync(new URL('../support/realtime-shim.sql', import.meta.url), 'utf8');

const API_ROLES = ['anon', 'authenticated', 'service_role'] as const;

/** As a hosted project has them, made where absent like the shim's `authenticated`. */
const HOSTED_ROLES = `
do $$
declare
  api_role text;
begin
  foreach api_role in array array['anon', 'service_role'] loop
    begin
      if not exists (select 1 from pg_roles where rolname = api_role) then
        execute format('create role %I login', api_role);
      end if;
    exception
      when duplicate_object or unique_violation then null;
    end;
  end loop;
end;
$$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

/** The only API-role grants the contract names: the Realtime receive checks. */
const KEPT = ['ops_carry_may_join(text) authenticated', 'ops_live_may_receive(text) authenticated'];

/** Every grant in `public` naming an API role, as `<object> <role>`: columns as `<table>.<column>`, routines by signature. */
const API_ROLE_GRANTS = `
  select o.name || ' ' || pg_get_userbyid(a.grantee) as grant
    from (select c.oid::regclass::text as name, coalesce(c.relacl, acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char", c.relowner)) as acl
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
          union all
          select c.oid::regclass::text || '.' || quote_ident(t.attname), t.attacl
            from pg_attribute t join pg_class c on c.oid = t.attrelid join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and t.attnum > 0 and not t.attisdropped and t.attacl is not null
          union all
          select p.oid::regprocedure::text, coalesce(p.proacl, acldefault('f', p.proowner))
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public') o,
         aclexplode(o.acl) a
   where pg_get_userbyid(a.grantee) in ('anon', 'authenticated', 'service_role')
   group by 1 order by 1`;

/** The migration under test, run again by the case that plants what it must refuse. */
const REVOKE = new URL(
  '../../migrations/20261208130000_api_roles_public_revoke.sql',
  import.meta.url,
);

/** #2678's check, run again by the cases that plant reach that names no API role. */
const REACH = new URL('../../migrations/20261208150000_api_roles_reach_check.sql', import.meta.url);

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)("the API roles' grants in public, hosted-shaped", () => {
  let db: EmptyDatabase;
  let tables: readonly string[];

  beforeAll(async () => {
    db = await createEmptyDatabase({ part: 'hosted_api_grants' });
    await db.admin.transaction(async (execute) => {
      await execute(SHIM);
      await execute(HOSTED_ROLES);
      // The defaults are live before any migration: a table made now is the API roles'.
      await execute('create table public.hosted_default_probe (id int)');
      const [probe] = await execute<{ ok: boolean }>(
        `select bool_and(has_table_privilege(r, 'public.hosted_default_probe', 'truncate')) as ok
           from unnest(array['anon', 'authenticated', 'service_role']) as r`,
      );
      if (probe?.ok !== true) throw new Error('the hosted defaults are not in place');
      await execute('drop table public.hosted_default_probe');
    });
    await migrate(db.admin, 'migrations');
    tables = (
      await db.admin.execute<{ name: string }>(
        `select c.oid::regclass::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`,
      )
    ).map((row) => row.name);
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  it('finds the tables to ask', () => {
    expect(tables.length).toBeGreaterThan(100);
  });

  it('names no API role on a public table, sequence or function but the Realtime receive checks', async () => {
    const rows = await db.admin.execute<{ grant: string }>(API_ROLE_GRANTS);
    expect(rows.map((row) => row.grant)).toStrictEqual(KEPT);
  });

  it('refuses every API role a read and a truncate of every public table', async () => {
    const wrong: string[] = [];
    for (const table of tables) {
      for (const role of API_ROLES) {
        for (const text of [`select 1 from ${table} limit 1`, `truncate ${table}`]) {
          let outcome: string;
          try {
            // oxlint-disable-next-line no-await-in-loop -- one statement at a time, each rolled back
            await db.admin.transaction(async (execute) => {
              await execute(`set local role ${role}`);
              await execute(text);
              throw new Error('ran');
            });
            outcome = 'committed';
          } catch (error) {
            outcome = (error as Error).message === 'ran' ? 'ran' : describeOutcome(classify(error));
          }
          if (outcome !== 'denied')
            wrong.push(`${table}\t${role}\t${text.split(' ')[0]}\t${outcome}`);
        }
      }
    }
    expect(wrong).toStrictEqual([]);
  }, 120_000);

  it('gives the API roles nothing on a table, sequence or function made after the migrations', async () => {
    await db.admin
      .execute(`create table public.hosted_later_table (id int generated always as identity)
                            ; create function public.hosted_later_fn() returns int language sql as $$ select 1 $$`);
    try {
      const rows = await db.admin.execute<{ grant: string }>(API_ROLE_GRANTS);
      expect(rows.map((row) => row.grant)).toStrictEqual(KEPT);
    } finally {
      await db.admin.execute(
        'drop table public.hosted_later_table; drop function public.hosted_later_fn()',
      );
    }
  });

  // A grant the revokes by name do not reach still stops the migration: planted
  // on a role (R) an API role is a member of, then rolled back whatever the
  // migration does. A membership an API role may only SET counts as much as one
  // it inherits.
  it.each([
    [
      'inherits, granted a public table',
      'grant select, truncate on public.businesses to R; grant R to anon',
    ],
    [
      'may only set, granted a public table',
      'grant select, truncate on public.businesses to R; grant R to service_role with inherit false, set true',
    ],
    [
      'inherits, granted one column of a public table',
      'grant select (id) on public.businesses to R; grant R to anon',
    ],
    [
      'inherits, granted a public foreign table',
      `create foreign data wrapper R_fdw; create server R_srv foreign data wrapper R_fdw;
       create foreign table public.R_ft (id int) server R_srv;
       grant select on public.R_ft to R; grant R to anon`,
    ],
    [
      "is a member of a role the migrating role's defaults grant every new table",
      'alter default privileges grant select, truncate on tables to R; grant R to anon',
    ],
    [
      'is granted a table in another schema that a public table inherits',
      `create schema R_s; create table R_s.p (id int); create table public.R_c () inherits (R_s.p);
       grant select, truncate on R_s.p to anon`,
    ],
  ])('fails the revoke where an API role %s', async (_, plant) => {
    const role = `planted_api_reader_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
        await execute(readFileSync(REVOKE, 'utf8'));
        throw new Error('the migration ran');
      }),
    ).rejects.toThrow(/an API role may still reach a public table, sequence or function/u);
  });

  // Plain Postgres has no API role. The roles are the cluster's here, so the
  // migration's text names three that do not exist instead.
  it('does nothing where no API role exists, whatever PUBLIC holds', async () => {
    const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const text = readFileSync(REVOKE, 'utf8').replaceAll(
      /\b(anon|authenticated|service_role)\b/gu,
      `$1${absent}`,
    );
    await expect(
      db.admin.transaction(async (execute) => {
        await execute('grant select (id) on public.businesses to public');
        await execute('grant select on public.businesses to public');
        await execute(text);
        throw new Error('the migration ran');
      }),
    ).rejects.toThrow('the migration ran');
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
    // The race at 282800f (W1): a public table's partitions and inheritance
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
    const role = `planted_api_reach_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
        await execute(readFileSync(REACH, 'utf8'));
        throw new Error('the migration ran');
      }),
    ).rejects.toThrow(`an API role may reach public through ${route}`);
  });

  it('passes the reach check on the migrated database with nothing planted', async () => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(readFileSync(REACH, 'utf8'));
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
        await execute(readFileSync(REACH, 'utf8'));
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
    const text = readFileSync(REACH, 'utf8').replaceAll(
      /\b(anon|authenticated|service_role)\b/gu,
      `$1${absent}`,
    );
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

  it("withdraws the migrating role's defaults for every schema from the API roles", async () => {
    const table = `public.planted_api_later_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await expect(
      db.admin.transaction(async (execute) => {
        await execute('alter default privileges grant select, truncate on tables to anon');
        await execute(readFileSync(REVOKE, 'utf8'));
        await execute(`create table ${table} (id int)`);
        const [row] = await execute<{ held: boolean }>(
          `select has_table_privilege('anon', '${table}', 'truncate') as held`,
        );
        throw new Error(`the migration ran; anon holds it: ${String(row?.held)}`);
      }),
    ).rejects.toThrow('the migration ran; anon holds it: false');
  });

  it('revokes a public procedure from the API roles', async () => {
    const procedure = `public.planted_api_proc_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(`create procedure ${procedure}() language sql as $$ select 1 $$;
                       revoke execute on procedure ${procedure}() from public;
                       grant execute on procedure ${procedure}() to anon`);
        await execute(readFileSync(REVOKE, 'utf8'));
        const [row] = await execute<{ held: boolean }>(
          `select has_function_privilege('anon', '${procedure}()', 'execute') as held`,
        );
        throw new Error(`the migration ran; anon holds it: ${String(row?.held)}`);
      }),
    ).rejects.toThrow('the migration ran; anon holds it: false');
  });

  it('keeps both Realtime receive checks running for authenticated', async () => {
    const rows = await db.admin.transaction(async (execute) => {
      await execute('set local role authenticated');
      return await execute<{ carry: boolean; live: boolean }>(
        `select public.ops_carry_may_join('carry:x') as carry, public.ops_live_may_receive('live:x') as live`,
      );
    });
    expect(rows).toEqual([{ carry: false, live: false }]);
  });

  it("keeps the application's own writes and reads in its business", async () => {
    const business = await insertBusiness(db.app, `hosted-${randomUUID().slice(0, 8)}`);
    const rows = await db.app.withBusiness(
      business,
      async (tx) => await tx.query<{ id: string }>('select id from public.businesses'),
    );
    expect(rows).toEqual([{ id: business }]);
  });
});
