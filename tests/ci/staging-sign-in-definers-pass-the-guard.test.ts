// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: the made-up guard (NATHAN-GUARD-A) passes #2717's two sign-in definers by exact name and owner only while they are STABLE SQL selects whose owner writes nothing; any other definer past row security still refuses
//
// S0-1 no production data, the owner's option A for the guard (NATHAN-GUARD-A),
// beside #2717's two sign-in definers. The guard refuses a security definer
// function whose owner reads past row security, because such a function could
// write past the guard's judgement of the writer. `ops.sign_in_businesses` and
// `public.login_address_held_elsewhere` are owned by `ops_astro_sign_in_owner`,
// which is BYPASSRLS so they can read across businesses, and they write
// nothing: each is one STABLE SQL select, and their owner holds no write on any
// table. The guard passes those two, by exact name and owner, only while that
// stays true; any other definer past row security still refuses.
//
// Each refusal case changes the database in one transaction that is always
// rolled back, so the next case starts from the migrated database again.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { markMadeUp, productionSigns } from '../../scripts/ops/made-up-only.ts';
import { serverUrl } from './staging-no-production-data.fixture.ts';

const DEFINER = 'a definer function runs as a role past row security';
const SIGN_IN_DEFINERS = [
  'ops.sign_in_businesses(text,text)',
  'public.login_address_held_elsewhere(text)',
] as const;
const ROLLED_BACK = 'rolled back';
/** What each sign-in definer is: one STABLE SQL select, a definer, writing nothing. */
const WRITES_NOTHING = { owner: 'ops_astro_sign_in_owner', shape: 'sql/s/true', writes: false };

/** Another definer, STABLE SQL, owned by the sign-in owner. */
const PLANTED_BY_OWNER = [
  'create function public.planted_by_owner() returns int language sql stable security definer as $$ select 1 $$',
  'alter function public.planted_by_owner() owner to ops_astro_sign_in_owner',
];

/** What the guard must still refuse, each by the definer sign. */
const REFUSED: readonly (readonly [string, readonly string[]])[] = [
  ['another definer the sign-in owner owns', PLANTED_BY_OWNER],
  ['the lookup made volatile', ['alter function ops.sign_in_businesses(text, text) volatile']],
  [
    'the sign-in owner granted a write on a guarded table',
    ['grant insert on public.people to ops_astro_sign_in_owner'],
  ],
  [
    'the lookup handed to another bypass-RLS role',
    [
      `do $$ begin create role planted_bypass_owner nologin bypassrls;
     exception when duplicate_object then null; end $$`,
      'grant usage, create on schema ops to planted_bypass_owner',
      'alter function ops.sign_in_businesses(text, text) owner to planted_bypass_owner',
    ],
  ],
  [
    'the sign-in owner granted a column insert on a guarded table',
    ['grant insert (display_name) on public.people to ops_astro_sign_in_owner'],
  ],
  [
    'the sign-in owner granted a column update on a guarded table',
    ['grant update (display_name) on public.people to ops_astro_sign_in_owner'],
  ],
  [
    'another definer the sign-in owner owns, with the lookup gone',
    [...PLANTED_BY_OWNER, 'drop function ops.sign_in_businesses(text, text)'],
  ],
  [
    'another definer the sign-in owner owns, with the address check gone',
    [...PLANTED_BY_OWNER, 'drop function public.login_address_held_elsewhere(text)'],
  ],
];

let db: FreshDatabase;

/** The signs after `change`, read in the same transaction, which is then rolled back. */
async function signsAfter(change: readonly string[]): Promise<string[]> {
  let signs: string[] = [];
  await expect(
    db.admin.transaction(async (execute) => {
      for (const statement of change) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await execute(statement);
      }
      signs = await productionSigns({ execute });
      throw new Error(ROLLED_BACK);
    }),
  ).rejects.toThrow(ROLLED_BACK);
  return signs;
}

// One migrated, marked database for both describes.
beforeAll(async () => {
  if (serverUrl === undefined) return;
  db = await createFreshDatabase({ part: 's01sd' });
  await db.admin.execute('create schema if not exists auth');
  await db.admin.execute('create table if not exists auth.users (id uuid, email text)');
  await markMadeUp(db.admin, []);
}, 60_000);

afterAll(async () => {
  await db?.drop();
});

describe.skipIf(serverUrl === undefined)('S0-1 the sign-in definers and the made-up guard', () => {
  it('a migrated staging with both sign-in definers passes', async () => {
    expect(await productionSigns(db.admin)).toStrictEqual([]);
  });

  it('both are one STABLE SQL select owned by the sign-in owner, with no write in their bodies', async () => {
    const rows = await db.admin.execute<{
      readonly name: string;
      readonly owner: string;
      readonly shape: string;
      readonly writes: boolean;
    }>(
      `select n.nspname || '.' || p.proname as name, pg_get_userbyid(p.proowner) as owner,
              l.lanname || '/' || p.provolatile::text || '/' || p.prosecdef::text as shape,
              p.prosrc ~* '\\m(insert|update|delete|truncate|merge|copy|call|perform|execute)\\M'
                as writes
         from pg_proc p join pg_language l on l.oid = p.prolang
         join pg_namespace n on n.oid = p.pronamespace
        where p.oid in (select to_regprocedure(unnest($1::text[])))
        order by 1`,
      [[...SIGN_IN_DEFINERS]],
    );
    expect(rows).toEqual([
      { name: 'ops.sign_in_businesses', ...WRITES_NOTHING },
      { name: 'public.login_address_held_elsewhere', ...WRITES_NOTHING },
    ]);
  });

  it('their owner holds no write on any table or column and no membership in the database owner', async () => {
    const [row] = await db.admin.execute<{ readonly writable: string[]; readonly owner: boolean }>(
      `select coalesce(array_agg(c.oid::regclass::text order by 1)
                filter (where has_table_privilege('ops_astro_sign_in_owner', c.oid,
                                                  'INSERT,UPDATE,DELETE,TRUNCATE')
                           or has_any_column_privilege('ops_astro_sign_in_owner', c.oid,
                                                       'INSERT,UPDATE')), '{}') as writable,
              pg_has_role('ops_astro_sign_in_owner',
                          (select datdba from pg_database where datname = current_database()),
                          'member') as owner
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p', 'v', 'm', 'f')
          and n.nspname not in ('pg_catalog', 'information_schema')`,
    );
    expect(row).toEqual({ writable: [], owner: false });
  });
});

describe.skipIf(serverUrl === undefined)(
  'S0-1 the guard still refuses any other definer past row security',
  () => {
    it.each(REFUSED)('refuses %s, by name', async (_, change) => {
      expect(await signsAfter(change)).toStrictEqual([DEFINER]);
    });
  },
);
