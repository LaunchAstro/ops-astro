// SPDX-License-Identifier: AGPL-3.0-only
//
// A database shaped as a hosted project, for the API-role suites
// (`hosted-api-role-grants.test.ts`, `hosted-api-role-reach.test.ts`). A
// hosted project has `anon`, `authenticated` and `service_role`, and grants
// them all privileges on every new table and sequence in `public` and execute
// on every new function by default; here those defaults are in place before
// every migration runs, as there, and every migration then runs.

import { readFileSync } from 'node:fs';
import {
  applyMigrations,
  readMigrations,
  type Migration,
} from '../../packages/core-records/src/tenancy/migrate.ts';
import { createEmptyDatabase, type EmptyDatabase } from '../support/fresh-database.ts';

const SHIM = readFileSync(new URL('../support/realtime-shim.sql', import.meta.url), 'utf8');

/** As a hosted project has them, made where absent like the shim's `authenticated`. */
const HOSTED_ROLES = `
do $$
declare
  api_role text;
begin
  foreach api_role in array array['anon', 'service_role'] loop
    begin
      if not exists (select 1 from pg_roles where rolname = api_role) then
        execute format('create role %I login', api_role);
      end if;
    exception
      when duplicate_object or unique_violation then null;
    end;
  end loop;
end;
$$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

/**
 * A fresh database with the hosted roles and defaults live, then `migrations` applied:
 * every migration on disk unless told otherwise, none (`[]`) for a fresh install.
 */
export async function createHostedShapedDatabase(
  part: string,
  {
    migrations = readMigrations('migrations'),
  }: { readonly migrations?: readonly Migration[] } = {},
): Promise<EmptyDatabase> {
  const db = await createEmptyDatabase({ part });
  await db.admin.transaction(async (execute) => {
    await execute(SHIM);
    await execute(HOSTED_ROLES);
    // The defaults are live before any migration: a table made now is the API roles'.
    await execute('create table public.hosted_default_probe (id int)');
    const [probe] = await execute<{ ok: boolean }>(
      `select bool_and(has_table_privilege(r, 'public.hosted_default_probe', 'truncate')) as ok
         from unnest(array['anon', 'authenticated', 'service_role']) as r`,
    );
    if (probe?.ok !== true) throw new Error('the hosted defaults are not in place');
    await execute('drop table public.hosted_default_probe');
  });
  if (migrations.length > 0) await applyMigrations(db.admin, migrations);
  return db;
}
