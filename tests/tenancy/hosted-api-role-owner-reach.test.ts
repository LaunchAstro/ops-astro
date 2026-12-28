// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: with a hosted project's default grants in place before the migrations, the written reach check refuses reach into public through whose rights things run: MAINTAIN on a relation whose owner reaches public, a definer whose owner reaches public only through a membership it can't inherit, and grants on pg_catalog routines the server withholds; it leaves MAINTAIN on a table whose owner reaches nothing, as a hosted project's storage tables have it
//
// Reach into `public` around `20261208220000_api_roles_indirect_reach_check.sql`,
// on a hosted-shaped database (`hosted-shaped-database.ts`), through whose
// rights things run, that `20261209000000_api_roles_written_reach_check.sql`
// refuses: MAINTAIN, which runs a relation's routines as its owner, on a
// relation whose owner, or a partition's (REINDEX runs each as its own),
// reaches public (on a public relation, MAINTAIN is reach itself); a definer whose owner reaches public only through a membership it
// can't inherit (SET or ADMIN only); and a grant on a `pg_catalog` routine the
// server withholds (`pg_read_binary_file` reads any table's data file).
// `hosted-api-role-written-reach.test.ts` holds its routes through what an API
// role writes.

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
async function runCheck(db: EmptyDatabase, plant: string) {
  const role = `planted_api_owner_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
    await execute(readFileSync(CHECK, 'utf8'));
    throw new Error('the migration ran');
  });
}

/** A definer anyone may run, in a schema of its own, owned by the case's role. */
const DEFINER = `create schema R_s; grant usage on schema R_s to public;
  create function R_s.f() returns int language sql security definer as 'select 1';
  alter function R_s.f() owner to R`;

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role reach through whose rights run', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_owner');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Plants are lower case: every capital R is the case's role.
  it.each([
    [
      'MAINTAIN on a relation',
      'for an API role, on a table in another schema',
      'create schema R_s; create table R_s.t (id int); grant maintain on R_s.t to anon',
    ],
    [
      'MAINTAIN on a relation',
      'for PUBLIC, on a table in another schema',
      'create schema R_s; create table R_s.t (id int); grant maintain on R_s.t to public',
    ],
    [
      'MAINTAIN on a relation',
      'for a role an API role is a member of',
      'create schema R_s; create table R_s.t (id int); grant maintain on R_s.t to R; grant R to anon',
    ],
    [
      'MAINTAIN on a relation',
      "for an API role, on a partitioned table whose partition's owner reaches public",
      `create schema R_s; create table R_s.p (id int) partition by list (id);
       create table R_s.p1 partition of R_s.p for values in (1);
       alter table R_s.p owner to R; grant maintain on R_s.p to anon`,
    ],
    [
      'a security definer routine',
      'run as a role that may maintain a public table',
      `${DEFINER}; grant maintain on public.businesses to R`,
    ],
    [
      'a security definer routine',
      'run as a role that may maintain a table elsewhere whose owner reaches public',
      `${DEFINER}; create table R_s.t (id int); grant maintain on R_s.t to R`,
    ],
    [
      'a security definer routine',
      'run as a role with a set-only membership in one granted a public table',
      `${DEFINER}; create role R_p nologin; grant select, delete on public.businesses to R_p;
       grant R_p to R with inherit false, set true`,
    ],
    [
      'a security definer routine',
      'run as a role with an admin-only membership in one granted a public table',
      `${DEFINER}; create role R_p nologin; grant select, delete on public.businesses to R_p;
       grant R_p to R with admin true, inherit false, set false`,
    ],
    [
      'a pg_catalog routine the server withholds',
      'to an API role, on one that reads server files',
      'grant execute on function pg_catalog.pg_read_binary_file(text) to anon',
    ],
    [
      'a pg_catalog routine the server withholds',
      'to a role an API role is a member of',
      'grant execute on function pg_catalog.pg_ls_dir(text) to R; grant R to authenticated',
    ],
    [
      'a pg_catalog routine the server withholds',
      'to PUBLIC, beyond what the server gave it',
      'grant execute on function pg_catalog.pg_read_binary_file(text) to public',
    ],
  ])('fails the check through %s, %s', async (route, _, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(
      `an API role may reach public through ${route}`,
    );
  });

  // What the check must leave alone.
  it.each([
    [
      'MAINTAIN for an API role on a table whose owner reaches nothing in public',
      `create schema R_s; grant usage on schema R_s to anon; create table R_s.t (id int);
       alter table R_s.t owner to R; grant all on R_s.t to anon, authenticated, service_role`,
    ],
    [
      'MAINTAIN for an API role on a table whose owner may become authenticated, as Storage is',
      `create schema R_s; grant usage on schema R_s to anon; create table R_s.t (id int);
       alter table R_s.t owner to R; grant all on R_s.t to anon, authenticated, service_role;
       grant authenticated to R with inherit false, set true`,
    ],
    [
      'a grant on a pg_catalog routine to a role no API role is a member of',
      'grant execute on function pg_catalog.pg_read_binary_file(text) to R',
    ],
    [
      'PUBLIC on a pg_catalog routine the server granted it, revoked and granted again',
      `revoke execute on function pg_catalog.now() from public;
       grant execute on function pg_catalog.now() to public`,
    ],
  ])('passes the check with %s', async (_, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
  });
});
