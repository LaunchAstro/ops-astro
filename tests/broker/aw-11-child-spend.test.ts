// SPDX-License-Identifier: AGPL-3.0-only
//
// AW-11: a child spends against its parent's envelope through the same path
// the parent does. It calls on the parent's lease, at the parent's fence,
// and the broker holds the call on the parent's reservation under the
// parent's locks, so one ceiling covers both and an exhausted envelope stops
// the child as it stops the parent. A child cannot widen by a new lease, and
// a parent that runs out ends the child's calls while its settled work stays.

import { randomUUID } from 'node:crypto';
import { expect, it as vitestIt } from 'vitest';
import { reserveModelCall } from '../../packages/core-custody/src/index.ts';
import { REPLAY_COMPOSE } from '../../packages/core-connectors/src/index.ts';
import type { Database } from '../../packages/core-records/src/tenancy/database.ts';
import { asAgent, codeOf, racer, rows } from '../runtime/schedules-harness.ts';
import { child, parentWork, updateRaw } from '../runtime/aw-11-child-world.ts';
import { delegateBody } from '../runtime/aw-11-child-commands-world.ts';
import { meetAtLock } from '../support/at-once.ts';
import { hold as holdOpen } from '../support/lock-waits.ts';
import { holdRow, instantOf, waiterOf, waitPast } from '../support/lock-wait-race.ts';
import {
  callOn,
  callsOn,
  childCaller,
  childSpend,
  noDatabase,
  useSpendWorld,
  w,
} from './aw-11-spend-world.ts';

const it = noDatabase ? vitestIt.skip : vitestIt;

useSpendWorld('aw11spend');

const agentOf = () => w.s.agent;

it("AW-11 child reserves against the parent's envelope", async () => {
  const x = await childSpend(w.s, w.helper, 2_000);
  expect(codeOf(await callOn(w.s, x.work, agentOf(), x.parentCredential))).toBe('applied');
  expect(codeOf(await callOn(w.s, x.work, w.helper.presented, x.childCredential))).toBe('applied');
  // Both calls on the parent's one reservation, settled at the replay's cost.
  const calls = await callsOn(w.s, x.work);
  expect(calls.map((call) => call.state)).toStrictEqual(['settled', 'settled']);
  const reservations = await rows<{ readonly n: string }>(
    w.s,
    `select count(distinct reservation_id)::text as n from public.model_calls where lease_id = $1`,
    [x.work.picked['leaseId']],
  );
  expect(reservations[0]?.n).toBe('1');
});

it('AW-11 envelope exhausted stops and asks', async () => {
  // 600: each call holds 500 and settles 100, so the third has no room.
  const x = await childSpend(w.s, w.helper, 600);
  expect(codeOf(await callOn(w.s, x.work, agentOf(), x.parentCredential))).toBe('applied');
  expect(codeOf(await callOn(w.s, x.work, w.helper.presented, x.childCredential))).toBe('applied');
  const stopped = await callOn(w.s, x.work, w.helper.presented, x.childCredential);
  expect(codeOf(stopped)).toBe('BUDGET_UNAVAILABLE');
  const calls = await callsOn(w.s, x.work);
  expect(calls.filter((call) => call.state === 'settled')).toHaveLength(2);
  expect(calls.some((call) => call.state === 'reserved' || call.state === 'dispatched')).toBe(
    false,
  );
});

/** `act` twice at once, each on a connection of its own, both seen waiting for the envelope. */
async function twiceAtTheEnvelope<T>(
  leaseId: unknown,
  act: (database: Database) => Promise<T>,
): Promise<readonly T[]> {
  const racers = [racer(w.s), racer(w.s)];
  const envelope = await holdOpen(w.s.db.appUrl, w.s.business, async (tx) => {
    await tx.query(
      `select 1 from public.task_envelopes e
         join public.reservations r on r.business_id = e.business_id and r.envelope_id = e.id
         join public.leases l on l.business_id = r.business_id and l.reservation_id = r.id
        where l.business_id = $1 and l.id = $2 for update of e`,
      [tx.businessId, leaseId],
    );
  });
  return await meetAtLock(
    w.s.db.admin,
    [envelope],
    'for update of e',
    racers.map((database) => async () => await act(database)),
  ).finally(async () => {
    await Promise.all(racers.map(async (database) => await database.close()));
  });
}

it('AW-11 two child reservations at once cannot together pass the envelope', async () => {
  // 600 leaves room for one 500 hold, not two; both race on the parent's locks.
  const x = await childSpend(w.s, w.helper, 600);
  const [stepRow] = await rows<{ readonly step_id: string }>(
    w.s,
    `select step_id from public.attempts where business_id = $1 and lease_id = $2`,
    [w.s.business, x.work.picked['leaseId']],
  );
  const reserve = async (database: Database) =>
    await database.withBusiness(
      w.s.business,
      async (tx) =>
        await reserveModelCall(
          tx,
          childCaller(w.helper, x.childId),
          {
            leaseId: String(x.work.picked['leaseId']),
            fence: Number(x.work.picked['fence']),
            stepId: String(stepRow?.step_id),
            operation: REPLAY_COMPOSE.key,
            fields: [{ name: 'tone', from: { recordId: x.work.taskId, key: 'title' } }],
          } as never,
          w.broker,
        ),
    );
  const results = await twiceAtTheEnvelope(x.work.picked['leaseId'], reserve);
  expect(results.map((result) => (result.ok ? 'held' : result.code)).toSorted()).toStrictEqual([
    'BUDGET_UNAVAILABLE',
    'held',
  ]);
  // #1623 R1 (B2): the loser's budget stop ends the attempt both share, so the winner's
  // 500, never sent, is released there; the loser held nothing.
  const calls = await callsOn(w.s, x.work);
  expect(calls.map((call) => [call.state, call.reserved_minor]).toSorted()).toStrictEqual([
    ['refused', '0'],
    ['released', '500'],
  ]);
});

it('AW-11 no second delegation by a new lease', async () => {
  const x = await childSpend(w.s, w.helper, 2_000);
  const before = await rows<{ readonly n: string }>(
    w.s,
    `select count(*)::text as n from public.delegations where business_id = $1 and agent_actor_id = $2`,
    [w.s.business, w.helper.actorId],
  );
  const picked = await asAgent(
    { ...w.s, agent: w.helper.presented },
    {
      command: 'task.pickup',
      operationId: randomUUID(),
      reservationId: x.work.decision['reservationId'],
      leaseSeconds: 600,
    },
    x.childCredential,
  );
  expect(codeOf(picked)).not.toBe('applied');
  const after = await rows<{ readonly n: string }>(
    w.s,
    `select count(*)::text as n from public.delegations where business_id = $1 and agent_actor_id = $2`,
    [w.s.business, w.helper.actorId],
  );
  expect(after[0]?.n).toBe(before[0]?.n);
  // The child still calls on the parent's lease; it has no lease of its own.
  expect(codeOf(await callOn(w.s, x.work, w.helper.presented, x.childCredential))).toBe('applied');
});

it('AW-11 parent expired keeps partial work', async () => {
  const x = await childSpend(w.s, w.helper, 2_000);
  expect(codeOf(await callOn(w.s, x.work, w.helper.presented, x.childCredential))).toBe('applied');
  const [parentRow] = await rows<{ readonly id: string }>(
    w.s,
    `select delegation_id as id from public.leases where business_id = $1 and id = $2`,
    [w.s.business, x.work.picked['leaseId']],
  );
  expect(await updateRaw(w.s, String(parentRow?.id), 'expires_at = now()')).toBe('updated');
  expect(codeOf(await callOn(w.s, x.work, w.helper.presented, x.childCredential))).toBe(
    'DELEGATION_EXPIRED',
  );
  // The settled call stays on the ledger; nothing new was held.
  expect((await callsOn(w.s, x.work)).map((call) => call.state)).toStrictEqual(['settled']);
});

it.each([
  ['child', 'revoked_at = now()', 'DELEGATION_NOT_LIVE'],
  ['child', 'expires_at = now()', 'DELEGATION_NOT_LIVE'],
  ['parent', 'revoked_at = now()', 'DELEGATION_REVOKED'],
] as const)(
  'a helper refuses its %s with %s and keeps only settled work',
  async (owner, change, code) => {
    const x = await childSpend(w.s, w.helper, 2_000);
    expect(codeOf(await callOn(w.s, x.work, w.helper.presented, x.childCredential))).toBe(
      'applied',
    );
    const [lease] = await rows<{ delegation_id: string }>(
      w.s,
      'select delegation_id from public.leases where business_id = $1 and id = $2',
      [w.s.business, x.work.picked['leaseId']],
    );
    expect(
      await updateRaw(w.s, owner === 'child' ? x.childId : String(lease?.delegation_id), change),
    ).toBe('updated');
    expect(codeOf(await callOn(w.s, x.work, w.helper.presented, x.childCredential))).toBe(code);
    expect((await callsOn(w.s, x.work)).map((call) => call.state)).toStrictEqual(['settled']);
  },
);

it('a helper cannot renew its parent lease', async () => {
  const x = await childSpend(w.s, w.helper, 2_000);
  const result = await asAgent(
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
  expect(codeOf(result)).toBe('LEASE_NOT_OWNED');
  expect(await callsOn(w.s, x.work)).toStrictEqual([]);
});

it('a helper cannot end its parent run or delegate another helper', async () => {
  const { work, parent } = await parentWork(w.s);
  const taskChild = await child(w.s, parent, w.helper, { actions: ['read', 'write'] });
  const runChild = await child(w.s, parent, w.helper, { collections: ['run'], actions: ['write'] });
  const on = { ...w.s, agent: w.helper.presented };
  expect(
    codeOf(
      await asAgent(
        on,
        {
          command: 'run.end',
          operationId: randomUUID(),
          leaseId: work.picked['leaseId'],
          fence: work.picked['fence'],
          endCode: 'TOOL_REFUSED',
        },
        taskChild.credential,
      ),
    ),
  ).toBe('LEASE_NOT_OWNED');
  expect(codeOf(await asAgent(on, delegateBody(work, w.helper), runChild.credential))).toBe(
    'LEASE_NOT_OWNED',
  );
  expect(await callsOn(w.s, work)).toStrictEqual([]);
});

it('a helper model call refuses a different fence without holding spend', async () => {
  const x = await childSpend(w.s, w.helper, 2_000);
  const wrong = {
    ...x.work,
    picked: { ...x.work.picked, fence: Number(x.work.picked['fence']) + 1 },
  };
  expect(codeOf(await callOn(w.s, wrong, w.helper.presented, x.childCredential))).toBe(
    'LEASE_NOT_OWNED',
  );
  expect(await callsOn(w.s, x.work)).toStrictEqual([]);
});

it('a helper model call whose parent lease expires during the final identity wait keeps no hold', async () => {
  const x = await childSpend(w.s, w.helper, 2_000);
  const deadline = await instantOf(
    w.s.db,
    "update public.leases set expires_at = clock_timestamp() + interval '3 seconds' where id = $1 returning expires_at::text as at",
    [x.work.picked['leaseId']],
  );
  const hold = await holdRow(
    w.s.db,
    'select id from public.actors where business_id = $1 and id = $2 for no key update',
    [w.s.business, w.helper.actorId],
  );
  const pending = callOn(w.s, x.work, w.helper.presented, x.childCredential);
  let result;
  try {
    await waiterOf(w.s.db, hold);
    await waitPast(w.s.db, deadline);
  } finally {
    await hold.letGo();
    result = await pending;
  }
  expect(codeOf(result)).toBe('LEASE_EXPIRED');
  expect(await callsOn(w.s, x.work)).toStrictEqual([]);
});
