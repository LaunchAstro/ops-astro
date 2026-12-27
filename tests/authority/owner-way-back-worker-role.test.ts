// SPDX-License-Identifier: AGPL-3.0-only
//
// The endings worker's own role in the way back (#4075): its four functions
// and nothing else. The key that was placed can't be touched by any of them, a
// word is kept only for the owner named now, and no other role runs them.

import { randomUUID } from 'node:crypto';
import { expect, it as test } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useEndAccessWorld } from './c58-end-access-world.ts';
import { age, ask, namedOwner, query } from './owner-way-back-world.ts';

useEndAccessWorld();

const it = serverUrl === undefined ? test.skip : test;
const WORKER = 'ops_astro_way_back_worker';
const MARK = 'ab'.repeat(32);
const KEY_ID = 'made-up/placed';

type Execute = (text: string, values?: readonly unknown[]) => Promise<readonly unknown[]>;

/** `text` as `role`, committed. */
const as = async <T>(
  role: string,
  text: string,
  values: readonly unknown[] = [],
): Promise<readonly T[]> =>
  await harness.world.db.admin.transaction(async (execute) => {
    await execute(`set local role ${role}`);
    return (await execute(text, values)) as readonly T[];
  });

const say = async (login: string, word: string | null, keyId: string | null): Promise<boolean> =>
  (
    await as<{ kept: boolean }>(WORKER, 'select ops.way_back_say($1::uuid, $2, $3) as kept', [
      login,
      word,
      keyId,
    ])
  )[0]?.kept === true;

/** The worker's row as set-up leaves it: the placed key and no word yet. */
const placeKey = async (): Promise<void> => {
  await query('delete from ops.owner_recovery_worker');
  await query(
    'insert into ops.owner_recovery_worker (audit_key_id, audit_key_mark) values ($1, $2)',
    [KEY_ID, MARK],
  );
};
const namedLogin = async (): Promise<string> =>
  (await query<{ login_id: string }>('select login_id from ops.owner_recovery'))[0]?.login_id ?? '';
const row = async (): Promise<Record<string, unknown>> =>
  (
    await query<Record<string, unknown>>(
      `select audit_key_id, audit_key_mark, said, said_key_id, failed, login_id,
              ready_since::text as ready_since from ops.owner_recovery_worker`,
    )
  )[0] ?? {};

it('it reads the owner named now and the request that stands, and the placed key stays as it was', async () => {
  const owner = await namedOwner('noa');
  await query('delete from ops.owner_recovery_worker');
  const login = await namedLogin();
  const named = {
    business_id: harness.world.alpha,
    person_id: owner.person.personId,
    login_id: login,
  };
  // Before a key is placed: the owner, and no key.
  expect(await as(WORKER, 'select * from ops.way_back_named()')).toEqual([
    { ...named, audit_key_id: null, audit_key_mark: null },
  ]);
  // A failed try before the first word has no row to stand in.
  await as(WORKER, "select ops.way_back_failed('other')");
  expect(await row()).toEqual({});

  await placeKey();
  expect(await as(WORKER, 'select * from ops.way_back_requests()')).toEqual([]);
  expect(await ask()).toBe('asked');
  const [asked] = await query<{ id: string; factor_id: string; at: string }>(
    'select id, factor_id, asked_at::text as at from ops.owner_recovery_requests order by asked_at desc limit 1',
  );
  expect(await as(WORKER, 'select * from ops.way_back_requests()')).toEqual([
    { ...named, id: asked?.id, factor_id: asked?.factor_id, asked_at: asked?.at },
  ]);
  await age('11 minutes');
  expect(await as(WORKER, 'select * from ops.way_back_requests()')).toEqual([]);

  expect(await say(login, 'ready', KEY_ID)).toBe(true);
  await as(WORKER, "select ops.way_back_failed('database')");
  expect(await row()).toMatchObject({ said: 'ready', said_key_id: KEY_ID, failed: 'database' });
  await as(WORKER, 'select ops.way_back_failed(null)');
  expect(await row()).toMatchObject({ audit_key_id: KEY_ID, audit_key_mark: MARK, failed: null });
});

it('a word is kept only for the owner named now, in a listed word, and under a well-formed key id', async () => {
  await namedOwner('oda');
  await placeKey();
  const before = await row();
  const login = await namedLogin();
  expect(await say(randomUUID(), 'ready', KEY_ID)).toBe(false);
  expect(await say(login, 'ready', 'not a key id')).toBe(false);
  expect(await say(login, 'ready', 'x'.repeat(65))).toBe(false);
  await expect(say(login, 'all is well', KEY_ID)).rejects.toMatchObject({ code: '23514' });
  await expect(say(login, null, KEY_ID)).rejects.toMatchObject({ code: '23514' });
  await expect(as(WORKER, "select ops.way_back_failed('all is well')")).rejects.toMatchObject({
    code: '23514',
  });
  expect(await row()).toEqual(before);
  await query('delete from ops.owner_recovery');
  expect(await as(WORKER, 'select * from ops.way_back_named()')).toEqual([]);
  expect(await say(login, 'ready', KEY_ID)).toBe(false);
  expect(await row()).toEqual(before);
});

it('ready since goes on from a fresh ready under the same key, and begins again after any gap', async () => {
  await namedOwner('pia');
  await placeKey();
  const login = await namedLogin();
  const since = async (): Promise<unknown> => (await row())['ready_since'];
  await say(login, 'ready', KEY_ID);
  const first = await since();
  await say(login, 'ready', KEY_ID);
  expect(await since()).toBe(first);
  await say(login, 'ready', 'made-up/other');
  const second = await since();
  expect(second).not.toBe(first);
  await query("update ops.owner_recovery_worker set said_at = said_at - interval '6 minutes'");
  await say(login, 'ready', 'made-up/other');
  const third = await since();
  expect(third).not.toBe(second);
  await say(login, 'database', null);
  expect(await since()).toBeNull();
});

const CALLS = [
  'select * from ops.way_back_named()',
  'select * from ops.way_back_requests()',
  `select ops.way_back_say('${randomUUID()}', 'ready', null)`,
  'select ops.way_back_failed(null)',
];

it('the role holds nothing beside the four, and no other role runs them', async () => {
  for (const text of [
    'select 1 from ops.owner_recovery',
    'select 1 from ops.owner_recovery_requests',
    'select 1 from ops.owner_recovery_worker',
    'update ops.owner_recovery_worker set audit_key_mark = null',
    'select 1 from public.factor_resets',
    'select 1 from public.businesses',
    'select * from ops.owner_recovery_state()',
    'select ops.ask_owner_recovery()',
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one try at a time
    await expect(as(WORKER, text), text).rejects.toMatchObject({ code: '42501' });
  }
  for (const role of ['ops_astro_app', 'ops_astro_owner_recovery', 'ops_astro_lookup']) {
    for (const text of CALLS) {
      // oxlint-disable-next-line no-await-in-loop -- one try at a time
      await expect(as(role, text), `${role}: ${text}`).rejects.toMatchObject({ code: '42501' });
    }
  }
  const [open] = await query<{ n: number }>(
    `select count(*)::int as n from pg_proc p cross join lateral aclexplode(p.proacl) a
      where p.pronamespace = 'ops'::regnamespace and p.proname like 'way\\_back\\_%' and a.grantee = 0`,
  );
  expect(open?.n).toBe(0);
});

/** The four asked while `attributes` describes who owns them and what they read; all of it undone after. */
async function ownedBy(
  attributes: string,
  askAll: (execute: Execute) => Promise<void>,
): Promise<void> {
  const undone = new Error('undone');
  const run = harness.world.db.admin.transaction(async (execute) => {
    await execute(`create role way_back_owner nologin nosuperuser ${attributes}`);
    await execute('grant usage, create on schema ops, public to way_back_owner');
    for (const table of [
      'ops.owner_recovery',
      'ops.owner_recovery_requests',
      'ops.owner_recovery_worker',
      'public.factor_resets',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- in order, in one transaction
      await execute(`alter table ${table} owner to way_back_owner`);
    }
    for (const call of [
      'way_back_named()',
      'way_back_requests()',
      'way_back_say(uuid, text, text)',
      'way_back_failed(text)',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- in order, in one transaction
      await execute(`alter function ops.${call} owner to way_back_owner`);
    }
    await execute(`set local role ${WORKER}`);
    await askAll(execute as Execute);
    throw undone;
  });
  await expect(run).rejects.toBe(undone);
}

it('an owner of the hosted kind, no superuser but past row security, answers; one it holds is refused, not shown nothing', async () => {
  await namedOwner('quin');
  await placeKey();
  expect(await ask()).toBe('asked');
  await ownedBy('bypassrls', async (execute) => {
    expect(await execute('select * from ops.way_back_named()')).toHaveLength(1);
    expect(await execute('select * from ops.way_back_requests()')).toHaveLength(1);
  });
  await ownedBy('nobypassrls', async (execute) => {
    await expect(execute('select * from ops.way_back_named()')).rejects.toMatchObject({
      code: '42501',
    });
  });
});
