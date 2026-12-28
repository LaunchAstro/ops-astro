// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: #2708: the live links migration on a cluster that already holds its role: a membership of ops_astro_link_path an earlier hand granted is taken back, and a migrator that is no superuser runs it to its end and is left unable to act as the role
/* eslint-disable max-lines-per-function -- two cases over one database, in order */
//
// The live links migration (20261210013841) on its own, against the two
// things a cluster can already hold, since the role it makes is the
// cluster's. A role some earlier hand made a member of `ops_astro_link_path`
// would read `record_links` through it, so the migration takes every such
// membership back. And a hosted project migrates as a login that is no
// superuser and holds the role only to administer it: the migration still
// runs to its end, leaves the view and both functions with the link path, and
// leaves the migrator's own membership as it found it, unable to act as the
// role. Each case runs the one migration over the table and function it
// needs, in a transaction that is rolled back, roles included.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createEmptyDatabase,
  databaseUrlFromEnvironment,
  type EmptyDatabase,
} from '../support/fresh-database.ts';
import { readMigrations } from '../../packages/core-records/src/tenancy/migrate.ts';
import type { AdminConnection } from '../../packages/core-records/src/tenancy/database.ts';

const serverUrl = databaseUrlFromEnvironment();
const OWNER = 'ops_astro_link_path';
const ROLLED_BACK = 'rolled back';

type Execute = AdminConnection['execute'];

const live = readMigrations('migrations').find((each) =>
  each.version.startsWith('20261210013841_'),
);

/** What the migration needs that earlier migrations made: the function it grants and the table. */
const BEFORE = [
  `do $$ begin create role ${OWNER} nologin; exception when duplicate_object then null; end $$`,
  'create function public.app_business_id() returns uuid language sql as $$ select null::uuid $$',
  `create table public.record_links (business_id uuid, id uuid, link_type text,
     from_record_id uuid, to_record_id uuid, created_at timestamptz, role text,
     started_at timestamptz, ended_at timestamptz, ended_by_actor_id uuid, is_main boolean)`,
];

let db: EmptyDatabase;

/** Runs `before`, the migration and `after` in one transaction, then rolls it all back. */
async function migrated<T>(
  before: (execute: Execute) => Promise<void>,
  after: (execute: Execute) => Promise<T>,
): Promise<T> {
  let seen: T | undefined;
  await expect(
    db.admin.transaction(async (execute) => {
      await before(execute);
      for (const statement of live?.statements ?? []) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await execute(statement).catch((error: unknown) => {
          throw new Error(`${String(error)} at: ${statement.slice(0, 80)}`);
        });
      }
      seen = await after(execute);
      throw new Error(ROLLED_BACK);
    }),
  ).rejects.toThrow(ROLLED_BACK);
  return seen as T;
}

beforeAll(async () => {
  if (serverUrl === undefined) return;
  db = await createEmptyDatabase({ part: 'llmig' });
}, 60_000);

afterAll(async () => {
  await db?.drop();
});

describe.skipIf(serverUrl === undefined)('the live links migration on a cluster', () => {
  it('is on disk', () => {
    expect(live?.statements.length).toBeGreaterThan(0);
  });

  it('takes back a membership of the link path some earlier hand granted', async () => {
    const planted = `planted_link_member_${randomUUID().slice(0, 8)}`;
    const member = await migrated(
      async (execute) => {
        for (const statement of BEFORE) {
          // oxlint-disable-next-line no-await-in-loop -- in order
          await execute(statement);
        }
        await execute(`create role ${planted} nologin`);
        await execute(`grant ${OWNER} to ${planted}`);
      },
      async (execute) =>
        await execute<{ readonly member: boolean }>(
          `select pg_has_role($1, '${OWNER}', 'member') as member`,
          [planted],
        ),
    );
    expect(member).toEqual([{ member: false }]);
  });

  it('runs to its end as a migrator that is no superuser, and leaves it unable to act as the role', async () => {
    const migrator = `planted_migrator_${randomUUID().slice(0, 8)}`;
    const after = await migrated(
      async (execute) => {
        await execute(BEFORE[0] ?? '');
        await execute(`create role ${migrator} nologin createrole nosuperuser nobypassrls`);
        await execute(`alter schema public owner to ${migrator}`);
        await execute(`grant ${OWNER} to ${migrator} with admin true, set false, inherit false`);
        // A separate owner, as with the hosted sign-in lookup, grants the migrator nothing.
        await execute(
          'create function public.private_lookup(text) returns boolean language sql as $$ select false $$',
        );
        await execute('revoke all on function public.private_lookup(text) from public');
        await execute(`set local role ${migrator}`);
        for (const statement of BEFORE.slice(1)) {
          // oxlint-disable-next-line no-await-in-loop -- in order
          await execute(statement);
        }
        await execute(
          'create function public."old link helper"(text) returns boolean language sql as $$ select false $$',
        );
        await execute('revoke all on function public."old link helper"(text) from public');
        await execute(`grant execute on function public."old link helper"(text) to ${OWNER}`);
      },
      async (execute) => {
        await execute('reset role');
        expect(
          await execute<{ readonly allowed: boolean }>(
            `select has_function_privilege('${OWNER}', 'public."old link helper"(text)', 'execute') as allowed
           union all select has_function_privilege($1, 'public.private_lookup(text)', 'execute')`,
            [migrator],
          ),
        ).toEqual([{ allowed: false }, { allowed: false }]);
        return await execute<{ readonly what: string; readonly owner: string }>(
          `select 'view' as what, pg_get_userbyid(c.relowner) as owner from pg_class c
            where c.oid = 'public.live_record_links'::regclass
           union all
           select p.proname::text, pg_get_userbyid(p.proowner) from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('contact_link_history', 'delete_record_links', 'end_contact_link')
           union all
           select 'migrator ' || (m.admin_option and not m.set_option and not m.inherit_option)::text,
                  pg_get_userbyid(m.roleid)
             from pg_auth_members m
            where m.member = $1::regrole and m.roleid = '${OWNER}'::regrole
           order by 1`,
          [migrator],
        );
      },
    );
    expect(after).toEqual([
      { what: 'contact_link_history', owner: OWNER },
      { what: 'delete_record_links', owner: OWNER },
      { what: 'end_contact_link', owner: OWNER },
      { what: 'migrator true', owner: OWNER },
      { what: 'view', owner: OWNER },
    ]);
  });

  it('refuses a function grant the migrator cannot revoke', async () => {
    const migrator = `planted_migrator_${randomUUID().slice(0, 8)}`;
    await expect(
      db.admin.transaction(async (execute) => {
        await execute(BEFORE[0] ?? '');
        await execute(`create role ${migrator} nologin createrole nosuperuser nobypassrls`);
        await execute(`alter schema public owner to ${migrator}`);
        await execute(`grant ${OWNER} to ${migrator} with admin true, set false, inherit false`);
        await execute(
          'create function public.private_lookup(text) returns boolean language sql as $$ select false $$',
        );
        await execute('revoke all on function public.private_lookup(text) from public');
        await execute(
          `grant execute on function public.private_lookup(text) to ${OWNER}, ${migrator}`,
        );
        await execute(`set local role ${migrator}`);
        for (const statement of BEFORE.slice(1)) {
          // oxlint-disable-next-line no-await-in-loop -- in order
          await execute(statement);
        }
        for (const statement of live?.statements ?? []) {
          // oxlint-disable-next-line no-await-in-loop -- in order
          await execute(statement);
        }
        throw new Error('migration accepted an unrevokeable grant');
      }),
    ).rejects.toThrow('ops_astro_link_path still holds a function privilege');
  });
});
