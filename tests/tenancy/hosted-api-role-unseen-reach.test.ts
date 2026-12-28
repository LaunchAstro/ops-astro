// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: with a hosted project's default grants in place before the migrations, the indirect reach check refuses reach into public that no grant to run a routine and no recorded dependency shows: a security definer routine run as a trigger on a table an API role may write, as a range type's support function or as an event trigger, or owned by a role in a server-wide predefined role; a table elsewhere a foreign key ties to a public table; a materialized view built on a routine; a routine a public routine's body calls; an operator a policy uses; and CREATE on a schema or the database
//
// #2682 and #2685: reach into `public` that neither a grant to run a routine
// nor a recorded dependency shows, found by the race on
// `20261208220000_api_roles_indirect_reach_check.sql`, on a database shaped as
// a hosted project (`hosted-shaped-database.ts`): a security definer routine
// Postgres runs with no check on who may run it (a trigger on a table an API
// role may write, a range type's support function, an event trigger); a
// table elsewhere a foreign key ties to a public table; a materialized view
// built on a routine, or a foreign table, whose server may be this database,
// or a table elsewhere one inherits; a routine a public routine's body calls,
// which no dependency records; an operator; CREATE on a schema or the
// database; and a definer's owner who reaches past the grants with a
// server-wide role.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { INDIRECT_REACH_CHECK as CHECK } from '../support/storage-routines-check.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const serverUrl = databaseUrlFromEnvironment();

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role reach no grant or dependency shows', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_unseen');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Planted, then rolled back whatever the check does. Plants are lower case:
  // every capital R is a role made for the case.
  it.each([
    [
      'a security definer routine',
      'run as a trigger on a table elsewhere an API role may write',
      `create schema R_s; create function R_s.tf() returns trigger language plpgsql security definer
         as 'begin delete from public.businesses; return new; end';
       create table R_s.t (id int);
       create trigger R_tr before insert on R_s.t for each row execute function R_s.tf();
       grant usage on schema R_s to anon; grant insert on R_s.t to anon`,
    ],
    [
      'a security definer routine',
      "run as a range type's subtype difference, which no grant guards",
      `create schema R_s;
       create function R_s.d(float8, float8) returns float8 language sql immutable security definer
         as 'select (select count(*) from public.businesses)::float8';
       revoke all on function R_s.d(float8, float8) from public;
       create type R_s.r as range (subtype = float8, subtype_diff = R_s.d)`,
    ],
    [
      'a security definer routine',
      'run as an event trigger',
      `create function public.R_et() returns event_trigger language plpgsql security definer
         as 'begin perform 1; end';
       revoke all on function public.R_et() from public;
       create event trigger R_evt on ddl_command_end execute function public.R_et()`,
    ],
    [
      'a security definer routine',
      "run as a type's output function, which no grant guards (S2746-1)",
      `create schema R_s; create type R_s.t;
       create function R_s.tin(cstring) returns R_s.t language internal immutable strict as 'int4in';
       create function R_s.tout(R_s.t) returns cstring language internal immutable strict security definer
         as 'int4out';
       create type R_s.t (input = R_s.tin, output = R_s.tout, like = int4);
       revoke all on function R_s.tout(R_s.t) from public`,
    ],
    [
      'a security definer routine',
      'run as a role that may use a public sequence (S2746-2)',
      `create sequence public.R_q; grant usage on sequence public.R_q to R;
       create schema R_s; grant usage on schema R_s to public;
       create function R_s.f() returns bigint language sql security definer
         as 'select nextval(''public.R_q'')';
       alter function R_s.f() owner to R`,
    ],
    [
      'a security definer routine',
      'run as a role in a server-wide predefined role',
      `grant pg_execute_server_program to R; create schema R_s;
       create function R_s.f() returns int language sql security definer as 'select 1';
       alter function R_s.f() owner to R`,
    ],
    [
      'a privilege naming it',
      'on a table elsewhere a public table cascades from',
      `create schema R_s; create table R_s.p (id int primary key);
       create table public.R_c (id int, pid int references R_s.p on delete cascade);
       grant delete on R_s.p to anon`,
    ],
    [
      'a privilege naming it',
      'on a table elsewhere whose foreign key refers to a public table',
      `create schema R_s; create table public.R_k (id int primary key);
       create table R_s.probe (kid int references public.R_k); grant insert on R_s.probe to anon`,
    ],
    [
      'a grant to PUBLIC',
      'on a materialized view elsewhere built on a routine',
      `create schema R_s;
       create function R_s.f() returns bigint language sql as 'select count(*) from public.businesses';
       create materialized view R_s.m as select R_s.f() as n; grant select on R_s.m to public`,
    ],
    [
      'a privilege naming it',
      'on a view elsewhere over a foreign table, whose server may be this database',
      `create foreign data wrapper R_w; create server R_sv foreign data wrapper R_w;
       create schema R_s; create foreign table R_s.ft (id int) server R_sv;
       create view R_s.v as select * from R_s.ft; grant select on R_s.v to anon`,
    ],
    [
      'a privilege naming it',
      'on a view elsewhere over a table partitioned elsewhere with a foreign partition',
      `create foreign data wrapper R_w; create server R_sv foreign data wrapper R_w;
       create schema R_s; create table R_s.p (id int) partition by list (id);
       create foreign table R_s.ft partition of R_s.p for values in (1) server R_sv;
       create view R_s.v as select * from R_s.p; grant select on R_s.v to anon`,
    ],
    [
      'a grant to PUBLIC',
      'on a table elsewhere a foreign table inherits',
      `create foreign data wrapper R_w; create server R_sv foreign data wrapper R_w;
       create schema R_s; create table R_s.p (id int);
       create foreign table R_s.ft () inherits (R_s.p) server R_sv; grant select on R_s.p to public`,
    ],
    [
      'membership in an owner',
      "of a routine a public trigger function's body calls, which no dependency records",
      `create schema R_s; create function R_s.h(int) returns int language sql as 'select $1';
       alter function R_s.h(int) owner to R;
       create function public.R_tf() returns trigger language plpgsql
         as 'begin perform R_s.h(1); return new; end';
       create table public.R_t (id int);
       create trigger R_tr before insert on public.R_t for each row execute function public.R_tf();
       grant R to anon`,
    ],
    [
      'membership in an owner',
      "of an operator a public table's policy uses",
      `create schema R_s;
       create function R_s.eq(int, int) returns boolean language sql immutable as 'select $1 = $2';
       create operator R_s.=== (function = R_s.eq, leftarg = int, rightarg = int);
       alter operator R_s.=== (int, int) owner to R; create table public.R_t (id int);
       create policy R_p on public.R_t using (id operator(R_s.===) 1); grant R to anon`,
    ],
    [
      'CREATE on a schema or the database',
      'on schema public',
      'grant create on schema public to anon',
    ],
    [
      'CREATE on a schema or the database',
      'on another schema, to PUBLIC',
      'create schema R_s; grant create on schema R_s to public',
    ],
    [
      'CREATE on a schema or the database',
      'on the database',
      `do $d$ begin execute format('grant create on database %I to authenticated', current_database()); end $d$`,
    ],
  ])('fails the check through %s, %s', async (route, _, plant) => {
    const role = `planted_api_unseen_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
        await execute(CHECK);
        throw new Error('the migration ran');
      }),
    ).rejects.toThrow(`an API role may reach public through ${route}`);
  });
});
