// SPDX-License-Identifier: AGPL-3.0-only
//
// Privileges for API roles on relations outside `public`, on a hosted-shaped
// database (`hosted-shaped-database.ts`), that
// `20261209171353_api_roles_outside_public_check.sql` refuses. A routine in
// `public` may copy `public`'s rows into a table elsewhere, which no catalogue
// records, so an API role reads no relation outside `public` (`pg_catalog` and
// `information_schema` aside) unless the hosted platform owns it: a superuser
// other than the migrating role, or a role the migrating role is no member
// of. Two named exceptions: Realtime's messages, which `authenticated` reads
// and writes, and what the `pg_stat_statements` extension grants as it
// installs (`pg_init_privs`). Plain Postgres, with no API role, passes it.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261209171353_api_roles_outside_public_check.sql',
  import.meta.url,
);

const ROUTE = 'an API role may reach public through a privilege outside public';

const serverUrl = databaseUrlFromEnvironment();

/** Plants `plant` (R and Q being roles made for the case), runs the check, and rolls both back. */
async function runCheck(db: EmptyDatabase, plant: string, check = readFileSync(CHECK, 'utf8')) {
  const role = `planted_api_outside_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(
      `create role ${role} nologin; create role ${role}_q nologin;
       ${plant.replaceAll('Q', `${role}_q`).replaceAll('R', role)}`,
    );
    await execute(check);
    throw new Error('the migration ran');
  });
}

/** A schema and a table in it, of the case's own, that the API roles may use. */
const TABLE = `create schema R_s; grant usage on schema R_s to anon, authenticated;
  create table R_s.t (id int, note text)`;

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role privileges outside public', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_outside');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Plants are lower case: every capital R or Q is one of the case's roles.
  it.each([
    [
      'a table the migrating role owns, that an API role may read',
      `${TABLE}; grant select on R_s.t to anon`,
      'anon SELECT on R_s.t, owned by',
    ],
    [
      'a view, that PUBLIC may write',
      `${TABLE}; create view R_s.v as select id from R_s.t; grant update on R_s.v to public`,
      'PUBLIC UPDATE on R_s.v, owned by',
    ],
    [
      'a column, for a role an API role is a member of',
      `${TABLE}; grant select (note) on R_s.t to R; grant R to authenticated`,
      'R SELECT (note) on R_s.t, owned by',
    ],
    [
      'a sequence an API role may use',
      `${TABLE}; create sequence R_s.n; grant usage on sequence R_s.n to service_role`,
      'service_role USAGE on R_s.n, owned by',
    ],
    [
      'a materialized view an API role may read',
      `${TABLE}; create materialized view R_s.m as select id from R_s.t with no data;
       grant select on R_s.m to authenticated`,
      'authenticated SELECT on R_s.m, owned by',
    ],
    [
      'a table a role an API role is a member of owns, with no grant',
      `${TABLE}; alter table R_s.t owner to R; grant R to anon`,
      'R DELETE on R_s.t, owned by R',
    ],
    [
      'a table a role an API role is a member of owns, with its own privileges revoked',
      `${TABLE}; alter table R_s.t owner to R; grant R to anon; revoke all on R_s.t from R`,
      'R owns R_s.t',
    ],
    [
      'a large object a role an API role is a member of owns, with its own privileges revoked',
      `grant R to anon;
       do $$ declare o oid := lo_from_bytea(0, 'x'); begin
         execute format('alter large object %s owner to R', o);
         execute format('revoke all on large object %s from R', o);
       end $$`,
      'owned by R, which may restore what it revoked',
    ],
    [
      'Realtime messages, for a privilege the exception leaves out',
      'grant update on realtime.messages to authenticated',
      'authenticated UPDATE on realtime.messages, owned by',
    ],
    [
      'Realtime messages, for an API role the exception leaves out',
      'grant select on realtime.messages to anon',
      'anon SELECT on realtime.messages, owned by',
    ],
    [
      'a table owned by a role the migrating role, not a superuser, is a member of',
      `${TABLE}; alter table R_s.t owner to Q; grant select on R_s.t to anon;
       grant Q to R; grant usage on schema R_s to R; set local session authorization R`,
      'anon SELECT on R_s.t, owned by Q',
    ],
    [
      'pg_stat_statements, with a grant beyond what the extension installs',
      `create schema R_s; create extension pg_stat_statements schema R_s;
       grant select on R_s.pg_stat_statements to anon`,
      'anon SELECT on R_s.pg_stat_statements, owned by',
    ],
    [
      'another extension, for a grant its install records',
      `create schema R_s; create extension hstore schema R_s;
       create table R_s.t (id int); grant select on R_s.t to public;
       alter extension hstore add table R_s.t`,
      'PUBLIC SELECT on R_s.t, owned by',
    ],
    [
      'a table added to pg_stat_statements with a grant, which its install did not make',
      `create schema R_s; create extension pg_stat_statements schema R_s;
       create table R_s.t (id int); grant select on R_s.t to anon;
       alter extension pg_stat_statements add table R_s.t`,
      'anon SELECT on R_s.t, owned by',
    ],
    [
      'default privileges for tables made later in a schema outside public',
      `create schema R_s; alter default privileges in schema R_s grant select on tables to anon`,
      'anon SELECT on new tables in R_s, by default for',
    ],
    [
      'default privileges for sequences made later in a schema outside public, for PUBLIC',
      `create schema R_s; alter default privileges in schema R_s grant usage on sequences to public`,
      'PUBLIC USAGE on new sequences in R_s, by default for',
    ],
    [
      'a large object an API role may read',
      `do $$ begin
         execute format('grant select on large object %s to anon', lo_from_bytea(0, 'x'));
       end $$`,
      'anon SELECT on large object',
    ],
    [
      'a large object PUBLIC may write',
      `do $$ begin
         execute format('grant update on large object %s to public', lo_from_bytea(0, 'x'));
       end $$`,
      'PUBLIC UPDATE on large object',
    ],
    [
      'a toast table an API role may read, as a superuser may grant',
      `create schema R_s; create table R_s.t (note text);
       do $$ begin
         execute format('grant select on %s to anon',
                        (select reltoastrelid::regclass from pg_class where oid = 'R_s.t'::regclass));
       end $$`,
      'anon SELECT on pg_toast.pg_toast_',
    ],
    [
      'Realtime messages, where another API role is a member of authenticated',
      'grant authenticated to anon',
      'authenticated INSERT on realtime.messages, owned by',
    ],
    [
      "a table owned by a role the migrating role, not a superuser, is no member of, not named as the platform's",
      `${TABLE}; alter table R_s.t owner to Q; grant select on R_s.t to anon;
       set local session authorization R`,
      'anon SELECT on R_s.t, owned by Q',
    ],
    [
      'a table owned by a role no one is a member of any more, its maker dropped',
      `${TABLE}; create role R_mid nologin createrole; grant R_mid to current_user;
       set local role R_mid; create role R_orphan nologin; reset role;
       alter table R_s.t owner to R_orphan; grant select on R_s.t to anon;
       drop role R_mid; set local session authorization R`,
      'anon SELECT on R_s.t, owned by R_orphan',
    ],
    [
      'a table owned by a platform role the migrating role is a member of',
      `${TABLE}; create role supabase_storage_admin nologin;
       alter table R_s.t owner to supabase_storage_admin; grant select on R_s.t to anon;
       grant supabase_storage_admin to R; set local session authorization R`,
      'anon SELECT on R_s.t, owned by supabase_storage_admin',
    ],
    [
      'a platform table, for a grant the migrating role makes with its grant option',
      `${TABLE}; create role R_su superuser nologin; alter table R_s.t owner to R_su;
       grant usage on schema R_s to R; grant select on R_s.t to R with grant option;
       set local session authorization R; grant select on R_s.t to anon`,
      'anon SELECT on R_s.t, owned by R_su',
    ],
    [
      'a security definer routine outside public that PUBLIC may run, as routines are made',
      `${TABLE}; create function R_s.f() returns bigint language sql security definer
         as 'select count(*) from R_s.t'`,
      'PUBLIC EXECUTE on function R_s.f(), owned by',
    ],
    [
      'a table named as pg_stat_statements elsewhere, added to the extension with its grant',
      `create schema R_s; create schema R_x; create extension pg_stat_statements schema R_s;
       create table R_x.pg_stat_statements (id int); grant select on R_x.pg_stat_statements to public;
       alter extension pg_stat_statements add table R_x.pg_stat_statements`,
      'PUBLIC SELECT on R_x.pg_stat_statements, owned by',
    ],
    [
      'a view put in place of one of pg_stat_statements, reading a table',
      `create schema R_s; create extension pg_stat_statements schema R_s;
       alter extension pg_stat_statements drop view R_s.pg_stat_statements_info;
       drop view R_s.pg_stat_statements_info; create table R_s.t (id int);
       create view R_s.pg_stat_statements_info as select id from R_s.t;
       grant select on R_s.pg_stat_statements_info to public;
       alter extension pg_stat_statements add view R_s.pg_stat_statements_info`,
      'PUBLIC SELECT on R_s.pg_stat_statements_info, owned by',
    ],
    [
      'default privileges in a schema whose owner revoked its own CREATE there',
      `create schema R_s authorization R; set local session authorization R;
       alter default privileges in schema R_s grant select on tables to anon;
       revoke create on schema R_s from R`,
      'anon SELECT on new tables in R_s, by default for R',
    ],
    [
      'a table owned by a superuser the migrating role is a member of',
      `${TABLE}; create role R_su superuser nologin; alter table R_s.t owner to R_su;
       grant select on R_s.t to anon; grant R_su to R; set local session authorization R`,
      'anon SELECT on R_s.t, owned by R_su',
    ],
    [
      'a large object while lo_compat_privileges lets anyone read it',
      `set local lo_compat_privileges = on; select lo_from_bytea(0, 'x')`,
      'with lo_compat_privileges on',
    ],
    [
      'lo_compat_privileges on with no large object yet, as a migrating role that is not a superuser',
      `set local lo_compat_privileges = on; set local session authorization R`,
      'every large object, with lo_compat_privileges on',
    ],
    [
      "one of pg_stat_statements' views replaced to call a routine of the migrating role's",
      `create schema R_s; create extension pg_stat_statements schema R_s;
       create function R_s.g() returns bigint language sql as 'select 1::bigint';
       create or replace view R_s.pg_stat_statements_info as
         select i.dealloc, i.stats_reset, R_s.g() as g from R_s.pg_stat_statements_info() i`,
      'PUBLIC SELECT on R_s.pg_stat_statements_info, owned by',
    ],
    [
      "one of pg_stat_statements' views replaced to run a routine of the migrating role's through an operator",
      `create schema R_s; create extension pg_stat_statements schema R_s;
       create function R_s.g(bigint, bigint) returns bigint language sql as 'select $1';
       create operator R_s.## (function = R_s.g, leftarg = bigint, rightarg = bigint);
       create or replace view R_s.pg_stat_statements_info as
         select i.dealloc operator(R_s.##) 1::bigint as dealloc, i.stats_reset
           from R_s.pg_stat_statements_info() i`,
      'PUBLIC SELECT on R_s.pg_stat_statements_info, owned by',
    ],
    [
      'a table owned by a role named supabase_functions_admin, which a migration may make where it is absent',
      `${TABLE}; create role supabase_functions_admin nologin;
       alter table R_s.t owner to supabase_functions_admin; grant select on R_s.t to anon;
       set local session authorization R`,
      'anon SELECT on R_s.t, owned by supabase_functions_admin',
    ],
  ])('fails the check on %s', async (_, plant, hit) => {
    const error = await runCheck(db, plant).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : '';
    expect(message).toContain(ROUTE);
    const role = /planted_api_outside_[0-9a-f]{12}/u.exec(message)?.[0] ?? 'R';
    expect(message).toContain(hit.replaceAll('Q', `${role}_q`).replaceAll('R', role));
  });

  // What the check must leave alone.
  it.each([
    [
      'a table a superuser other than the migrating role owns, as the platform owns its own',
      `${TABLE}; create role R_su superuser nologin; alter table R_s.t owner to R_su;
       grant select on R_s.t to anon; set local session authorization R`,
    ],
    [
      'a table owned by a platform role the migrating role, not a superuser, is no member of',
      `${TABLE}; create role supabase_storage_admin nologin;
       alter table R_s.t owner to supabase_storage_admin; grant select on R_s.t to anon;
       set local session authorization R`,
    ],
    [
      'a privilege outside public for a role no API role is a member of',
      `${TABLE}; grant select on R_s.t to R`,
    ],
    [
      'Realtime messages, read and written by authenticated, as the platform grants',
      'grant select, insert on realtime.messages to authenticated',
    ],
    [
      'pg_stat_statements as the extension installs it, PUBLIC reading its two views',
      'create schema R_s; create extension pg_stat_statements schema R_s',
    ],
    [
      'default privileges for a role that may not make tables in that schema, as the platform sets for storage',
      `create role R_su superuser nologin; create schema R_s authorization R_su;
       alter default privileges for role R in schema R_s grant all on tables to anon;
       set local session authorization R`,
    ],
  ])('passes the check with %s', async (_, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
  });

  it('passes the check on the migrated database, leaving search_path as found', async () => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute('set local search_path = public, pg_catalog');
        await execute(readFileSync(CHECK, 'utf8'));
        const [row] = await execute<{ path: string }>(
          `select current_setting('search_path') as path`,
        );
        throw new Error(`the migration ran; search_path ${String(row?.path)}`);
      }),
    ).rejects.toThrow('the migration ran; search_path public, pg_catalog');
  });

  it('passes the check where no API role exists, whatever is granted outside public', async () => {
    const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const check = readFileSync(CHECK, 'utf8').replaceAll(
      /\b(anon|authenticated|service_role)\b/gu,
      `$1${absent}`,
    );
    await expect(
      runCheck(db, `${TABLE}; grant all on R_s.t to public, anon`, check),
    ).rejects.toThrow(/^the migration ran$/u);
  });
});
