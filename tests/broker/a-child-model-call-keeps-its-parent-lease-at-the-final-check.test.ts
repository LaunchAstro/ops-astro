// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: A live child may spend on its parent lease at the final judgement, but cannot renew it, change its fence or spend after expiry during an identity wait.

import { randomUUID } from 'node:crypto';
import { expect, it as vitestIt } from 'vitest';
import { asAgent, codeOf } from '../runtime/schedules-harness.ts';
import { holdRow, instantOf, waiterOf, waitPast } from '../support/lock-wait-race.ts';
import { callOn, callsOn, childSpend, noDatabase, useSpendWorld, w } from './aw-11-spend-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;
useSpendWorld('child_final_lease');

it('a helper spends on its parent lease but cannot renew that lease', async () => {
  const x = await childSpend(w.s, w.helper, 2_000);
  expect(codeOf(await callOn(w.s, x.work, w.helper.presented, x.childCredential))).toBe('applied');
  const renewed = await asAgent(
    { ...w.s, agent: w.helper.presented },
    {
      command: 'task.heartbeat',
      operationId: randomUUID(),
      leaseId: x.work.picked['leaseId'],
      fence: x.work.picked['fence'],
      leaseSeconds: 600,
    },
    x.childCredential,
  );
  expect(codeOf(renewed)).toBe('LEASE_NOT_OWNED');
  expect((await callsOn(w.s, x.work)).map((call) => call.state)).toEqual(['settled']);
});

it('a helper cannot spend with a different fence', async () => {
  const x = await childSpend(w.s, w.helper, 2_000);
  const wrongFence = {
    ...x.work,
    picked: { ...x.work.picked, fence: Number(x.work.picked['fence']) + 1 },
  };
  expect(codeOf(await callOn(w.s, wrongFence, w.helper.presented, x.childCredential))).toBe(
    'LEASE_NOT_OWNED',
  );
  expect(await callsOn(w.s, x.work)).toEqual([]);
});

it('a child model call whose parent lease expires in the final identity wait holds no spend', async () => {
  const x = await childSpend(w.s, w.helper, 2_000);
  const deadline = await instantOf(
    w.s.db,
    `update public.leases set expires_at = clock_timestamp() + interval '2 seconds'
      where id = $1 returning expires_at::text as at`,
    [x.work.picked['leaseId']],
  );
  const hold = await holdRow(
    w.s.db,
    'select id from public.actors where business_id = $1 and id = $2 for no key update',
    [w.s.business, w.helper.actorId],
  );
  const pending = callOn(w.s, x.work, w.helper.presented, x.childCredential);
  let answer;
  try {
    await waiterOf(w.s.db, hold);
    await waitPast(w.s.db, deadline);
  } finally {
    await hold.letGo();
    answer = await pending;
  }
  expect(codeOf(answer)).toBe('LEASE_EXPIRED');
  expect(await callsOn(w.s, x.work)).toEqual([]);
});
