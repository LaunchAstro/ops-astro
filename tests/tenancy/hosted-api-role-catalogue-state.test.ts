// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: A hosted catalogue refuses widened withheld grants, altered statistics filters and large-object compatibility, including stored settings for API sessions.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const CHECK = new URL(
  '../../migrations/20261213171414_api_roles_catalogue_state_check.sql',
  import.meta.url,
);
const AUTHENTICATOR = `do $$ begin if not exists (select 1 from pg_roles where rolname='authenticator') then create role authenticator nologin; end if; end $$`;
const INITIAL = `delete from pg_init_privs where classoid = 'pg_class'::regclass
  and objoid = 'pg_catalog.pg_statistic'::regclass and objsubid = 0;
  insert into pg_init_privs (objoid, classoid, objsubid, privtype, initprivs)
  values ('pg_catalog.pg_statistic'::regclass, 'pg_class'::regclass, 0, 'i',
    array[format('=r/%s', current_user)::aclitem])`;

// eslint-disable-next-line max-lines-per-function -- one isolated hosted database's cases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('catalogue platform state', () => {
  let db: EmptyDatabase;
  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_catalogue_state');
  }, 240_000);
  afterAll(async () => {
    await db?.drop();
  });

  async function run(plant: string, check = readFileSync(CHECK, 'utf8')) {
    const role = `catalogue_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await db.admin.transaction(async (execute) => {
      await execute(`create role ${role} nologin`);
      await execute(plant.replaceAll('R', role));
      await execute(`set local session authorization ${role}`);
      await execute(check);
      throw new Error('the migration ran');
    });
  }

  it.each([
    [
      'an extra write rule on a reviewed view',
      `create schema R_s; create table R_s.copy(id oid); grant select on R_s.copy to anon;
       create rule R_copy as on insert to information_schema.schemata do instead
         insert into R_s.copy select starelid from pg_catalog.pg_statistic;
       grant insert on information_schema.schemata to anon`,
    ],
    ['a changed owner of a reviewed view', 'alter view information_schema.schemata owner to R'],
    [
      'changed security options on a reviewed view',
      'alter view information_schema.schemata set (security_invoker=true)',
    ],
    [
      'a new information-schema relay over withheld statistics',
      `create view information_schema.R_leak as select starelid from pg_catalog.pg_statistic;
       grant select on information_schema.R_leak to anon`,
    ],
    [
      'an outside view above a new catalogue-schema relay',
      `set local allow_system_table_mods=on; create view pg_catalog.R_leak as select starelid from pg_catalog.pg_statistic;
       create schema R_s; create view R_s.exposed as select starelid from pg_catalog.R_leak;
       grant select on R_s.exposed to anon`,
    ],
    [
      'authenticator authority to enable large-object compatibility',
      `${AUTHENTICATOR}; grant set on parameter lo_compat_privileges to authenticator`,
    ],
    [
      'a platform-owned outside view over withheld statistics',
      `create schema R_s;
      create view R_s.exposed as select starelid from pg_catalog.pg_statistic;
      grant select on R_s.exposed to anon`,
    ],
    [
      'nested views over withheld statistics with column-only access',
      `create schema R_s;
      create view R_s.inner_view as select starelid from pg_catalog.pg_statistic;
      create view R_s.exposed as select starelid from R_s.inner_view;
      grant select(starelid) on R_s.exposed to public`,
    ],
    [
      'a write rule reading withheld statistics',
      `create schema R_s;
      create table R_s.sink(id oid); create table R_s.copy(id oid);
      create rule copy_statistics as on insert to R_s.sink do also insert into R_s.copy select starelid from pg_catalog.pg_statistic;
      grant insert on R_s.sink to anon`,
    ],
    [
      'the private subscription connection column',
      'grant select(subconninfo) on pg_subscription to public',
    ],
    [
      'PUBLIC authority to enable large-object compatibility',
      'grant set on parameter lo_compat_privileges to public',
    ],
    [
      'API authority to enable large-object compatibility',
      'grant set on parameter lo_compat_privileges to anon',
    ],
    [
      'SET-only member authority to enable large-object compatibility',
      `create role R_member nologin;
      grant set on parameter lo_compat_privileges to R_member; grant R_member to anon with inherit false, set true`,
    ],
    [
      'an authenticator login setting',
      `${AUTHENTICATOR}; alter role authenticator set lo_compat_privileges = on`,
    ],
    [
      'an authenticator role-in-database setting',
      `${AUTHENTICATOR}; do $$ begin execute format('alter role authenticator in database %I set lo_compat_privileges = on', current_database()); end $$`,
    ],
    [
      'an ALL-roles database setting',
      `do $$ begin execute format('alter role all in database %I set lo_compat_privileges = on', current_database()); end $$`,
    ],
    ['a migrator setting masking the server value', 'alter role R set lo_compat_privileges = off'],
    [
      'a database setting masking the server value',
      `do $$ begin execute format('alter database %I set lo_compat_privileges = off', current_database()); end $$`,
    ],
    [
      'current and forged initial PUBLIC grants',
      `${INITIAL}; grant select on pg_statistic to public`,
    ],
    ['a forged initial grant before the live grant', INITIAL],
    ['a PUBLIC withheld column grant', 'grant select (starelid) on pg_statistic to public'],
    [
      'an information-schema table grant',
      'grant select on information_schema._pg_user_mappings to public',
    ],
    [
      'an information-schema column grant',
      'grant select (umoptions) on information_schema._pg_user_mappings to public',
    ],
    [
      'a SET-only member grant',
      `create role catalogue_member nologin;
      grant select on pg_statistic to catalogue_member;
      grant catalogue_member to anon with inherit false, set true`,
    ],
    ['large-object compatibility without any large objects', 'set local lo_compat_privileges = on'],
    ['a future API session setting', 'alter role anon set lo_compat_privileges = on'],
    [
      'a future database session setting',
      `do $$ begin execute format('alter database %I set lo_compat_privileges = on', current_database()); end $$`,
    ],
  ])('refuses %s', async (_, plant) => {
    await expect(run(plant)).rejects.toThrow('unsafe catalogue platform state');
  });

  it.each(['pg_stats', 'pg_stats_ext', 'pg_stats_ext_exprs'])(
    'refuses widened %s with privilege text retained',
    async (view) => {
      await expect(
        db.admin.transaction(async (execute) => {
          const role = `stats_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
          await execute(`create role ${role} nologin`);
          const [row] = await execute<{ definition: string }>(
            `select pg_get_viewdef('pg_catalog.${view}'::regclass, false) as definition`,
          );
          if (row === undefined) throw new Error('missing statistics view');
          await execute(
            `create or replace view pg_catalog.${view} as ${row.definition.replace(/;\s*$/u, '')} or true`,
          );
          await execute(`set local session authorization ${role}`);
          await execute(readFileSync(CHECK, 'utf8'));
          throw new Error('the migration ran');
        }),
      ).rejects.toThrow('unsafe catalogue platform state');
    },
  );

  it.each(['pg_stats', 'pg_stats_ext', 'pg_stats_ext_exprs'])(
    'refuses a missing barrier on %s',
    async (view) => {
      await expect(run(`alter view pg_catalog.${view} reset (security_barrier)`)).rejects.toThrow(
        'unsafe catalogue platform state',
      );
    },
  );

  it.each([
    ['the clean migrated catalogue', 'select 1'],
    [
      'an outside view over the reviewed filtered statistics view',
      `create schema R_s; create view R_s.exposed as select tablename from pg_catalog.pg_stats; grant select on R_s.exposed to anon`,
    ],
    ['narrower ordinary catalogue access', 'revoke select on pg_description from public'],
    [
      'an unrelated role setting',
      `create role catalogue_private nologin; alter role catalogue_private set lo_compat_privileges = on`,
    ],
  ])('preserves %s', async (_, plant) => {
    await expect(run(plant)).rejects.toThrow(/^the migration ran$/u);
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

  it('does nothing without API roles', async () => {
    const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const check = readFileSync(CHECK, 'utf8').replaceAll(
      /\b(anon|authenticated|service_role)\b/gu,
      `$1${absent}`,
    );
    await expect(run('grant select on pg_statistic to public', check)).rejects.toThrow(
      /^the migration ran$/u,
    );
  });
});
