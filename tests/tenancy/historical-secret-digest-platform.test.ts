// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Historical secret maintenance admits only reviewed Supabase event-trigger identities and refuses name, function, ownership, event, tag and firing-mode drift.
import { afterEach, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { migrateSecretDigests } from '../../scripts/ops/secret-digest-migration.ts';
import { CUTOFF, keys, snapshot, world, type World } from './historical-secret-digest-world.ts';
const test = it.skipIf(databaseUrlFromEnvironment() === undefined);
let w: World | undefined;
afterEach(async () => {
  await w?.db.drop();
  w = undefined;
});

async function platform() {
  w = await world();
  const admin = w.db.admin;
  await admin.execute(`do $$ begin
    if not exists (select from pg_roles where rolname = 'supabase_admin') then
      create role supabase_admin nologin superuser;
    end if;
  end $$`);
  await admin.execute('create schema extensions');
  for (const [name, fn, event, tag] of [
    ['pgrst_ddl_watch', 'pgrst_ddl_watch', 'ddl_command_end', ''],
    ['pgrst_drop_watch', 'pgrst_drop_watch', 'sql_drop', ''],
    ['issue_pg_cron_access', 'grant_pg_cron_access', 'ddl_command_end', 'CREATE EXTENSION'],
    ['issue_pg_graphql_access', 'grant_pg_graphql_access', 'ddl_command_end', 'CREATE EXTENSION'],
    ['issue_pg_net_access', 'grant_pg_net_access', 'ddl_command_end', 'CREATE EXTENSION'],
    ['issue_graphql_placeholder', 'set_graphql_placeholder', 'sql_drop', 'DROP EXTENSION'],
  ]) {
    // eslint-disable-next-line no-await-in-loop -- construct each fixture before its trigger
    await admin.execute(`create function extensions.${fn}() returns event_trigger
      language plpgsql as $$ begin end $$`);
    // eslint-disable-next-line no-await-in-loop -- owner is part of the trigger identity
    await admin.execute(`alter function extensions.${fn}() owner to supabase_admin`);
    // eslint-disable-next-line no-await-in-loop -- only static fixture identifiers are interpolated
    await admin.execute(`create event trigger ${name} on ${event}
      ${tag ? `when tag in ('${tag}')` : ''} execute function extensions.${fn}()`);
    // eslint-disable-next-line no-await-in-loop -- finish this fixture before constructing another
    await admin.execute(`alter event trigger ${name} owner to supabase_admin`);
  }
  return w;
}

test('allows only the pinned platform event triggers while preserving their catalogue', async () => {
  const { db, owner } = await platform();
  const before = await db.admin.execute(
    'select to_jsonb(e) from pg_event_trigger e order by evtname',
  );
  expect((await migrateSecretDigests(owner, keys, CUTOFF)).rewritten).toBe(4);
  expect(
    await db.admin.execute('select to_jsonb(e) from pg_event_trigger e order by evtname'),
  ).toEqual(before);
});

test.each([
  'alter event trigger pgrst_ddl_watch rename to unexpected_watch',
  'alter event trigger pgrst_ddl_watch owner to postgres',
  'alter function extensions.pgrst_ddl_watch() owner to postgres',
  'alter function extensions.pgrst_ddl_watch() set schema public',
  'alter function extensions.pgrst_ddl_watch() rename to unreviewed_watch',
  'alter event trigger pgrst_ddl_watch enable always',
  `drop event trigger pgrst_ddl_watch;
   create event trigger pgrst_ddl_watch on ddl_command_start execute function extensions.pgrst_ddl_watch();
   alter event trigger pgrst_ddl_watch owner to supabase_admin`,
  `drop event trigger issue_pg_cron_access;
   create event trigger issue_pg_cron_access on ddl_command_end execute function extensions.grant_pg_cron_access();
   alter event trigger issue_pg_cron_access owner to supabase_admin`,
])('refuses platform event-trigger identity drift: %s', async (drift) => {
  const { db, owner } = await platform();
  await db.admin.execute(drift);
  const before = await snapshot(db);
  await expect(migrateSecretDigests(owner, keys, CUTOFF)).rejects.toThrow(
    'SECRET_DIGEST_MIGRATION_REFUSED',
  );
  expect(await snapshot(db)).toEqual(before);
});
