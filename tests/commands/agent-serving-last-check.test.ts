// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: Every serving lease row rechecks its lease after either identity wait; expiry rolls back the handler's writes and never records an applied result.
/* oxlint-disable no-loop-func -- each case closes over its own immutable call and identity hold */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { holdRow, instantOf, waiterOf, waitPast } from '../support/lock-wait-race.ts';
import {
  agentWorld,
  codeOf,
  type AgentWorld,
  type Decider,
  type PickedUp,
} from './agent-fixture.ts';
import { idOf } from './docs-agent-support.ts';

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

/** Dispatch needs an approved effect step; the other calls use the initial compose lease. */
async function dispatchPickup(person: Decider, picked: PickedUp): Promise<PickedUp> {
  const handed = await world.asAgent(
    {
      command: 'task.handback',
      operationId: randomUUID(),
      leaseId: picked.detail['leaseId'],
      fence: picked.detail['fence'],
      outcome: 'completed',
      successor: {
        purpose: `effect_${randomUUID().slice(0, 8)}`,
        maximumMinor: 3000,
        currency: 'AUD',
        payload: { change: 'reviewed team comment' },
        step: { kind: 'synthetic_comment', payload: {} },
      },
    },
    picked.credential,
  );
  if (!('detail' in handed)) throw new Error(`handback refused ${codeOf(handed)}`);
  const approval = await world.asPerson(person, {
    command: 'task.decide',
    operationId: randomUUID(),
    gateId: handed.detail['successorGateId'],
    versionId: handed.detail['successorVersionId'],
    decision: 'approve',
    note: 'launch the reviewed comment',
  });
  const effect = await world.asAgent({
    command: 'task.pickup',
    operationId: randomUUID(),
    reservationId: idOf(approval, 'reservationId'),
  });
  if (!('detail' in effect)) throw new Error(`effect pickup refused ${codeOf(effect)}`);
  return {
    ...picked,
    detail: { ...effect.detail },
    credential: String(effect.detail['credential']),
  };
}

/** Approve a fresh reservation without issuing its pickup yet. */
async function reservationFor(person: Decider): Promise<string> {
  const created = await world.asPerson(person, {
    command: 'task.create',
    operationId: randomUUID(),
    fields: { title: 'pickup authority wait' },
  });
  if (!('recordId' in created) || created.recordId === null) {
    throw new Error(`task refused ${codeOf(created)}`);
  }
  const taskId = created.recordId;
  const [task] = await world.db.admin.execute<{ revision: number }>(
    'select revision from public.records where business_id = $1 and id = $2',
    [world.business, taskId],
  );
  const proposed = await world.asPerson(person, {
    command: 'task.propose',
    operationId: randomUUID(),
    recordId: taskId,
    expectedRevision: Number(task?.revision),
    purpose: `pickup_${randomUUID().slice(0, 8)}`,
    maximumMinor: 3000,
    currency: 'AUD',
    payload: { instruction: 'draft a reply' },
    step: { kind: 'compose', payload: {} },
  });
  if (!('detail' in proposed)) throw new Error(`proposal refused ${codeOf(proposed)}`);
  const approved = await world.asPerson(person, {
    command: 'task.decide',
    operationId: randomUUID(),
    gateId: proposed.detail['gateId'],
    versionId: proposed.detail['versionId'],
    decision: 'approve',
    note: 'approved for pickup',
  });
  return idOf(approved, 'reservationId');
}

for (const held of HOLDS) {
  for (const call of CALLS) {
    it.skipIf(serverUrl === undefined)(
      `${call.command} whose lease expires during its ${held.name} wait rolls its work back`,
      async () => {
        const person = await world.decider(`${call.command} ${held.name}`);
        let picked = await world.pickUp(person, `${call.command} ${held.name}`);
        if (call.command === 'task.dispatch') picked = await dispatchPickup(person, picked);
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
          // A heartbeat keeps the later lease expiry and moves its delegation to that clock.
          await waitPast(world.db, deadline);
        } finally {
          await hold.letGo();
          answer = await pending;
        }
        expect(codeOf(answer)).toBe(
          call.command === 'task.heartbeat' ? 'DELEGATION_NOT_LIVE' : 'LEASE_EXPIRED',
        );
        expect(await state()).toEqual(before);
        expect(await world.auditFor(operationId)).not.toContainEqual({
          outcome: 'applied',
          code: null,
        });
      },
      30_000,
    );
  }
}

for (const expires of ['lease', 'grant'] as const) {
  it.skipIf(serverUrl === undefined)(
    `pickup whose new ${expires} expires in the login wait hands over nothing and rolls back`,
    async () => {
      const person = await world.decider(`pickup ${expires}`);
      const reservationId = await reservationFor(person);
      const before = await state();
      const deadline = await instantOf(
        world.db,
        expires === 'grant'
          ? "update public.grants set expires_at = clock_timestamp() + interval '2 seconds' where id = $1 returning expires_at::text as at"
          : "select (clock_timestamp() + interval '2 seconds')::text as at",
        expires === 'grant' ? [person.grants.write] : [],
      );
      const hold = await holdRow(world.db, HOLDS[1].sql, [world.business, world.agentActorId]);
      const operationId = randomUUID();
      const pending = world.asAgent({
        command: 'task.pickup',
        operationId,
        reservationId,
        ...(expires === 'lease' ? { leaseSeconds: 1 } : {}),
      });
      let answer;
      try {
        await waiterOf(world.db, hold);
        await waitPast(world.db, deadline);
      } finally {
        await hold.letGo();
        answer = await pending;
      }
      expect(codeOf(answer)).toBe(
        expires === 'lease' ? 'DELEGATION_NOT_LIVE' : 'DELEGATION_NARROWED',
      );
      expect(await state()).toEqual(before);
      expect(await world.auditFor(operationId)).not.toContainEqual({
        outcome: 'applied',
        code: null,
      });
    },
    30_000,
  );
}
