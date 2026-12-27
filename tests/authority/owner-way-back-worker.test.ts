// SPDX-License-Identifier: AGPL-3.0-only
//
// What the endings worker asks again of a request for the named owner's way
// back (#4075), what a worker killed half way leaves, and whether the owner
// is told that a mail will come.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as test } from 'vitest';
import { recoverNamedOwner } from '../../apps/endings/owner-recovery.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { serverUrl } from '../acceptance/world.ts';
import { harness, useEndAccessWorld } from './c58-end-access-world.ts';
import { served } from './c59-factor-reset-world.ts';
import {
  ask,
  factorStatus,
  mailSaid,
  namedOwner,
  nameOwner,
  query,
  state,
} from './owner-way-back-world.ts';

useEndAccessWorld();

let wide: Database;
beforeAll(() => {
  if (serverUrl !== undefined)
    wide = connect(harness.world.db.appUrl, { source: 'runtime', max: 4 });
});
afterAll(async () => {
  await wide?.close();
});

const pass = async (): Promise<number> => await recoverNamedOwner(harness.world.db.admin, wide);
/** Mail delivery as the installation has it: its mode, and whom it is released to. */
const control = async (mode: string, classes: string): Promise<void> => {
  await query(
    `update ops.mail_control set mode = $1, release_classes = $2::text[],
       release_evidence = 'made-up test' where singleton`,
    [mode, classes],
  );
};

const it = serverUrl === undefined ? test.skip : test;

it('a request is not carried out for one no longer named, and closes nothing for the owner named since', async () => {
  const before = await namedOwner('kay');
  const since = await namedOwner('lou');
  await nameOwner(before.person.personId, before.person.presented.subject);
  expect(await ask()).toBe('asked');
  await nameOwner(since.person.personId, since.person.presented.subject);
  expect(await pass()).toBe(0);
  expect(await factorStatus(before)).toBe('verified');
  expect(await ask()).toBe('asked');
  expect(await pass()).toBe(1);
  expect(await factorStatus(before)).toBe('verified');
  expect(await factorStatus(since)).toBe('removed');
});

it('a worker killed before its commit leaves nothing done, and the next pass does it', async () => {
  const owner = await namedOwner('mia');
  expect(await ask()).toBe('asked');
  const killed: Database = {
    ...wide,
    withBusiness: async (business, work, options) =>
      await wide.withBusiness(
        business,
        async (tx) => {
          await work(tx);
          throw new Error('killed before the commit');
        },
        options,
      ),
  };
  await expect(recoverNamedOwner(harness.world.db.admin, killed)).rejects.toThrow('killed');
  expect(await state()).toEqual(['already-asked', 'asked']);
  expect(await factorStatus(owner)).toBe('verified');
  expect((await served(owner.token)).status).toBe(200);
  expect(await pass()).toBe(1);
  expect(await factorStatus(owner)).toBe('removed');
});

it('it says whether a mail will come: with delivery to staff live, a worker and an address in use', async () => {
  const owner = await namedOwner('ned');
  const { alpha } = harness.world;
  const worker = randomUUID();
  await query(
    "insert into public.actors (business_id, id, kind, active) values ($1, $2, 'worker', true)",
    [alpha, worker],
  );
  try {
    await control('live', '{staff}');
    expect(await mailSaid()).toBe('no-address');
    await query(
      `insert into public.person_identifiers (business_id, id, person_id, kind, value,
         observed_value, source_system, review_state)
       values ($1, gen_random_uuid(), $2, 'email', $3, $3, 'entered_by_hand', 'confirmed')`,
      [alpha, owner.person.personId, 'ned-way-back@example.test'],
    );
    expect(await mailSaid()).toBe('on');
    await control('live', '{client}');
    expect(await mailSaid()).toBe('off');
    await control('off', '{staff}');
    expect(await mailSaid()).toBe('off');
    await control('live', '{staff}');
    await query(
      `update public.person_identifiers set retired_at = now(), retired_by_actor_id = $2
        where person_id = $1`,
      [owner.person.personId, owner.person.actorId],
    );
    expect(await mailSaid()).toBe('no-address');
  } finally {
    await control('off', '{}');
    await query('update public.actors set active = false, deactivated_at = now() where id = $1', [
      worker,
    ]);
  }
});
