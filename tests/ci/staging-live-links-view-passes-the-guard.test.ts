// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: the made-up guard (NATHAN-GUARD-A) passes #2708's live_record_links by exact name and owner only while ops_astro_link_path is no superuser, no BYPASSRLS, no member of the database owner, holds no role and has rights on no guarded table but record_links; a write through it is judged as its writer's; any other view over a guarded table still refuses
//
// S0-1 no production data, the owner's option A for the guard (NATHAN-GUARD-A),
// beside the live links view. The guard refuses a view over a guarded table
// that runs as a role other than the app's, because such a view could write
// past the guard's judgement of the writer. `public.live_record_links` is owned
// by `ops_astro_link_path`, since the application holds nothing on
// `record_links` and a view checks its table's rights as its owner. A write
// through a view still runs as its writer, so the guard judges an app write
// through it as the app's and an owner's as the owner's. The guard passes that
// one view, by exact name and owner, only while its owner is no superuser,
// does not bypass row security, is no member of the database owner, holds no
// role, and has rights on no guarded table but `record_links`; any other view
// over a guarded table still refuses. The guard watches inserts and updates
// only, so a delete through `delete_record_links`, which runs as the link
// path, is judged exactly as the app's own delete is: not at all. An update by
// `end_contact_link`, which also runs as the link path, is judged as the link
// path's, which is neither the database owner nor a superuser.
//
// Each refusal case changes the database in one transaction that is always
// rolled back, so the next case starts from the migrated database again.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFreshDatabase, type FreshDatabase } from '../support/fresh-database.ts';
import { markMadeUp, productionSigns } from '../../scripts/ops/made-up-only.ts';
import { insertActor, insertBusiness, insertPerson } from '../identity/fixture.ts';
import { serverUrl } from './staging-no-production-data.fixture.ts';

const VIEW = 'a view over a private table runs as a role other than the app role';
/** The link path also owns two definers, so a role past row security trips that sign too. */
const DEFINER = 'a definer function runs as a role past row security';
const ROLLED_BACK = 'rolled back';
const OWNER = 'ops_astro_link_path';

/** What the guard must still refuse, each by the view sign (and the definer sign where it applies). */
const REFUSED: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  [
    'another view over a guarded table the link path owns',
    [
      'create view public.planted_links as select * from public.record_links',
      `alter view public.planted_links owner to ${OWNER}`,
    ],
    [VIEW],
  ],
  [
    'the live view handed to another role',
    [
      `do $$ begin create role planted_view_owner nologin;
     exception when duplicate_object then null; end $$`,
      'grant create on schema public to planted_view_owner',
      'alter view public.live_record_links owner to planted_view_owner',
    ],
    [VIEW],
  ],
  ['the link path made a superuser', [`alter role ${OWNER} superuser`], [VIEW, DEFINER]],
  ['the link path bypassing row security', [`alter role ${OWNER} bypassrls`], [VIEW, DEFINER]],
  [
    'the link path a member of the database owner',
    [
      `do $$ begin execute format('grant %I to ${OWNER}',
         (select pg_get_userbyid(datdba) from pg_database where datname = current_database()));
       end $$`,
    ],
    [VIEW, DEFINER],
  ],
  ['the link path holding another role', [`grant ops_astro_app to ${OWNER}`], [VIEW]],
  [
    'the link path reading another guarded table',
    [`grant select on public.people to ${OWNER}`],
    [VIEW],
  ],
  [
    'the link path reading a column of another guarded table',
    [`grant select (display_name) on public.people to ${OWNER}`],
    [VIEW],
  ],
];

let db: FreshDatabase;
let business: string;
let ends: readonly [string, string];
let actor: string;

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

const LINK = `insert into public.live_record_links
                (business_id, id, link_type, from_record_id, to_record_id)
              values ($1, gen_random_uuid(), 'blocks', $2, $3)`;

// One migrated database, its two records made before the mark, so the guard
// judges only what the cases write.
beforeAll(async () => {
  if (serverUrl === undefined) return;
  db = await createFreshDatabase({ part: 's01lv' });
  await db.admin.execute('create schema if not exists auth');
  await db.admin.execute('create table if not exists auth.users (id uuid, email text)');
  business = await insertBusiness(db.app, 'live-links-guard');
  const type = randomUUID();
  await db.admin.execute(
    `insert into public.record_types (business_id, id, key, name, origin)
     values ($1, $2, 'guard_case', 'Guard case', 'core')`,
    [business, type],
  );
  ends = [randomUUID(), randomUUID()];
  for (const id of ends) {
    // oxlint-disable-next-line no-await-in-loop -- two records, in order
    await db.admin.execute(
      'insert into public.records (business_id, id, record_type_id) values ($1, $2, $3)',
      [business, id, type],
    );
  }
  actor = await db.app.withBusiness(
    business,
    async (tx) => await insertActor(tx, await insertPerson(tx, 'guard case')),
  );
  await markMadeUp(db.admin, [business]);
}, 60_000);

afterAll(async () => {
  await db?.drop();
});

describe.skipIf(serverUrl === undefined)('S0-1 the live links view and the made-up guard', () => {
  it('a migrated staging with the live view passes', async () => {
    expect(await productionSigns(db.admin)).toStrictEqual([]);
  });

  it("the app's write through the view is judged as the app's, and passes", async () => {
    await db.app.withBusiness(business, async (tx) => {
      await tx.query(LINK, [tx.businessId, ends[0], ends[1]]);
    });
    expect(await productionSigns(db.admin)).toStrictEqual([]);
    await db.app.withBusiness(business, async (tx) => {
      await tx.query('select public.delete_record_links($1::uuid[])', [[ends[0]]]);
    });
    expect(await productionSigns(db.admin)).toStrictEqual([]);
  });

  it("the owner's write through the view is judged as the owner's, and refuses", async () => {
    const signs = await signsAfter([
      `select set_config('app.business_id', '${business}', true)`,
      `insert into public.live_record_links (business_id, id, link_type, from_record_id, to_record_id)
       values ('${business}', gen_random_uuid(), 'blocks', '${ends[1]}', '${ends[0]}')`,
    ]);
    expect(signs).not.toStrictEqual([]);
    expect(signs).not.toContain(VIEW);
  });

  it('the guard watches inserts and updates of record_links, never deletes', async () => {
    const [row] = await db.admin.execute<{ readonly events: string }>(
      `select (case when t.tgtype & 4 > 0 then 'insert ' else '' end)
           || (case when t.tgtype & 16 > 0 then 'update ' else '' end)
           || (case when t.tgtype & 8 > 0 then 'delete' else '' end) as events
         from pg_trigger t
        where t.tgrelid = 'public.record_links'::regclass
          and t.tgfoid = to_regprocedure('ops_astro_made_up.guard()')`,
    );
    expect(row).toEqual({ events: 'insert update ' });
  });
});

describe.skipIf(serverUrl === undefined)('S0-1 the link path writing for the app', () => {
  it('a contact link the app ends through end_contact_link, which runs as the link path, passes', async () => {
    const ended = await db.app.withBusiness(business, async (tx) => {
      const id = randomUUID();
      await tx.query(
        `insert into public.live_record_links
           (business_id, id, link_type, from_record_id, to_record_id)
         values ($1, $2, 'contact', $3, $4)`,
        [tx.businessId, id, ends[0], ends[1]],
      );
      return await tx.query<{ readonly ended: boolean }>(
        'select public.end_contact_link($1::uuid, $2::uuid) as ended',
        [id, actor],
      );
    });
    expect(ended).toEqual([{ ended: true }]);
    expect(await productionSigns(db.admin)).toStrictEqual([]);
  });
});

describe.skipIf(serverUrl === undefined)(
  'S0-1 the guard still refuses any other view over a guarded table',
  () => {
    it.each(REFUSED)('refuses %s, by name', async (_, change, signs) => {
      expect((await signsAfter(change)).toSorted()).toStrictEqual([...signs].toSorted());
    });
  },
);
