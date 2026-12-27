// SPDX-License-Identifier: AGPL-3.0-only
//
// The recovery login as set-up makes it and the installed command uses it
// (#4075): its password opens the two calls and nothing else, one connection
// at a time, and a renewed one shuts the old one out. And set-up's naming:
// one active owner by a confirmed address, or nobody.

import { createHash } from 'node:crypto';
import { afterAll, expect, it as test } from 'vitest';
import postgres from 'postgres';
import { openRecovery } from '../../scripts/ops/owner-recovery-main.ts';
import {
  nameTheOwner,
  paperPassword,
  RECOVERY_LOGIN,
  renewRecoveryLogin,
} from '../../scripts/ops/owner-recovery-setup.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useEndAccessWorld } from './c58-end-access-world.ts';
import { namedOwner, setRole } from './owner-way-back-world.ts';

useEndAccessWorld();

const it = serverUrl === undefined ? test.skip : test;

afterAll(async () => {
  if (serverUrl === undefined) return;
  await harness.world.db.admin.execute(`drop owned by ${RECOVERY_LOGIN}`).catch(() => null);
  await harness.world.db.admin.execute(`drop role if exists ${RECOVERY_LOGIN}`);
});

/** This database's address with the recovery login's name and no password. */
async function made(password: string): Promise<string> {
  const { admin, name } = harness.world.db;
  await renewRecoveryLogin(admin, password);
  await admin.execute(`grant connect on database "${name}" to ${RECOVERY_LOGIN}`);
  const url = new URL(serverUrl ?? '');
  url.pathname = `/${name}`;
  url.username = RECOVERY_LOGIN;
  url.password = '';
  return url.toString();
}

it('the paper’s password opens the two calls, one connection at a time, and a renewed one shuts it out', async () => {
  await namedOwner('kim');
  const [first, second] = [paperPassword(), paperPassword()];
  const address = await made(first);
  const calls = await openRecovery(address, first);
  expect(await calls.state()).toMatchObject({ refusal: null });
  await expect(openRecovery(address, first)).rejects.toMatchObject({ code: '53300' });
  expect(await calls.ask()).toBe('asked');
  await calls.close();
  await expect(openRecovery(address, second)).rejects.toMatchObject({ code: '28P01' });
  await made(second);
  await expect(openRecovery(address, first)).rejects.toMatchObject({ code: '28P01' });
  await (await openRecovery(address, second)).close();
});

it('the login holds nothing by itself: no call and no table without taking its one role', async () => {
  const password = paperPassword();
  const sql = postgres(await made(password), { password, max: 1, onnotice: () => {} });
  try {
    for (const text of [
      'select * from ops.owner_recovery_state()',
      'select ops.ask_owner_recovery()',
      'select 1 from public.people',
      'select 1 from ops.owner_recovery',
      'set role ops_astro_app',
      'create table public.x (n int)',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one try at a time
      await expect(sql.unsafe(text), text).rejects.toMatchObject({ code: '42501' });
    }
  } finally {
    await sql.end();
  }
});

it('set-up names one active owner by a confirmed address, and nobody else', async () => {
  const { person } = await namedOwner('lea');
  const { admin } = harness.world.db;
  await admin.execute('delete from ops.owner_recovery');
  const address = 'lea-way-back@example.test';
  await admin.execute(
    `insert into public.person_identifiers (business_id, id, person_id, kind, value,
       observed_value, source_system, review_state)
     values ($1, gen_random_uuid(), $2, 'email', $3, $3, 'entered_by_hand', 'confirmed')`,
    [harness.world.alpha, person.personId, address],
  );
  const named = async () =>
    await admin.execute<{ person_id: string }>('select person_id from ops.owner_recovery');
  await setRole(person.personId, 'admin');
  expect(await nameTheOwner(admin, address)).toHaveProperty('refused');
  expect(await named()).toEqual([]);
  await setRole(person.personId, 'owner');
  const retired = async (now: boolean) => {
    await admin.execute(
      `update public.person_identifiers set retired_at = case when $2 then now() end,
         retired_by_actor_id = case when $2 then $3::uuid end where value = $1`,
      [address, now, person.actorId],
    );
  };
  await retired(true);
  expect(await nameTheOwner(admin, address)).toHaveProperty('refused');
  await retired(false);
  expect(await nameTheOwner(admin, 'nobody@example.test')).toHaveProperty('refused');
  expect(await nameTheOwner(admin, address.toUpperCase())).toEqual({
    subjectDigest: createHash('sha256').update(person.presented.subject).digest('hex'),
  });
  expect(await named()).toEqual([{ person_id: person.personId }]);
});
