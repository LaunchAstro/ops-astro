// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: a marked database on a server with the hosted API roles takes a migration: the guard's watch runs as its caller, so the API-role checks pass and judge the very watch the run commits; one an older install left with its owner's rights is put in place first, and a migration that gives it them is refused
//
// A marked database on a server that has the hosted API roles takes a
// migration. The API-role checks a migrate run ends with refuse any event
// trigger whose routine runs with its owner's rights, so the made-up guard's
// watch runs as its caller (made-up-install.ts), and a run first puts it in
// place where an older install left one that does not (made-up-migrate.ts).
// The checks therefore judge the watch exactly as the run commits it.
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
const ROLE = `do $$ begin create role authenticated nologin;
  exception when duplicate_object or unique_violation then null; end $$`;
const TENANT_TABLE = `create table public.made_up_later (business_id uuid not null, id uuid)`;
const NAMES_WATCH = expect.stringContaining('ops_astro_made_up.watch()') as string;
class Undone extends Error {}

/** Whether the watch has its owner's rights, and its text, as committed or as `execute` sees it. */
const watchAt = async (execute: Execute): Promise<{ definer: boolean; text: string }> => {
  const [row] = await execute<{ definer: boolean; text: string }>(
    `select prosecdef as definer, prosrc as text from pg_proc
      where oid = to_regprocedure('ops_astro_made_up.watch()')`,
  );
  if (row === undefined) throw new Error('the guard has no watch');
  return row;
};
/** Another watch under the same name, which looks at nothing. */
const idleWatch = (rights: 'definer' | 'invoker'): string =>
  `create or replace function ops_astro_made_up.watch() returns event_trigger
     language plpgsql security ${rights} as $idle$ begin end $idle$`;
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

/** A statement that runs `table` as a role of its own, made for it. */
const as = (table: string): string => `do $$ begin
  create role made_up_other nologin;
  grant usage, create on schema public to made_up_other;
  set local role made_up_other;
  ${table};
  reset role;
end $$`;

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

  it('passes the checks as it stands, with nothing lent to the run', async () => {
    const before = await watchAt(db.admin.execute);
    expect(before.definer).toBe(false);
    expect(await checked(session, TENANT_TABLE)).toBeInstanceOf(Undone);
    const vouched = await vouchForMigrations(session);
    expect(await checked(vouched, TENANT_TABLE)).toBeInstanceOf(Undone);
    expect(await watchAt(db.admin.execute)).toEqual(before);
  }, 60_000);

  it('still refuses another routine an API role may run with the owner’s rights', async () => {
    const route = `create function public.made_up_route() returns void language sql
      security definer as 'delete from public.businesses';
      grant execute on function public.made_up_route() to authenticated`;
    expect(await checked(await vouchForMigrations(session), route)).toMatchObject({
      detail: expect.stringContaining('made_up_route()') as string,
    });
  }, 60_000);

  olderAndChangedWatchCases();
  runCases();
});

function olderAndChangedWatchCases(): void {
  it('puts in place a watch an older install left with its owner’s rights, for good', async () => {
    const ours = await watchAt(db.admin.execute);
    await db.admin.execute('alter function ops_astro_made_up.watch() security definer');
    expect(await checked(session, TENANT_TABLE)).toMatchObject({ detail: NAMES_WATCH });
    const vouched = await vouchForMigrations(session);
    // Committed before the run begins, so the run's checks judge what stays.
    expect(await watchAt(db.admin.execute)).toEqual(ours);
    expect(await checked(vouched, TENANT_TABLE)).toBeInstanceOf(Undone);
    expect(await watchAt(db.admin.execute)).toEqual(ours);
  }, 60_000);

  // The hole a run that lent the watch other rights had: the checks saw a changed watch without
  // its owner's rights, and it was committed with them.
  it('refuses a migration that gives the watch its owner’s rights, and never gives them itself', async () => {
    const ours = await watchAt(db.admin.execute);
    const vouched = await vouchForMigrations(session);
    expect(await checked(vouched, idleWatch('definer'))).toMatchObject({ detail: NAMES_WATCH });
    expect(await watchAt(db.admin.execute)).toEqual(ours);
    // One changed without them is kept as the checks saw it, and the next run puts ours back.
    await vouched.transaction(async (execute) => {
      await execute(idleWatch('invoker'));
    });
    expect((await watchAt(db.admin.execute)).definer).toBe(false);
    await vouchForMigrations(session);
    expect(await watchAt(db.admin.execute)).toEqual(ours);
  }, 60_000);
}

function runCases(): void {
  it('guards a table the run makes, and leaves the watch as it was', async () => {
    const before = await watchAt(db.admin.execute);
    const vouched = await vouchForMigrations(session);
    await vouched.transaction(async (execute) => {
      await execute(TENANT_TABLE);
      expect(await watchAt(execute)).toEqual(before);
    });
    expect(await watchAt(db.admin.execute)).toEqual(before);
    expect(await guardOn(db.admin.execute, 'public.made_up_later')).toBe('A');
  }, 60_000);

  it('refuses, inside a run, a guarded table made as another role, and lets it make any other', async () => {
    const vouched = await vouchForMigrations(session);
    expect(await checked(vouched, as(TENANT_TABLE.replace('later', 'elsewhere')))).toMatchObject({
      message: expect.stringContaining('only its keeper may make a table it guards') as string,
    });
    // Alone in its transaction: the checks have their own view of a role that owns a table.
    await expect(
      vouched.transaction(async (execute) => {
        await execute(as('create table public.made_up_notes (id uuid)'));
        throw new Undone();
      }),
    ).rejects.toBeInstanceOf(Undone);
  }, 60_000);
}
