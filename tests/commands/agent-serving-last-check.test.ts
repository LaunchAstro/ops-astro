// SPDX-License-Identifier: AGPL-3.0-only
/* oxlint-disable no-loop-func -- each case closes over its own immutable call and identity hold */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { holdRow, instantOf, waiterOf, waitPast } from '../support/lock-wait-race.ts';
import { agentWorld, codeOf, type AgentWorld } from './agent-fixture.ts';

const serverUrl = databaseUrlFromEnvironment();
let world: AgentWorld;
beforeAll(async () => {
  if (serverUrl !== undefined) world = await agentWorld('judged_last', 'judged-last');
}, 180_000);
afterAll(async () => {
  await world?.drop();
});

const CALLS = [
  { command: 'task.check', fields: { name: 'verified', outcome: 'passed' } },
  { command: 'task.dispatch', fields: {} },
  { command: 'task.heartbeat', fields: { leaseSeconds: 1 } },
  { command: 'task.handback', fields: { outcome: 'completed' } },
] as const;
const HOLDS = [
  {
    name: 'actor',
    sql: 'select id from public.actors where business_id = $1 and id = $2 for no key update',
    statement: 'from public.actors where',
  },
  {
    name: 'login',
    sql: 'select actor_id from public.actor_logins where business_id = $1 and actor_id = $2 for no key update',
    statement: 'from public.actor_logins',
  },
] as const;

/** The runtime rows before and after, read on a separate connection from the waiting call. */
async function state() {
  return await world.db.admin.execute(
    `select
       (select count(*)::int from public.run_checks where business_id = $1) as checks,
       (select count(*)::int from public.handback_reports where business_id = $1) as reports,
       (select count(*)::int from public.attempts where business_id = $1 and dispatch_marker) as dispatched,
       (select count(*)::int from public.leases where business_id = $1 and state = 'live') as live`,
    [world.business],
  );
}

describe.skipIf(serverUrl === undefined)('serving lease rows after the identity waits', () => {
  for (const held of HOLDS) {
    for (const call of CALLS) {
      it(`${call.command} whose lease expires during its ${held.name} wait rolls its work back`, async () => {
        const person = await world.decider(`${call.command} ${held.name}`);
        const picked = await world.pickUp(person, `${call.command} ${held.name}`);
        const leaseId = String(picked.detail['leaseId']);
        const before = await state();
        const deadline = await instantOf(
          world.db,
          "update public.leases set expires_at = clock_timestamp() + interval '2 seconds' where id = $1 returning expires_at::text as at",
          [leaseId],
        );
        const hold = await holdRow(world.db, held.sql, [world.business, world.agentActorId]);
        const operationId = randomUUID();
        const pending = world.asAgent(
          {
            command: call.command,
            operationId,
            leaseId,
            fence: picked.detail['fence'],
            ...call.fields,
          },
          picked.credential,
        );
        let answer;
        try {
          await waiterOf(world.db, hold);
          const [waiter] = await world.db.admin.execute<{ query: string }>(
            'select query from pg_stat_activity where datname = current_database() and $1::int = any(pg_blocking_pids(pid))',
            [hold.pid],
          );
          expect(waiter?.query).toContain(held.statement);
          expect(waiter?.query).toContain('for share');
          // A heartbeat wrote a new expiry inside the uncommitted call; its one-second renewal
          // is shorter than this original deadline, so both have passed when the hold is freed.
          await waitPast(world.db, deadline);
        } finally {
          await hold.letGo();
          answer = await pending;
        }
        expect(codeOf(answer)).toBe('LEASE_EXPIRED');
        expect(await state()).toEqual(before);
        expect(await world.auditFor(operationId)).not.toContainEqual({
          outcome: 'applied',
          code: null,
        });
      }, 30_000);
    }
  }
});
