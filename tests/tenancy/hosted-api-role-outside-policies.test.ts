// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: with a hosted project's default grants in place before the migrations, the check refuses a permissive row security policy for PUBLIC, an API role or a role one is a member of on a relation outside public that such a role may use, and Realtime's messages without row security, but for this repo's three Realtime policies as pinned, including the renewable-session table read by their callee; it passes on the migrated database leaving search_path as found, and where no API role exists
//
// Row security policies outside `public`, on a hosted-shaped database
// (`hosted-shaped-database.ts`), that
// `RECEIVER_CHECK` (`storage-routines-check.ts`) refuses. The
// API roles hold the platform's own privileges on some tables outside
// `public` (Realtime's messages, Storage's objects), guarded only by row
// security, and a migration may write `public`'s rows there and add a policy
// that lets an API role read them, with no privilege of its own. So a
// permissive policy for PUBLIC, an API role or a role one is a member of, on
// a relation outside `public` such a role may use, is refused, but for this
// repo's three Realtime policies, pinned as written. Plain Postgres, with no
// API role, passes it.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment, type EmptyDatabase } from '../support/fresh-database.ts';
import { RECEIVER_CHECK as CHECK } from '../support/storage-routines-check.ts';
import { createHostedShapedDatabase } from './hosted-shaped-database.ts';

const ROUTE = 'API-role catalogue check failed';

const serverUrl = databaseUrlFromEnvironment();

/** Plants `plant` (R being a role made for the case), runs the check, and rolls both back. */
async function runCheck(db: EmptyDatabase, plant: string, check = CHECK) {
  const role = `planted_api_policy_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await db.admin.transaction(async (execute) => {
    await execute(`create role ${role} nologin; ${plant.replaceAll('R', role)}`);
    await execute(check);
    throw new Error('the migration ran');
  });
}

/** A table outside public that anon may read. */
const TABLE = `create schema R_s; grant usage on schema R_s to anon;
  create table R_s.t (id int); grant select on R_s.t to anon`;

// eslint-disable-next-line max-lines-per-function -- one hosted database's cases
describe.skipIf(serverUrl === undefined)('API-role policies outside public', () => {
  let db: EmptyDatabase;

  beforeAll(async () => {
    db = await createHostedShapedDatabase('hosted_api_policies');
  }, 240_000);

  afterAll(async () => {
    await db?.drop();
  });

  // Plants are lower case: every capital R is the case's role.
  it.each([
    [
      'a policy for every signed-in user on Realtime messages',
      `create policy R_p on realtime.messages for select to authenticated using (true)`,
      'R_p on realtime.messages, for SELECT, to authenticated',
    ],
    [
      'a policy for anon on Realtime messages',
      `create policy R_p on realtime.messages for all to anon using (true)`,
      'R_p on realtime.messages, for ALL, to anon',
    ],
    [
      'a policy for a role an API role is a member of',
      `grant R to authenticated;
       create policy R_p on realtime.messages for update to R using (true)`,
      'R_p on realtime.messages, for UPDATE, to R',
    ],
    [
      'a policy for PUBLIC on a table outside public an API role may read',
      `${TABLE}; alter table R_s.t enable row level security;
       create policy R_p on R_s.t using (true)`,
      'R_p on R_s.t, for ALL, to PUBLIC',
    ],
    [
      'a pinned policy whose condition was changed',
      `drop policy ops_live_receive on realtime.messages;
       create policy ops_live_receive on realtime.messages for select to ops_astro_live_receiver
         using (extension = 'broadcast')`,
      'ops_live_receive on realtime.messages, for SELECT, to ops_astro_live_receiver',
    ],
    [
      'a pinned policy given to another role',
      `alter policy ops_carry_receive on realtime.messages to authenticated, anon`,
      'ops_carry_receive on realtime.messages, for SELECT, to authenticated, anon',
    ],
    [
      'Realtime messages without row security',
      `alter table realtime.messages disable row level security`,
      'realtime.messages without row security',
    ],
    [
      'a policy for a role no API role is in yet, which a later grant opens',
      `create policy R_p on realtime.messages for select to R using (true)`,
      'R_p on realtime.messages, for SELECT, to R',
    ],
    [
      'a pinned policy whose routine was replaced to let everyone through',
      `create or replace function public.ops_live_may_receive(topic text) returns boolean
         language sql stable security definer set search_path = pg_catalog as 'select true'`,
      'ops_live_receive on realtime.messages, for SELECT, to ops_astro_live_receiver',
    ],
    [
      'a pinned policy remade over an overload that prints the same',
      `alter function public.ops_carry_may_join(text) rename to R_aside;
       create function public.ops_carry_may_join(topic text, n int default 0) returns boolean
         language sql as 'select true';
       drop policy ops_carry_receive on realtime.messages;
       create policy ops_carry_receive on realtime.messages for select to authenticated
         using (extension = 'broadcast' and public.ops_carry_may_join(realtime.topic()));
       alter function public.R_aside(text) rename to ops_carry_may_join`,
      'ops_carry_receive on realtime.messages, for SELECT, to authenticated',
    ],
    [
      'a pinned policy whose routine runs with public on its path',
      `alter function public.ops_live_may_receive(text) set search_path = public, pg_catalog`,
      'ops_live_receive on realtime.messages, for SELECT, to ops_astro_live_receiver',
    ],
    [
      'a pinned carry policy whose routine searches public before pg_catalog',
      `alter function public.ops_carry_may_join(text) set search_path = public, pg_catalog`,
      'ops_carry_receive on realtime.messages, for SELECT, to authenticated',
    ],
    [
      'a pinned carry policy whose routine restores public to its search path',
      `alter function public.ops_carry_may_join(text) set search_path = pg_catalog, public`,
      'ops_carry_receive on realtime.messages, for SELECT, to authenticated',
    ],
    [
      'a pinned carry policy with its old search path, checked by a non-superuser',
      `alter function public.ops_carry_may_join(text) set search_path = pg_catalog, public;
       set local session authorization R`,
      'ops_carry_receive on realtime.messages, for SELECT, to authenticated',
    ],
    [
      "a pinned policy whose routine's callee was replaced",
      `create or replace function ops.session_refusal(subject text, session uuid, signed_in bigint,
           aal2 boolean, factor_asked boolean, judge_limit boolean) returns text
         language sql set search_path = pg_catalog as 'select null::text'`,
      'ops_carry_receive on realtime.messages, for SELECT, to authenticated',
    ],
    [
      'an operator in public named as one in pg_catalog, which a pinned routine may pick on its path',
      `create function public.R_lt(numeric, bigint) returns boolean language sql
         as 'select $1 < $2::numeric';
       create operator public.< (leftarg = numeric, rightarg = bigint, function = public.R_lt)`,
      'operator public.<(numeric, bigint), named as one in pg_catalog',
    ],
    [
      'a routine in public named as one in pg_catalog',
      `create function public.current_setting(text, boolean) returns text language sql
         as 'select null::text'`,
      'routine public.current_setting(text, boolean), named as one in pg_catalog',
    ],
    [
      'a stored search_path that puts pg_catalog after public',
      `alter role R set search_path = public, pg_catalog`,
      'search_path public, pg_catalog stored for role R',
    ],
    [
      'a table a pinned routine reads, put aside for a view',
      `alter table public.logins rename to R_aside;
       create view public.logins as select * from public.R_aside`,
      'ops_carry_receive on realtime.messages, for SELECT, to authenticated',
    ],
    [
      'the renewable-session table a pinned callee reads, put aside for a view',
      `alter table ops.session_renewals rename to R_aside;
       create view ops.session_renewals as select * from ops.R_aside`,
      'ops_carry_receive on realtime.messages, for SELECT, to authenticated',
    ],
    [
      'the renewable-session table a pinned callee reads, owned by another role',
      `alter table ops.session_renewals owner to R`,
      'ops_carry_receive on realtime.messages, for SELECT, to authenticated',
    ],
    [
      'a policy on a table owned by a role an API role is a member of, with no grant',
      `create schema R_s; grant usage, create on schema R_s to R; set local role R;
       create table R_s.t (id int); alter table R_s.t enable row level security;
       create policy R_p on R_s.t using (true); reset role; grant R to anon`,
      'R_p on R_s.t, for ALL, to PUBLIC',
    ],
  ])('fails the check on %s', async (_, plant, hit) => {
    const error = await runCheck(db, plant).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : '';
    expect(message).toContain(ROUTE);
    const role = /planted_api_policy_[0-9a-f]{12}/u.exec(message)?.[0] ?? 'R';
    expect(message).toBe(`${ROUTE}: ${hit.replaceAll('R', role)}`);
  });

  // What the check must leave alone.
  it.each([
    [
      'a restrictive policy for anon on Realtime messages, which only narrows',
      `create policy R_p on realtime.messages as restrictive for select to anon using (false)`,
    ],
    [
      'a policy for PUBLIC on a table outside public no API role may use',
      `create schema R_s; create table R_s.t (id int); alter table R_s.t enable row level security;
       create policy R_p on R_s.t using (true)`,
    ],
  ])('passes the check with %s', async (_, plant) => {
    await expect(runCheck(db, plant)).rejects.toThrow(/^the migration ran$/u);
  });

  it.each([
    ['the live policy returned to the API role', 'ops_live_receive', 'authenticated'],
    [
      'a carry policy moved to the receive-only role',
      'ops_carry_receive',
      'ops_astro_live_receiver',
    ],
  ])('refuses %s', async (_, policy, role) => {
    await expect(
      runCheck(db, `alter policy ${policy} on realtime.messages to ${role}`),
    ).rejects.toThrow(`${ROUTE}: ${policy} on realtime.messages, for SELECT, to ${role}`);
  });

  it('passes the check as a migrating role that is not a superuser, as hosted postgres is', async () => {
    await expect(runCheck(db, `set local session authorization R`)).rejects.toThrow(
      /^the migration ran$/u,
    );
  });

  it('passes the check on the migrated database, leaving search_path as found', async () => {
    await expect(
      db.admin.transaction(async (execute) => {
        await execute('set local search_path = public, pg_catalog');
        await execute(CHECK);
        const [row] = await execute<{ path: string }>(
          `select current_setting('search_path') as path`,
        );
        throw new Error(`the migration ran; search_path ${String(row?.path)}`);
      }),
    ).rejects.toThrow('the migration ran; search_path public, pg_catalog');
  });

  it('passes the check where no API role exists, whatever policy is outside public', async () => {
    const absent = `_absent_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const check = CHECK.replaceAll(/\b(anon|authenticated|service_role)\b/gu, `$1${absent}`);
    await expect(
      runCheck(
        db,
        `create policy R_p on realtime.messages for select to public using (true)`,
        check,
      ),
    ).rejects.toThrow(/^the migration ran$/u);
  });
});
