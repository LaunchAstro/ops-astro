// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: with a hosted project's default grants in place before the migrations, the written reach check refuses reach into public through what an API role writes without a grant on it (a partition, an inheritance child, a view's base table, a rule's target), a foreign-key cascade that writes as an owner who reaches public, and an expression index autovacuum runs as its table's owner; it passes on the migrated database leaving search_path as found, and where no API role exists
//
// Reach into `public` around `20261208220000_api_roles_indirect_reach_check.sql`,
// on a hosted-shaped database (`hosted-shaped-database.ts`), through what an
// API role writes, that `20261209000000_api_roles_written_reach_check.sql`
// refuses: a trigger on a table it writes with no grant on it (a partition, a
// child, a view's base table, a rule's target, a cascade's target); a
// foreign-key cascade, which writes as the referencing table's owner, whatever
// runs there; and an expression index or a range type's subtype difference,
// which autovacuum's ANALYZE runs as the table's owner. `hosted-api-role-owner-reach.test.ts` holds its other routes.
// Plain Postgres, with no API role, passes it.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261209000000_api_roles_written_reach_check.sql',
  import.meta.url,
);

const serverUrl = databaseUrlFromEnvironment();

/** Plants `plant` (R being a role made for the case), runs the check, and rolls both back. */
async function runCheck(db: EmptyDatabase, plant: string, check = readFileSync(CHECK, 'utf8')) {
  const role = `planted_api_written_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
    await execute(check);
    throw new Error('the migration ran');
  });
}

/** A definer trigger routine in a schema of its own that empties a public table. */
const WIPER = `create schema R_s; grant usage on schema R_s to anon;
  create function R_s.f() returns trigger language plpgsql security definer
    as 'begin delete from public.businesses; return null; end';
  revoke all on function R_s.f() from public`;

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role reach through what it writes', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_written');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Plants are lower case: every capital R is the case's role.
  it.each([
    [
      'a security definer routine',
      'run as a trigger on a partition of a table an API role may insert into',
      `${WIPER}; create table R_s.p (id int) partition by list (id);
       create table R_s.p1 partition of R_s.p for values in (1);
       create trigger R_tr before insert on R_s.p1 for each row execute function R_s.f();
       grant insert on R_s.p to anon`,
    ],
    [
      'a security definer routine',
      'run as a trigger on the base table of a view an API role may insert into',
      `${WIPER}; create table R_s.b (id int);
       create trigger R_tr before insert on R_s.b for each row execute function R_s.f();
       create view R_s.v as select id from R_s.b; grant insert on R_s.v to anon`,
    ],
    [
      'a security definer routine',
      'run as a trigger on the target of a rule on a table an API role may insert into',
      `${WIPER}; create table R_s.b (id int);
       create trigger R_tr before insert on R_s.b for each row execute function R_s.f();
       create table R_s.a (id int);
       create rule R_r as on insert to R_s.a do also insert into R_s.b values (new.id);
       grant insert on R_s.a to anon`,
    ],
    [
      'a security definer routine',
      'run as a trigger on an inheritance child of a table an API role may delete from',
      `${WIPER}; create table R_s.par (id int); create table R_s.kid () inherits (R_s.par);
       create trigger R_tr before delete on R_s.kid for each row execute function R_s.f();
       grant select, delete on R_s.par to anon`,
    ],
    [
      'a security definer routine',
      'run as a trigger on a table a foreign key cascades into from one an API role may delete from',
      `${WIPER}; create table R_s.y (id int primary key);
       create table R_s.x (yid int references R_s.y on delete cascade);
       create trigger R_tr before delete on R_s.x for each row execute function R_s.f();
       grant select, delete on R_s.y to anon`,
    ],
    [
      "a foreign-key cascade run as its table's owner",
      'a trigger that is not a definer, on a table a cascade from one an API role may delete from writes',
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.g() returns trigger language plpgsql
         as 'begin delete from public.businesses; return old; end';
       create table R_s.y (id int primary key);
       create table R_s.x (yid int references R_s.y on delete cascade);
       create trigger R_tr before delete on R_s.x for each row execute function R_s.g();
       grant select, delete on R_s.y to anon`,
    ],
    [
      "a foreign-key cascade run as its table's owner",
      'a default a set-default cascade from a table an API role may update fills in',
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.d() returns int language sql
         as 'delete from public.businesses returning 0';
       create table R_s.y (id int primary key);
       create table R_s.x (yid int default R_s.d() references R_s.y on update set default);
       grant select, update on R_s.y to anon`,
    ],
    [
      "a foreign-key cascade run as its table's owner",
      'a check that runs a query through a pg_catalog routine, on a table a set-null cascade writes',
      `create schema R_s; grant usage on schema R_s to anon;
       create table R_s.y (id int primary key);
       create table R_s.x (yid int references R_s.y on delete set null,
         check (yid is not null or query_to_xml('select * from public.businesses', true, false, '')::text <> ''));
       grant select, delete on R_s.y to anon`,
    ],
    [
      "a foreign-key cascade run as its table's owner",
      "a trigger's condition, on a table a cascade writes",
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.w(int) returns boolean language sql
         as 'delete from public.businesses returning true';
       create table R_s.y (id int primary key);
       create table R_s.x (yid int references R_s.y on delete set null);
       create trigger R_tr before update on R_s.x for each row when (R_s.w(old.yid))
         execute function suppress_redundant_updates_trigger();
       grant select, delete on R_s.y to anon`,
    ],
    [
      "a foreign-key cascade run as its table's owner",
      "a domain's check, on a column a cascade sets",
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.w(int) returns boolean language sql
         as 'delete from public.businesses returning true';
       create domain R_s.d as int check (R_s.w(value));
       create table R_s.y (id int primary key);
       create table R_s.x (yid R_s.d references R_s.y on update cascade);
       grant select, update on R_s.y to anon`,
    ],
    [
      "a foreign-key cascade run as its table's owner",
      "a rule's action, on a table a cascade writes",
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.w(int) returns boolean language sql
         as 'delete from public.businesses returning true';
       create table R_s.y (id int primary key);
       create table R_s.x (yid int references R_s.y on delete set null);
       create rule R_r as on update to R_s.x do also select R_s.w(old.yid);
       grant select, delete on R_s.y to anon`,
    ],
    [
      "a foreign-key cascade run as its table's owner",
      'from a table an API role owns, with its own grants revoked',
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.g() returns trigger language plpgsql
         as 'begin delete from public.businesses; return old; end';
       create table R_s.y (id int primary key);
       create table R_s.x (yid int references R_s.y on delete cascade);
       create trigger R_tr before delete on R_s.x for each row execute function R_s.g();
       alter table R_s.y owner to anon; revoke all on R_s.y from anon`,
    ],
    [
      "a routine autovacuum's ANALYZE runs as its table's owner",
      'an expression index, on a table an API role may insert into',
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.i(int) returns int language sql immutable as 'select $1';
       create table R_s.t (id int); create index on R_s.t (R_s.i(id));
       grant insert on R_s.t to anon`,
    ],
    [
      "a routine autovacuum's ANALYZE runs as its table's owner",
      'a partial index, on a table an API role may insert into',
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.i(int) returns int language sql immutable as 'select $1';
       create table R_s.t (id int); create index on R_s.t (id) where R_s.i(id) > 0;
       grant insert on R_s.t to anon`,
    ],
    [
      "a routine autovacuum's ANALYZE runs as its table's owner",
      'expression statistics, on a table an API role may insert into',
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.i(int) returns int language sql immutable as 'select $1';
       create table R_s.t (id int, n int); create statistics R_s.st on (R_s.i(id)), n from R_s.t;
       grant insert on R_s.t to anon`,
    ],
    [
      "a routine autovacuum's ANALYZE runs as its table's owner",
      "a range type's subtype difference, on a table an API role may insert into",
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.d(int, int) returns float8 language sql immutable as 'select ($1 - $2)::float8';
       create type R_s.r as range (subtype = int, subtype_diff = R_s.d);
       create table R_s.t (v R_s.r); grant insert on R_s.t to anon`,
    ],
    [
      "a routine autovacuum's ANALYZE runs as its table's owner",
      "a range type's subtype difference, under two domains, on a table an API role may insert into",
      `create schema R_s; grant usage on schema R_s to anon;
       create function R_s.d(int, int) returns float8 language sql immutable as 'select ($1 - $2)::float8';
       create type R_s.r as range (subtype = int, subtype_diff = R_s.d);
       create domain R_s.d1 as R_s.r; create domain R_s.d2 as R_s.d1;
       create table R_s.t (v R_s.d2); grant insert on R_s.t to anon`,
    ],
    // kept from the indirect check, whose definer walk this check carries on
    [
      'a security definer routine',
      'run as a trigger on a table elsewhere an API role may write',
      `${WIPER}; create table R_s.t (id int);
       create trigger R_tr before insert on R_s.t for each row execute function R_s.f();
       grant insert on R_s.t to anon`,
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
  ])('fails the check through %s, %s', async (route, _, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(
      `an API role may reach public through ${route}`,
    );
  });

  // What the check must leave alone.
  it.each([
    [
      'a foreign key that restricts rather than cascades',
      `${WIPER}; create table R_s.y (id int primary key);
       create table R_s.x (yid int references R_s.y on delete restrict);
       create trigger R_tr before delete on R_s.x for each row execute function R_s.f();
       grant select, delete on R_s.y to anon`,
    ],
    [
      'a cascade into a table whose owner reaches nothing in public',
      `create schema R_s; grant usage on schema R_s to anon, R; grant create on schema R_s to R;
       create function R_s.g() returns trigger language plpgsql as 'begin return old; end';
       create table R_s.y (id int primary key); grant select, delete on R_s.y to anon;
       grant references on R_s.y to R;
       set local role R;
       create table R_s.x (yid int references R_s.y on delete cascade);
       create trigger R_tr before delete on R_s.x for each row execute function R_s.g();
       reset role; revoke create on schema R_s from R`,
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

  it('passes the check where no API role exists, whatever reaches public', async () => {
    const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const check = readFileSync(CHECK, 'utf8').replaceAll(
      /\b(anon|authenticated|service_role)\b/gu,
      `$1${absent}`,
    );
    await expect(
      runCheck(
        db,
        `${WIPER}; create table R_s.p (id int) partition by list (id);
         create table R_s.p1 partition of R_s.p for values in (1);
         create trigger R_tr before insert on R_s.p1 for each row execute function R_s.f();
         grant insert on R_s.p to public; grant maintain on public.businesses to public;
         grant execute on function pg_catalog.pg_read_binary_file(text) to public`,
        check,
      ),
    ).rejects.toThrow(/^the migration ran$/u);
  });
});
