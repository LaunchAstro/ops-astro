// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: a comment holding its task and a grant revocation on that picked-up task finish in the witnessed lock order without a deadlock; the committed revocation refuses later comments
//
// A revocation holds its grant and waits on the cap. The comment can still
// take its task and reach its final delegation check, where a fixture parks
// it. Once the cap is released, the revocation waits behind that task, not
// the other way around. Releasing the delegation lets the comment commit
// first, then the revocation ends the work. No grant-first comment lock is
// assumed: the schedule observes the current final-standing boundary.

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { connect, digestOf } from '../../packages/core-records/src/index.ts';
import { holdRow, waiterOf, type Held } from '../support/lock-wait-race.ts';
import { aiWorld, type AiWorld } from './ai-assign-world.ts';
import { codeOf } from './agent-fixture.ts';
import { enrol, grantTo } from './fixture.ts';
import { serverUrl } from '../acceptance/world.ts';

let w: AiWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) w = await aiWorld('commentrevokecycle');
}, 180_000);
afterAll(async () => {
  await w?.world.drop();
});

/** The only racer parked on this fixture's row, after its wait was witnessed. */
async function blockedBackend(held: Held): Promise<number> {
  await waiterOf(w.world.db, held);
  const rows = await w.world.db.admin.execute<{ pid: number }>(
    `select pid from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'
        and $1::int = any(pg_blocking_pids(pid))`,
    [held.pid],
  );
  expect(rows).toHaveLength(1);
  return Number(rows[0]?.pid);
}

it.skipIf(serverUrl === undefined)(
  'a comment holding its task commits before a grant revoke waiting on that task, without a deadlock',
  // oxlint-disable-next-line max-lines-per-function -- both parked racers and their durable outcomes
  async () => {
    const writer = await w.world.decider(`writer_${randomUUID().slice(0, 8)}`);
    const picked = await w.world.pickUp(writer, 'comment and revoke, no cycle');
    const manager = await enrol(w.world.db.app, w.world.business, 'revoke manager');
    await w.world.db.app.withBusiness(w.world.business, async (tx) => {
      for (const action of ['manage', 'read', 'write', 'comment'] as const) {
        // oxlint-disable-next-line no-await-in-loop -- fixture grants on one connection
        await grantTo(tx, manager, action);
      }
    });
    const cap = await holdRow(w.world.db, 'select id from public.budget_caps for update', []);
    const delegation = await holdRow(
      w.world.db,
      'select id from public.delegations where credential_hash = $1 for update',
      [digestOf(picked.credential)],
    );
    const revoker = connect(w.world.db.appUrl);
    let revoking: ReturnType<typeof executeCommand> | undefined;
    let commenting: ReturnType<typeof w.world.asAgent> | undefined;
    try {
      revoking = executeCommand(revoker, w.world.business, manager.presented, 'api', {
        command: 'grant.revoke',
        operationId: randomUUID(),
        grantId: writer.grants.write,
      });
      const revokerPid = await blockedBackend(cap);
      commenting = w.world.asAgent(
        {
          command: 'task.comment',
          operationId: randomUUID(),
          recordId: picked.taskId,
          body: 'a comment before its write grant revoke commits',
          audience: 'internal',
        },
        picked.credential,
      );
      const commentPid = await blockedBackend(delegation);
      await cap.letGo();
      await waiterOf(w.world.db, { pid: commentPid, letGo: () => Promise.resolve() });
      const [order] = await w.world.db.admin.execute<{ revoke_waits: boolean; cycle: boolean }>(
        `select $2::int = any(pg_blocking_pids($1)) as revoke_waits,
                ($2::int = any(pg_blocking_pids($1))
                  and $1::int = any(pg_blocking_pids($2))) as cycle`,
        [revokerPid, commentPid],
      );
      expect(order).toEqual({ revoke_waits: true, cycle: false });
    } finally {
      await delegation.letGo();
      await cap.letGo();
      await Promise.allSettled([revoking, commenting]);
      await revoker.close();
    }
    expect({
      comment: codeOf(await commenting),
      revoke: codeOf(await revoking),
      comments: await w.world.commentsOn(picked.taskId),
    }).toEqual({ comment: 'not-a-refusal', revoke: 'not-a-refusal', comments: 1 });
    const after = await w.world.asAgent(
      {
        command: 'task.comment',
        operationId: randomUUID(),
        recordId: picked.taskId,
        body: 'a comment after its work authority ended',
        audience: 'internal',
      },
      picked.credential,
    );
    expect(codeOf(after)).toBe('DELEGATION_NARROWED');
    expect(await w.world.commentsOn(picked.taskId)).toBe(1);
  },
  60_000,
);
