// SPDX-License-Identifier: AGPL-3.0-only
//
// A marked database on a server that has the hosted API roles takes a
// migration. The API-role checks a migrate run ends with refuse any event
// trigger whose routine runs with its owner's rights, and the made-up guard's
// watch is one, so the run lends the watch its caller's rights until just
// before the commit (made-up-migrate.ts).
//
// Roles belong to the whole server, so `authenticated` is made inside a
// transaction that always rolls back, and no other file ever meets it.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connectAsAdmin,
  type AdminConnection,
} from '../../packages/core-records/src/tenancy/database.ts';
import { reachChecks, readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';
import { vouchForMigrations } from '../../scripts/ops/made-up-migrate.ts';
import { markMadeUp } from '../../scripts/ops/made-up-only.ts';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { serverUrl } from './staging-no-production-data.fixture.ts';

type Execute = AdminConnection['execute'];

const MIGRATIONS = new URL('../../migrations', import.meta.url).pathname;
const ROLE = `do $$ begin
  if not exists (select from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end $$`;
const TENANT_TABLE = `create table public.made_up_later (business_id uuid not null, id uuid)`;
class Undone extends Error {}

const watchRunsAsOwner = async (execute: Execute): Promise<boolean | undefined> => {
  const [row] = await execute<{ definer: boolean }>(
    `select prosecdef as definer from pg_proc where oid = to_regprocedure('ops_astro_made_up.watch()')`,
  );
  return row?.definer;
};
const guardOn = async (execute: Execute, table: string): Promise<string | undefined> => {
  const [row] = await execute<{ enabled: string }>(
    `select tgenabled::text as enabled from pg_trigger
      where tgrelid = $1::regclass and tgname = 'ops_astro_made_up_guard'`,
    [table],
  );
  return row?.enabled;
};

/** One transaction of `through`: the role, `plant`, then every check a run ends with. */
async function checked(through: AdminConnection, plant: string): Promise<unknown> {
  const checks = reachChecks(readMigrations(MIGRATIONS), new Map());
  expect(checks.length).toBeGreaterThan(0);
  try {
    await through.transaction(async (execute) => {
      await execute(ROLE);
      await execute(plant);
      for (const check of checks)
        for (const statement of check.statements)
          // oxlint-disable-next-line no-await-in-loop -- in order, as the run does
          await execute(statement);
      throw new Undone();
    });
  } catch (error) {
    return error;
  }
  throw new Error('the transaction was kept');
}

let db: FreshDatabase;
let session: AdminConnection;

describe.skipIf(serverUrl === undefined)('a migrate run where the hosted API roles are', () => {
  beforeAll(async () => {
    db = await createFreshDatabase({ part: 's01r' });
    await markMadeUp(db.admin, []);
    const url = new URL(serverUrl ?? '');
    url.pathname = `/${db.name}`;
    session = connectAsAdmin(url.toString(), { source: 'migration' });
  }, 120_000);
  afterAll(async () => {
    await session?.close();
    await db?.drop();
  });

  it('passes the checks on a marked database, which refuse the watch outside such a run', async () => {
    expect(await checked(session, TENANT_TABLE)).toMatchObject({
      detail: expect.stringContaining('ops_astro_made_up.watch()') as string,
    });
    expect(await checked(await vouchForMigrations(session), TENANT_TABLE)).toBeInstanceOf(Undone);
    expect(await watchRunsAsOwner(db.admin.execute)).toBe(true);
  }, 60_000);

  it('still refuses another routine an API role may run with the owner’s rights', async () => {
    const route = `create function public.made_up_route() returns void language sql
      security definer as 'delete from public.businesses';
      grant execute on function public.made_up_route() to authenticated`;
    expect(await checked(await vouchForMigrations(session), route)).toMatchObject({
      detail: expect.stringContaining('made_up_route()') as string,
    });
    expect(await watchRunsAsOwner(db.admin.execute)).toBe(true);
  }, 60_000);

  runCases();
});

function runCases(): void {
  it('guards a table the run makes, and leaves the watch as it was once kept', async () => {
    const vouched = await vouchForMigrations(session);
    await vouched.transaction(async (execute) => {
      expect(await watchRunsAsOwner(execute)).toBe(false);
      // Nobody else sees it changed while the run is open.
      expect(await watchRunsAsOwner(db.admin.execute)).toBe(true);
      await execute(TENANT_TABLE);
    });
    expect(await watchRunsAsOwner(db.admin.execute)).toBe(true);
    expect(await guardOn(db.admin.execute, 'public.made_up_later')).toBe('A');
  }, 60_000);

  // The watch asks as its caller while a run is open, so a migration that makes a table as a role
  // without the guard's rights stops there: no table is made without its guard.
  it('refuses, inside a run, a table made as a role that may not reach the guard', async () => {
    const other = `do $$ begin
      create role made_up_other nologin;
      grant usage, create on schema public to made_up_other;
      set local role made_up_other;
      ${TENANT_TABLE.replace('later', 'elsewhere')};
    end $$`;
    expect(await checked(await vouchForMigrations(session), other)).toMatchObject({
      message: expect.stringContaining('permission denied for schema ops_astro_made_up') as string,
    });
    expect(await watchRunsAsOwner(db.admin.execute)).toBe(true);
  }, 60_000);
}
