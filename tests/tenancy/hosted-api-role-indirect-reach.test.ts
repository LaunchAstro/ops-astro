// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: with a hosted project's default grants in place before the migrations, the indirect reach check refuses each route into public around the reach check (views, materialized views and rules elsewhere over public, security definer routines an API role may run whose owner reaches public, membership in the owner of a checked relation's schema or of a function, type or collation public depends on or its schema, REPLICATION, pg_monitor and pg_read_all_stats, defaults to PUBLIC or an API role by any role a migration may act as), leaves the platform's superuser's definers and defaults alone, passes on the migrated database leaving search_path as found, and passes where no API role exists
//
// #2682, #2683, #2684 and #2685: reach into `public` that goes around the
// checks of `20261208150000_api_roles_reach_check.sql`, on a database shaped as
// a hosted project (`hosted-shaped-database.ts`).
// `INDIRECT_REACH_CHECK` (`storage-routines-check.ts`) refuses it: a view, a
// materialized view or a rule elsewhere over a public relation; a security
// definer routine an API role may run whose owner reaches public; membership
// in the owner of a checked relation's schema, or of a function, type or
// collation a public relation depends on, or of that object's schema; the
// REPLICATION attribute and the predefined roles that show other sessions'
// queries; and defaults to PUBLIC or an API role by any role a migration may
// act as. The hosted platform's own superuser keeps its definers and defaults.
// Plain Postgres, with no API role, passes it.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { INDIRECT_REACH_CHECK as CHECK } from '../support/storage-routines-check.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const serverUrl = databaseUrlFromEnvironment();

/** Plants `plant` (R being a role made for the case), runs the check, and rolls both back. */
async function runCheck(db: EmptyDatabase, plant: string, check = CHECK) {
  const role = `planted_api_indirect_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
    await execute(check);
    throw new Error('the migration ran');
  });
}

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role reach around the reach check', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_indirect');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Plants are lower case: every capital R is the case's role.
  it.each([
    // #2684
    ['REPLICATION', 'on an API role itself', 'alter role anon replication'],
    ['REPLICATION', 'by membership', 'alter role R replication; grant R to service_role'],
    ['a predefined role', "that shows other sessions' queries", 'grant pg_read_all_stats to anon'],
    ['a predefined role', 'that monitors the server', 'grant pg_monitor to authenticated'],
    // #2682: objects elsewhere that run with another role's rights over public
    [
      'a privilege naming it',
      'on a view in another schema over a public table',
      `create schema R_s; create view R_s.v as select * from public.businesses;
       grant select on R_s.v to anon`,
    ],
    [
      'a grant to PUBLIC',
      'on a materialized view in another schema over a public table',
      `create schema R_s; create materialized view R_s.m as select id from public.businesses;
       grant select on R_s.m to public`,
    ],
    [
      'a grant to PUBLIC',
      'on a view over a view over a public table',
      `create schema R_s; create view R_s.v1 as select * from public.businesses;
       create view R_s.v2 as select * from R_s.v1; grant select on R_s.v2 to public`,
    ],
    [
      'a privilege naming it',
      'on a table in another schema whose rule writes a public table',
      `create schema R_s; create table R_s.t (id int);
       create rule wipe as on insert to R_s.t do also delete from public.businesses;
       grant insert on R_s.t to anon`,
    ],
    [
      'a security definer routine',
      'in another schema that runs as the migrating role',
      `create schema R_s; grant usage on schema R_s to public;
       create function R_s.f() returns bigint language sql security definer
         as 'select count(*) from public.businesses'`,
    ],
    [
      'a security definer routine',
      'in another schema that runs as a role granted a public table',
      `create schema R_s; grant usage on schema R_s to public; grant select on public.businesses to R;
       create function R_s.f() returns bigint language sql security definer
         as 'select count(*) from public.businesses';
       alter function R_s.f() owner to R`,
    ],
    [
      'a security definer routine',
      'that runs as a role that may run a definer that reaches public',
      `create function public.R_g() returns bigint language sql security definer
         as 'select count(*) from public.businesses';
       revoke all on function public.R_g() from public; grant execute on function public.R_g() to R;
       create schema R_s; create function R_s.f() returns bigint language sql security definer
         as 'select public.R_g()';
       alter function R_s.f() owner to R; grant execute on function R_s.f() to authenticated`,
    ],
    [
      'a security definer routine',
      'that an API role may run only after a set role',
      `create schema R_s; create function R_s.f() returns bigint language sql security definer
         as 'select count(*) from public.businesses';
       revoke all on function R_s.f() from public; grant execute on function R_s.f() to R;
       grant R to anon with inherit false, set true`,
    ],
    [
      'a security definer routine',
      'behind an aggregate an API role may run',
      `create schema R_s;
       create function R_s.sf(bigint, int) returns bigint language sql security definer
         as 'select count(*) from public.businesses';
       revoke all on function R_s.sf(bigint, int) from public;
       create aggregate R_s.a(int) (sfunc = R_s.sf, stype = bigint, initcond = '0')`,
    ],
    [
      'membership in an owner',
      'of a trigger function in another schema on a public table',
      `create schema R_s; create function R_s.tf() returns trigger language plpgsql
         as 'begin return new; end';
       alter function R_s.tf() owner to R; create table public.R_t (id int);
       create trigger R_tr before insert on public.R_t for each row execute function R_s.tf();
       grant R to anon`,
    ],
    [
      'membership in an owner',
      "of a trigger function's schema",
      `create schema R_s; create function R_s.tf() returns trigger language plpgsql
         as 'begin return new; end';
       create table public.R_t (id int);
       create trigger R_tr before insert on public.R_t for each row execute function R_s.tf();
       alter schema R_s owner to R; grant R to anon`,
    ],
    // #2685: owners that can drop what a public relation stands on
    [
      'membership in an owner',
      'of the schema of a parent of a public table',
      `create schema R_s; create table R_s.p (id int); create table public.R_c () inherits (R_s.p);
       alter schema R_s owner to R; grant R to anon`,
    ],
    [
      'membership in an owner',
      'of a domain a public column uses',
      `create domain public.R_d as int; alter domain public.R_d owner to R;
       create table public.R_t (v public.R_d); grant R to anon`,
    ],
    [
      'membership in an owner',
      'of an enum in another schema a public column uses',
      `create schema R_s; create type R_s.e as enum ('a'); alter type R_s.e owner to R;
       create table public.R_t (v R_s.e); grant R to anon`,
    ],
    [
      'membership in an owner',
      'of the schema of a type a public column uses',
      `create schema R_s; create type R_s.e as enum ('a'); create table public.R_t (v R_s.e);
       alter schema R_s owner to R; grant R to anon`,
    ],
    [
      'membership in an owner',
      'of a function feeding a public generated column',
      `create schema R_s; create function R_s.g(int) returns int language sql immutable as 'select $1';
       alter function R_s.g(int) owner to R;
       create table public.R_t (a int, b int generated always as (R_s.g(a)) stored); grant R to anon`,
    ],
    [
      'membership in an owner',
      'of a domain inside a composite type a public column uses',
      `create schema R_s; create domain R_s.d as int; alter domain R_s.d owner to R;
       create type R_s.c as (x R_s.d); create table public.R_t (v R_s.c); grant R to anon`,
    ],
    [
      'membership in an owner',
      'of a collation a public column uses',
      `create schema R_s; create collation R_s.co from "C"; alter collation R_s.co owner to R;
       create table public.R_t (v text collate R_s.co); grant R to anon`,
    ],
    [
      'membership in an owner',
      "of a function a public table's policy calls",
      `create schema R_s; create function R_s.pf() returns boolean language sql as 'select true';
       alter function R_s.pf() owner to R; create table public.R_t (id int);
       create policy R_p on public.R_t using (R_s.pf()); grant R to anon`,
    ],
    // #2683: defaults of a role a migration may act as
    [
      "another role's defaults",
      'to PUBLIC for new tables in public',
      'alter default privileges for role R in schema public grant select, truncate on tables to public',
    ],
    [
      "another role's defaults",
      'to an API role for every new sequence',
      'alter default privileges for role R grant usage, select on sequences to anon',
    ],
  ])('fails the check through %s, %s', async (route, _, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(
      `an API role may reach public through ${route}`,
    );
  });

  // What the check must leave alone: the platform's own superuser, and routines
  // whose owner reaches nothing in public.
  it.each([
    [
      "the hosted platform's superuser's defaults to PUBLIC and the API roles",
      `alter role R superuser;
       alter default privileges for role R in schema public grant all on tables to public, anon`,
    ],
    [
      "a security definer routine run as the hosted platform's superuser",
      `alter role R superuser; create schema R_s;
       create function R_s.f() returns int language sql security definer as 'select 1';
       alter function R_s.f() owner to R`,
    ],
    [
      'a security definer routine run as a role that reaches nothing in public',
      `create schema R_s; create function R_s.f() returns int language sql security definer as 'select 1';
       alter function R_s.f() owner to R`,
    ],
    ['BYPASSRLS on service_role, as a hosted project has it', 'alter role service_role bypassrls'],
  ])('passes the check with %s', async (_, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
  });

  it('passes the check on the migrated database, leaving search_path as found', async () => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute('set local search_path = public, pg_catalog');
        await execute(CHECK);
        const [row] = await execute<{ path: string }>(
          `select current_setting('search_path') as path`,
        );
        throw new Error(`the migration ran; search_path ${String(row?.path)}`);
      }),
    ).rejects.toThrow('the migration ran; search_path public, pg_catalog');
  });

  it('passes the check where no API role exists, whatever reaches public', async () => {
    const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const check = CHECK.replaceAll(/\b(anon|authenticated|service_role)\b/gu, `$1${absent}`);
    await expect(
      runCheck(
        db,
        `grant select on public.businesses to public; alter role R replication;
         alter default privileges for role R grant select on tables to public;
         create schema R_s; create view R_s.v as select * from public.businesses;
         grant select on R_s.v to public; alter schema R_s owner to R`,
        check,
      ),
    ).rejects.toThrow(/^the migration ran$/u);
  });
});
