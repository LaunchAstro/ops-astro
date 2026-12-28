// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: On a migrated hosted-shaped database, catalogue and extension grants cannot give API roles server-file or superuser connection access directly or through definer owners; clean built-ins and unrelated private grants remain usable.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261213171315_api_roles_routine_policy_reach_check.sql',
  import.meta.url,
);
const EXTENSION = `create role R_platform nologin superuser;
  set local role R_platform; create extension dblink with schema R_s; reset role`;
const DEFINER = `create schema R_s; grant usage on schema R_s to public;
  create function R_s.f() returns int language sql security definer as 'select 1';
  alter function R_s.f() owner to R`;

async function runCheck(db: EmptyDatabase, plant: string, check = readFileSync(CHECK, 'utf8')) {
  const role = `routine_grant_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
    await execute(check);
    throw new Error('the migration ran');
  });
}

// eslint-disable-next-line max-lines-per-function -- one isolated hosted database's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('API-role routine grant reach', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_routine_grants');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  it.each([
    [
      'a server-file routine granted to a callable definer owner',
      `${DEFINER}; grant execute on function pg_catalog.pg_read_binary_file(text) to R`,
    ],
    [
      'a server-file grant reached through a definer owner membership',
      `${DEFINER}; create role R_parent nologin;
       grant execute on function pg_catalog.pg_read_binary_file(text) to R_parent;
       grant R_parent to R with inherit false, set true`,
    ],
    [
      'a server-file grant behind two definers',
      `${DEFINER}; create role R_inner nologin;
       grant execute on function pg_catalog.pg_read_binary_file(text) to R_inner;
       create function R_s.inner_fn() returns int language sql security definer as 'select 1';
       alter function R_s.inner_fn() owner to R_inner;
       revoke all on function R_s.inner_fn() from public;
       grant execute on function R_s.inner_fn() to R`,
    ],
    [
      'a new public catalogue routine with no initial privilege row',
      `create function pg_catalog.R_read(text) returns bytea language internal strict volatile
         as 'pg_read_binary_file_all'`,
    ],
    [
      'a new catalogue routine independent of the capability list',
      `create function pg_catalog.R_new() returns int language sql as 'select 1'`,
    ],
    [
      'an internal missing-file overload behind a forged baseline',
      `create function pg_catalog.R_missing(text, boolean) returns text language internal strict volatile as 'pg_read_file_all_missing';
       insert into pg_init_privs(objoid,classoid,objsubid,privtype,initprivs)
         select oid,'pg_proc'::regclass,0,'i',acldefault('f',proowner) from pg_proc where oid='pg_catalog.R_missing(text,boolean)'::regprocedure`,
    ],
    [
      'a server-file routine with a falsified initial public grant',
      `update pg_catalog.pg_init_privs
          set initprivs = acldefault('f', (select proowner from pg_proc
            where oid = 'pg_catalog.pg_read_binary_file(text)'::regprocedure))
        where classoid = 'pg_proc'::regclass
          and objoid = 'pg_catalog.pg_read_binary_file(text)'::regprocedure;
       grant execute on function pg_catalog.pg_read_binary_file(text) to public`,
    ],
    [
      'an extension connection routine granted to an API role',
      `create schema R_s; ${EXTENSION};
       grant usage on schema R_s to anon;
       grant execute on function R_s.dblink_connect_u(text) to anon`,
    ],
    [
      'an extension connection routine granted through membership',
      `create schema R_s; ${EXTENSION};
       grant execute on function R_s.dblink_connect_u(text, text) to R;
       grant R to authenticated with inherit false, set true`,
    ],
    [
      'an extension connection routine granted to a callable definer owner',
      `${DEFINER}; ${EXTENSION};
       grant execute on function R_s.dblink_connect_u(text) to R`,
    ],
    [
      'a large-object file import granted behind a callable definer',
      `${DEFINER}; grant execute on function pg_catalog.lo_import(text) to R`,
    ],
  ])('refuses %s', async (_, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow('an API role may reach public through');
  });

  it.each([
    'pg_read_server_files',
    'pg_write_server_files',
    'pg_execute_server_program',
    'pg_read_all_data',
    'pg_write_all_data',
  ])('refuses a callable definer owner in %s', async (capability) => {
    await expect(runCheck(db, `${DEFINER}; grant ${capability} to R`)).rejects.toThrow(
      'an API role may reach public through a security definer routine',
    );
  });

  it.each([
    ['the clean migrated catalogue', 'select 1'],
    ['a non-superuser migrator', 'set local role R'],
    ['ordinary built-in public execution', 'select pg_catalog.now()'],
    [
      'a server-file grant with no callable definer or API membership',
      'grant execute on function pg_catalog.pg_read_binary_file(text) to R',
    ],
    [
      'a private new catalogue routine',
      `create function pg_catalog.R_read(text) returns bytea language internal strict volatile
         as 'pg_read_binary_file_all';
       revoke all on function pg_catalog.R_read(text) from public`,
    ],
    ['an installed extension without an unsafe grant', `create schema R_s; ${EXTENSION}`],
  ])('preserves %s', async (_, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
  });

  it('restores the caller search path', async () => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute('set local search_path = public, pg_catalog');
        await execute(readFileSync(CHECK, 'utf8'));
        const [row] = await execute<{ path: string }>(
          `select current_setting('search_path') as path`,
        );
        expect(row?.path).toBe('public, pg_catalog');
        throw new Error('the migration ran');
      }),
    ).rejects.toThrow(/^the migration ran$/u);
  });

  it('leaves a database with no API roles unchanged', async () => {
    const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const check = readFileSync(CHECK, 'utf8').replaceAll(
      /\b(anon|authenticated|service_role)\b/gu,
      `$1${absent}`,
    );
    await expect(
      runCheck(
        db,
        'grant execute on function pg_catalog.pg_read_binary_file(text) to public',
        check,
      ),
    ).rejects.toThrow(/^the migration ran$/u);
  });
});
