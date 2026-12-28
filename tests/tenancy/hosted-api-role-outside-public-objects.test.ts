// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: with a hosted project's default grants in place before the migrations, the outside-public check refuses a large object an API role may use or whose owner an API role is a member of, lo_compat_privileges on, and a pg_stat_statements object beyond what the extension grants as it installs or a view of it replaced to read or run anything but its own routines, and passes pg_stat_statements as installed
//
// Large objects, `lo_compat_privileges` and `pg_stat_statements` for
// `20261213200407_api_roles_outside_public_check.sql`, on a hosted-shaped
// database (`hosted-shaped-database.ts`); its other cases are in
// `hosted-api-role-outside-public.test.ts`. A routine in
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
  '../../migrations/20261213200407_api_roles_outside_public_check.sql',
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

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role privileges on objects outside public', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_outside_obj');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Plants are lower case: every capital R or Q is one of the case's roles.
  it.each([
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
      'pg_stat_statements, with a grant beyond what the extension installs',
      `create schema R_s; create extension pg_stat_statements schema R_s;
       grant select on R_s.pg_stat_statements to anon`,
      'anon SELECT on R_s.pg_stat_statements, owned by',
    ],
    [
      'a table added to pg_stat_statements with a grant, which its install did not make',
      `create schema R_s; create extension pg_stat_statements schema R_s;
       create table R_s.t (id int); grant select on R_s.t to anon;
       alter extension pg_stat_statements add table R_s.t`,
      'anon SELECT on R_s.t, owned by',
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
      'pg_stat_statements as the extension installs it, PUBLIC reading its two views',
      'create schema R_s; create extension pg_stat_statements schema R_s',
    ],
  ])('passes the check with %s', async (_, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
  });
});
