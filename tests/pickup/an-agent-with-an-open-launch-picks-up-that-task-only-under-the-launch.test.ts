// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: #2193: an agent with an open launch on a task is refused that task's work without the launch's credential, writes nothing, and holds nothing the launch's revoke does not end; a launch committed while the pickup waits is seen; a revoked launch, once ended, still refuses until a person launches or approves again
//
// #2193: while an agent has an open launch on a task, it picks up that task's
// work only under the launch, whose revoke ends what the pickup minted. A
// pickup sent with no delegation credential is refused and writes nothing; one
// under the launch's credential, or on a task with no launch, is answered as
// before. The check is made under the pickup's own locks, so a launch that
// commits while the pickup waits is seen. A launch the owner revoked still
// stands in the way once it has ended, until a person launches the agent on
// the task or approves its work again.

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { launchRun } from '../../packages/core-records/src/authority/launches.ts';
import { SYNTHETIC_STEP } from '../../apps/worker/worker.ts';
import type { Answer } from '../api/fixture.ts';
import { applied, ownerLaunchWorld, type OwnerLaunchWorld } from '../api/owner-launch-world.ts';
import { grantTo } from '../commands/fixture.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';

const serverUrl = databaseUrlFromEnvironment();

// One agent holds one live delegation per purpose, refused by the same code, so the reason is read too.
const REFUSED = [409, 'DELEGATION_ALREADY_LIVE', 'an open launch on this task'];
const STOPPED = [403, 'DELEGATION_REVOKED', 'launch on this task was revoked'];
const REASON = /an open launch on this task|launch on this task was revoked/u;
const said = ({ status, body }: Answer): unknown[] =>
  body['refused'] === true
    ? [status, body['code'], REASON.exec(JSON.stringify(body['fixes']))?.[0]]
    : [status];

let w: OwnerLaunchWorld;

const pickup = async (reservationId: unknown, credential?: string): Promise<Answer> =>
  await w.asAgent('task.pickup', { operationId: randomUUID(), reservationId }, credential);

/** The launch on `taskId`, its state and its delegation. */
async function launchOn(
  taskId: string,
): Promise<{ id: string; state: string; delegation: string }> {
  const [launch] = await w.fixture.db.admin.execute<{
    id: string;
    state: string;
    delegation: string;
  }>(
    `select id::text as id, state, delegation_id::text as delegation
       from public.task_launches where business_id = $1 and task_id = $2`,
    [w.fixture.business, taskId],
  );
  if (launch === undefined) throw new Error('no launch on the task');
  return launch;
}

const revoke = async (delegationId: string): Promise<void> => {
  applied(await w.as('delegation.revoke', { operationId: randomUUID(), delegationId }));
};

/**
 * What the agent holds after a pickup with no credential, and whether it can
 * still change the task once the owner has revoked the launch.
 */
async function withNoCredential(taskId: string, reservationId: unknown) {
  const answer = await pickup(reservationId);
  await revoke((await launchOn(taskId)).delegation);
  if (answer.status !== 200) return { pickup: said(answer), updateAfterTheRevoke: 'nothing held' };
  const updated = await w.asAgent(
    'task.update',
    {
      operationId: randomUUID(),
      recordId: taskId,
      expectedRevision: await w.revisionOf(taskId),
      fields: { title: 'changed after the owner revoked the launch' },
    },
    String(applied(answer)['credential']),
  );
  return { pickup: said(answer), updateAfterTheRevoke: said(updated) };
}

/** The owner's launch of his plan, revoked, then ended by the agent's own take of it. */
async function revokedAndEnded(taskId: string): Promise<void> {
  await w.takenLaunch(taskId);
  const launch = await launchOn(taskId);
  await revoke(launch.delegation);
  const taken = applied(
    await w.asAgent('task.take_launch', { operationId: randomUUID(), launchId: launch.id }),
  );
  expect(taken).toMatchObject({ launchId: launch.id, state: 'ended', cause: 'revoked' });
}

const handTo = async (taskId: string, agent: string | null): Promise<void> => {
  applied(
    await w.as('task.assign', {
      operationId: randomUUID(),
      recordId: taskId,
      expectedRevision: await w.revisionOf(taskId),
      fields: { agent },
    }),
  );
};

/**
 * The owner's next version of his plan on `taskId`, approved: the reservation
 * it holds. Taken back from his agent first and handed to it after, as his
 * first plan was: he may not decide the gate of a task his agent holds.
 */
async function approvedAgain(taskId: string): Promise<unknown> {
  await handTo(taskId, null);
  const [lineage] = await w.fixture.db.admin.execute<{ id: string }>(
    `select id::text as id from public.proposal_lineages where business_id = $1 and task_id = $2`,
    [w.fixture.business, taskId],
  );
  const proposed = applied(
    await w.as('task.propose', {
      operationId: randomUUID(),
      recordId: taskId,
      expectedRevision: await w.revisionOf(taskId),
      lineageId: lineage?.id,
      purpose: SYNTHETIC_STEP.kind,
      maximumMinor: 2_500,
      currency: 'AUD',
      payload: {},
      step: SYNTHETIC_STEP,
    }),
  );
  applied(
    await w.as('task.decide', {
      operationId: randomUUID(),
      gateId: proposed['gateId'],
      versionId: proposed['versionId'],
      decision: 'approve',
      note: 'go ahead again',
    }),
  );
  await handTo(taskId, w.fixture.agentActorId);
  return await w.reservationOn(taskId);
}

const served = describe.skipIf(serverUrl === undefined);

// A world each: the agent's one delegation per purpose would carry from case to case.
beforeEach(async () => {
  if (serverUrl === undefined) return;
  w = await ownerLaunchWorld('p2193');
  await w.fixture.db.app.withBusiness(w.fixture.business, async (tx) => {
    await grantTo(tx, w.fixture.member, 'manage');
    await grantTo(tx, w.fixture.member, 'manage', undefined, false, 'access');
  });
}, 180_000);

afterEach(async () => {
  if (serverUrl !== undefined) await w.fixture.drop();
});

served('a pickup with no credential on a task with an open launch', () => {
  it('is refused with no credential, so nothing outlives the owner’s revoke of the launch', async () => {
    const taskId = await w.ownersPlan(`Launched ${randomUUID()}`);
    await w.takenLaunch(taskId);
    const reservationId = await w.reservationOn(taskId);
    expect(reservationId).toBeTypeOf('string');
    expect(await withNoCredential(taskId, reservationId)).toStrictEqual({
      pickup: REFUSED,
      updateAfterTheRevoke: 'nothing held',
    });
  });

  it('writes nothing when it is refused, and leaves the work queued for the launch, which claims it', async () => {
    const taskId = await w.ownersPlan(`Queued ${randomUUID()}`);
    const credential = await w.takenLaunch(taskId);
    const reservationId = await w.reservationOn(taskId);
    const before = await w.footprint();
    expect(said(await pickup(reservationId))).toStrictEqual(REFUSED);
    expect(await w.footprint()).toStrictEqual(before);
    expect(await w.reservationOn(taskId)).toBe(reservationId);
    const picked = applied(await pickup(reservationId, credential));
    const [child] = await w.fixture.db.admin.execute<{ parent: string | null }>(
      'select parent_delegation_id::text as parent from public.delegations where id = $1',
      [picked['delegationId']],
    );
    expect(child?.parent).toBe((await launchOn(taskId)).delegation);
  });
});

served('a pickup with no credential, by the launch’s state', () => {
  it('is refused while the launch still waits to be taken, and once it is revoked and not yet ended', async () => {
    const taskId = await w.ownersPlan(`Waiting ${randomUUID()}`);
    applied(
      await w.as('task.launch', {
        operationId: randomUUID(),
        recordId: taskId,
        expectedRevision: await w.revisionOf(taskId),
      }),
    );
    const reservationId = await w.reservationOn(taskId);
    expect((await launchOn(taskId)).state).toBe('waiting');
    expect(said(await pickup(reservationId))).toStrictEqual(REFUSED);
    await revoke((await launchOn(taskId)).delegation);
    expect((await launchOn(taskId)).state).toBe('waiting');
    expect(said(await pickup(reservationId))).toStrictEqual(REFUSED);
  });

  it('is answered as before on a task with no launch, whatever launch the agent has elsewhere', async () => {
    const launched = await w.ownersPlan(`Launched elsewhere ${randomUUID()}`);
    await w.takenLaunch(launched);
    const taskId = await w.ownersPlan(`Never launched ${randomUUID()}`);
    expect(said(await pickup(await w.reservationOn(taskId)))).toStrictEqual([200]);
  });
});

served('a pickup with no credential after the owner revoked the launch', () => {
  it('is refused once the agent has ended the revoked launch, and writes nothing', async () => {
    const taskId = await w.ownersPlan(`Stopped ${randomUUID()}`);
    const reservationId = await w.reservationOn(taskId);
    expect(reservationId).toBeTypeOf('string');
    await revokedAndEnded(taskId);
    const before = await w.footprint();
    expect(said(await pickup(reservationId))).toStrictEqual(STOPPED);
    expect(await w.footprint()).toStrictEqual(before);
  });

  it('is answered again for work a person approved after the revoke', async () => {
    const taskId = await w.ownersPlan(`Approved again ${randomUUID()}`);
    const first = await w.reservationOn(taskId);
    await revokedAndEnded(taskId);
    const second = await approvedAgain(taskId);
    expect(second).toBeTypeOf('string');
    expect(second).not.toBe(first);
    expect(said(await pickup(second))).toStrictEqual([200]);
  });

  it('is answered under a launch a person opened after the revoke, and only under it', async () => {
    const taskId = await w.ownersPlan(`Launched again ${randomUUID()}`);
    const reservationId = await w.reservationOn(taskId);
    await revokedAndEnded(taskId);
    const credential = await w.takenLaunch(taskId);
    expect(said(await pickup(reservationId))).toStrictEqual(REFUSED);
    expect(said(await pickup(reservationId, credential))).toStrictEqual([200]);
  });
});

served('a pickup with no credential racing a launch', () => {
  it('is refused when the launch commits while the pickup waits for the task', async () => {
    const taskId = await w.ownersPlan(`Raced ${randomUUID()}`);
    const reservationId = await w.reservationOn(taskId);
    const { fixture } = w;
    const launching = await hold(fixture.db.appUrl, fixture.business, async (tx) => {
      await tx.query('select 1 from public.records where id = $1 for update', [taskId]);
      const launched = await launchRun(tx, {
        taskId,
        agentActorId: fixture.agentActorId,
        personId: fixture.member.personId,
        actorId: fixture.member.actorId,
        subjects: [
          { kind: 'person', id: fixture.member.personId },
          { kind: 'actor', id: fixture.member.actorId },
        ],
      });
      expect(launched.ok).toBe(true);
    });
    const waiting = pickup(reservationId);
    try {
      await waitingOn(fixture.db.admin, 'transactionid', 'public.records');
    } finally {
      await launching.letGo();
    }
    expect(said(await waiting)).toStrictEqual(REFUSED);
  });
});
