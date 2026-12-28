// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: with a hosted project's default grants in place before the migrations, the foreign data check refuses reach into public through a user mapping for PUBLIC or an API role, USAGE on a foreign server or wrapper, a privilege on a foreign table, or a relation an API role may read or write over one; it passes on the migrated database leaving search_path as found, and where no API role exists
//
// Reach into `public` through foreign data, on a hosted-shaped database
// (`hosted-shaped-database.ts`), that `20261209085758_api_roles_foreign_data_check.sql`
// refuses. A foreign table can point back at this database (`postgres_fdw`
// over a loopback server), so reading one is reading whatever its server and
// user mapping reach: a user mapping for PUBLIC or an API role, USAGE on a
// foreign server or wrapper, a privilege on a foreign table, or a relation
// an API role may read or write over one, owned by a role whose own mapping
// connects. Plain Postgres, with no API role, passes it.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261209085758_api_roles_foreign_data_check.sql',
  import.meta.url,
);

const serverUrl = databaseUrlFromEnvironment();

/** Plants `plant` (R being a role made for the case), runs the check, and rolls both back. */
async function runCheck(db: EmptyDatabase, plant: string, check = readFileSync(CHECK, 'utf8')) {
  const role = `planted_api_foreign_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
    await execute(check);
    throw new Error('the migration ran');
  });
}

/** A loopback server, with no user mapping yet, in a schema of the case's own. */
const SERVER = `create schema R_s; grant usage on schema R_s to anon;
  create extension postgres_fdw schema R_s;
  create server R_srv foreign data wrapper postgres_fdw options (host '127.0.0.1', dbname 'postgres')`;

/** A foreign table over a public table, mapped for its owner only. */
const TABLE = `${SERVER}; create user mapping for current_user server R_srv options (user 'postgres');
  create foreign table R_s.ft (id uuid) server R_srv
    options (schema_name 'public', table_name 'businesses')`;

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role reach through foreign data', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_foreign');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Plants are lower case: every capital R is the case's role.
  it.each([
    [
      'a user mapping for PUBLIC',
      'on a loopback server',
      `${SERVER}; create user mapping for public server R_srv`,
    ],
    [
      'a user mapping for an API role',
      'on a loopback server',
      `${SERVER}; create user mapping for anon server R_srv`,
    ],
    [
      'USAGE on a foreign server',
      'for an API role',
      `${SERVER}; grant usage on foreign server R_srv to authenticated`,
    ],
    [
      'USAGE on a foreign server',
      'for PUBLIC',
      `${SERVER}; grant usage on foreign server R_srv to public`,
    ],
    [
      'USAGE on a foreign server',
      'for a role an API role is a member of',
      `${SERVER}; grant usage on foreign server R_srv to R; grant R to service_role`,
    ],
    [
      'USAGE on a foreign-data wrapper',
      'for an API role',
      `${SERVER}; grant usage on foreign data wrapper postgres_fdw to anon`,
    ],
    [
      'a privilege on a foreign table',
      'for an API role',
      `${TABLE}; grant select on R_s.ft to anon`,
    ],
    ['a privilege on a foreign table', 'for PUBLIC', `${TABLE}; grant delete on R_s.ft to public`],
    [
      'a privilege on a foreign table',
      'on a column, for a role an API role is a member of',
      `${TABLE}; grant select (id) on R_s.ft to R; grant R to authenticated`,
    ],
    [
      'a relation over a foreign table',
      'a view an API role may read',
      `${TABLE}; create view R_s.v as select id from R_s.ft; grant select on R_s.v to anon`,
    ],
    [
      'a relation over a foreign table',
      'a view over a view over one, that PUBLIC may write',
      `${TABLE}; create view R_s.v as select id from R_s.ft;
       create view R_s.w as select id from R_s.v; grant delete on R_s.w to public`,
    ],
    [
      'a relation over a foreign table',
      'a materialized view an API role may read',
      `${TABLE}; create materialized view R_s.m as select id from R_s.ft with no data;
       grant select on R_s.m to anon`,
    ],
    [
      'a relation over a foreign table',
      'a partitioned table with a foreign partition, that an API role may read',
      `${SERVER}; create user mapping for current_user server R_srv options (user 'postgres');
       create table R_s.p (id int) partition by list (id);
       create foreign table R_s.p1 partition of R_s.p for values in (1) server R_srv
         options (schema_name 'public', table_name 'businesses');
       grant select on R_s.p to anon`,
    ],
    [
      'a relation over a foreign table',
      'a table with a foreign inheritance child, that an API role may delete from',
      `${SERVER}; create user mapping for current_user server R_srv options (user 'postgres');
       create table R_s.par (id int);
       create foreign table R_s.kid () inherits (R_s.par) server R_srv
         options (schema_name 'public', table_name 'businesses');
       grant select, delete on R_s.par to anon`,
    ],
    [
      'a user mapping for a role other than the migrating role',
      'that may import a foreign table at run time, in a definer or a cascade it owns',
      `${SERVER}; create user mapping for R server R_srv`,
    ],
    [
      'a relation over a foreign table',
      'a table whose row security policy reads one, under a view an API role may read',
      `${TABLE}; create table R_s.t (k text); alter table R_s.t enable row level security;
       create policy R_p on R_s.t using ((select count(*) from R_s.ft) > 0);
       create view R_s.v as select k from R_s.t; grant select on R_s.v to anon`,
    ],
    [
      'USAGE on a foreign server',
      'for a role that is not the migrating role, which may make its own user mapping at run time',
      `${SERVER}; grant usage on foreign server R_srv to R`,
    ],
    [
      'USAGE on a foreign server',
      'that a role other than the migrating role owns',
      `${SERVER}; alter server R_srv owner to R`,
    ],
    [
      'USAGE on a foreign server',
      'that a role other than the migrating role owns, with its own USAGE revoked',
      `${SERVER}; alter server R_srv owner to R; revoke all on foreign server R_srv from R`,
    ],
    [
      'USAGE on a foreign-data wrapper',
      'for a role that is not the migrating role, which may make its own server',
      `${SERVER}; grant usage on foreign data wrapper postgres_fdw to R`,
    ],
    [
      'a dblink routine a role other than the migrating role may run',
      'for PUBLIC, as dblink installs them',
      `create schema R_s; create extension dblink schema R_s`,
    ],
    [
      'a dblink routine a role other than the migrating role may run',
      'for a role that is not the migrating role',
      `create schema R_s; create extension dblink schema R_s;
       revoke all on all functions in schema R_s from public;
       grant execute on all functions in schema R_s to R`,
    ],
    [
      'a dblink routine a role other than the migrating role may run',
      'owned by a role that is not the migrating role, with its own EXECUTE revoked',
      `create schema R_s; create extension dblink schema R_s;
       revoke all on all functions in schema R_s from public;
       alter function R_s.dblink_connect(text) owner to R;
       revoke all on function R_s.dblink_connect(text) from R`,
    ],
  ])('fails the check through %s, %s', async (route, _, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(
      `an API role may reach public through ${route}`,
    );
  });

  // What the check must leave alone.
  it.each([
    ['a foreign table mapped for its owner only, with no API-role privilege', TABLE],
    [
      'a view an API role may read over a table elsewhere that is not foreign',
      `${SERVER}; create table R_s.t (id int); create view R_s.v as select id from R_s.t;
       grant select on R_s.v to anon`,
    ],
    [
      'dblink installed with its routines for the migrating role only',
      `create schema R_s; create extension dblink schema R_s;
       revoke all on all functions in schema R_s from public`,
    ],
  ])('passes the check with %s', async (_, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
  });

  it('passes the check as a migrating role that is not a superuser, as hosted postgres is', async () => {
    await expect(runCheck(db, 'set local session authorization R')).rejects.toThrow(
      /^the migration ran$/u,
    );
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
        `${TABLE}; create user mapping for public server R_srv;
         grant usage on foreign server R_srv to public; grant select on R_s.ft to public`,
        check,
      ),
    ).rejects.toThrow(/^the migration ran$/u);
  });
});
