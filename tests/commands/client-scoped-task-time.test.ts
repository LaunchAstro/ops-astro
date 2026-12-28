// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Client-scoped staff task reads and timing stay within business, client and person boundaries; external client logins still need explicit shares.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import {
  checkAuthority,
  issueGrant,
  revokeGrant,
} from '../../packages/core-records/src/authority/grants.ts';
import {
  readableRecordIds,
  readableScope,
} from '../../packages/core-records/src/authority/readable-scope.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { addClient, enrol, grantTo, shareWithClient, type Member } from './fixture.ts';
import { CANARY, WHOLE, entryIdOf, outcomeOf, timeWorld, type TimeWorld } from './time-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let w: TimeWorld;
let taskA: string;
let taskB: string;
let unassigned: string;
let foreign: string;
let taskTypeId: string;
let noRead: Member;
let outsider: Member;
const clientA = randomUUID();
const clientB = randomUUID();
const subject = (member: Member) => [{ kind: 'person' as const, id: member.personId }];
const applied = { applied: true };
const notFound = { code: 'NOT_FOUND', names: [] };

async function task(client: string, title: string): Promise<string> {
  const made = await w.as(w.alpha, w.ada, { command: 'task.create', fields: { title } });
  if (isCommandRefusal(made) || made.recordId === null) throw new Error('task fixture refused');
  expect(
    outcomeOf(
      await w.as(w.alpha, w.ada, {
        command: 'task.set_party',
        recordId: made.recordId,
        expectedRevision: made.revision,
        fields: { client },
      }),
    ),
  ).toEqual(applied);
  return made.recordId;
}

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await timeWorld('clienttime');
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, w.ada, 'share');
  });
  await addClient(w.db.app, w.alpha, clientA, w.ada);
  await addClient(w.db.app, w.alpha, clientB, w.ada);
  taskA = await task(clientA, 'Staff client work');
  taskB = await task(clientB, CANARY);
  unassigned = await w.fresh(w.alpha, w.ada, 'Unassigned work');
  foreign = await w.fresh(w.bravo, w.bravoOwner, CANARY);
  noRead = await enrol(w.db.app, w.alpha, 'timing without read');
  const shared = await w.fresh(w.alpha, w.ada, 'Explicitly shared work');
  outsider = await shareWithClient(w.db.app, w.alpha, w.ada, shared);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, w.clientA, 'read', { kind: 'party', id: clientA }, true);
    await grantTo(tx, noRead, 'write', WHOLE, false, 'time');
    await grantTo(tx, outsider, 'read', { kind: 'party', id: clientA });
    await grantTo(tx, outsider, 'write', WHOLE, false, 'time');
    const [row] = await tx.query<{ readonly record_type_id: string }>(
      'select record_type_id from public.records where id = $1',
      [taskA],
    );
    if (row === undefined) throw new Error('task type missing');
    taskTypeId = row.record_type_id;
  });
}, 180_000);
afterAll(async () => await w?.db.drop());

it('a staff client reader starts, stops and logs time on that client task', async () => {
  expect(
    outcomeOf(await w.as(w.alpha, w.clientA, { command: 'time.start', taskId: taskA })),
  ).toEqual(applied);
  expect(
    outcomeOf(await w.as(w.alpha, w.clientA, { command: 'time.stop', taskId: taskA })),
  ).toEqual(applied);
  expect(
    outcomeOf(
      await w.as(w.alpha, w.clientA, { command: 'time.log', taskId: taskA, duration: '7' }),
    ),
  ).toEqual(applied);
  expect(
    (await w.entries(taskA)).filter((row) => row.person_id === w.clientA.personId),
  ).toHaveLength(2);
});

it.each(['other client', 'unassigned', 'other business', 'no read grant'] as const)(
  '%s is not found by start, log or stop and keeps no entry',
  async (boundary) => {
    const id =
      boundary === 'other client'
        ? taskB
        : boundary === 'unassigned'
          ? unassigned
          : boundary === 'other business'
            ? foreign
            : taskA;
    const who = boundary === 'no read grant' ? noRead : w.clientA;
    const before = await w.entries(id);
    for (const command of ['time.start', 'time.log', 'time.stop']) {
      // eslint-disable-next-line no-await-in-loop -- each refused operation is inspected
      const answer = await w.as(w.alpha, who, {
        command,
        taskId: id,
        ...(command === 'time.log' ? { duration: '5' } : {}),
      });
      expect(outcomeOf(answer), command).toEqual(notFound);
      expect(JSON.stringify(answer)).not.toContain(CANARY);
    }
    expect(await w.entries(id)).toEqual(before);
  },
);

it('another person keeps their timer and entries when a client reader tries to change them', async () => {
  const entryId = entryIdOf(await w.as(w.alpha, w.ada, { command: 'time.start', taskId: taskA }));
  for (const body of [
    { command: 'time.stop', taskId: taskA },
    { command: 'time.set_note', entryId, note: 'changed' },
    { command: 'time.delete', entryId },
  ]) {
    // eslint-disable-next-line no-await-in-loop -- distinct ownership refusals
    expect(isCommandRefusal(await w.as(w.alpha, w.clientA, body))).toBe(true);
  }
  expect((await w.entries(taskA)).find((row) => row.id === entryId)).toMatchObject({
    minutes: null,
    note: '',
    deleted: false,
  });
  await w.as(w.alpha, w.ada, { command: 'time.stop', taskId: taskA });
});

it('task detail, board and the shared list helpers reach only that client', async () => {
  const detail = await executeRead(w.db.app, w.alpha, w.clientA.presented, {
    read: 'task.read',
    recordId: taskA,
  });
  expect(isCommandRefusal(detail)).toBe(false);
  const board = await executeRead(w.db.app, w.alpha, w.clientA.presented, {
    read: 'task.board',
    board: null,
  });
  expect(isCommandRefusal(board)).toBe(false);
  expect(JSON.stringify(board)).toContain(taskA);
  expect(JSON.stringify(board)).not.toContain(taskB);
  expect(JSON.stringify(board)).not.toContain(CANARY);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    expect(await readableScope(tx, subject(w.clientA), 'task', 'read')).toEqual({
      business: false,
      records: [taskA],
    });
    expect(
      await readableRecordIds(tx, subject(w.clientA), {
        collection: 'task',
        action: 'read',
        recordTypeId: taskTypeId,
      }),
    ).toEqual([taskA]);
  });
});

it('an external client with a party grant cannot read or time its unshared task', async () => {
  const answer = await executeRead(w.db.app, w.alpha, outsider.presented, {
    read: 'task.read',
    recordId: taskA,
  });
  expect(isCommandRefusal(answer)).toBe(true);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    expect(
      (
        await checkAuthority(tx, subject(outsider), {
          collection: 'task',
          action: 'read',
          scope: { kind: 'record', id: taskA },
        })
      ).ok,
    ).toBe(false);
  });
  const before = await w.entries(taskA);
  for (const command of ['time.start', 'time.log', 'time.stop']) {
    expect(
      isCommandRefusal(
        // eslint-disable-next-line no-await-in-loop -- each outsider command must refuse
        await w.as(w.alpha, outsider, {
          command,
          taskId: taskA,
          ...(command === 'time.log' ? { duration: '5' } : {}),
        }),
      ),
    ).toBe(true);
  }
  expect(await w.entries(taskA)).toEqual(before);
});

it('a read grant does not supply a write, another collection or an unticked credential key', async () => {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    for (const request of [
      { collection: 'task', action: 'write' as const },
      { collection: 'record', action: 'read' as const },
    ]) {
      // eslint-disable-next-line no-await-in-loop -- independently checked permission keys
      const decision = await checkAuthority(tx, subject(w.clientA), {
        ...request,
        scope: { kind: 'record', id: taskA },
      });
      expect(decision.ok).toBe(false);
    }
    const within = [{ ...subject(w.clientA)[0]!, within: ['task:write'] }];
    expect(
      (
        await checkAuthority(tx, within, {
          collection: 'task',
          action: 'read',
          scope: { kind: 'record', id: taskA },
        })
      ).ok,
    ).toBe(false);
    expect(await readableScope(tx, within, 'task', 'read')).toEqual({
      business: false,
      records: [],
    });
  });
});

it('a party grant still cannot issue a record child outside the stored subset contract', async () => {
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    const [parent] = await tx.query<{ readonly id: string }>(
      "select id from public.grants where subject_id = $1 and scope_kind = 'party'",
      [w.clientA.personId],
    );
    if (parent === undefined) throw new Error('parent missing');
    expect(
      await issueGrant(tx, subject(w.clientA), {
        subject: { kind: 'person', id: noRead.personId },
        scope: { kind: 'record', id: taskA },
        collection: 'task',
        action: 'read',
        parentGrantId: parent.id,
        grantedByActorId: w.clientA.actorId,
      }),
    ).toMatchObject({ ok: false, refusal: { code: 'GRANT_WIDENS' } });
  });
});

it('revoking a client grant stops later reads and logs but lets its holder stop their own timer', async () => {
  const reader = await enrol(w.db.app, w.alpha, 'revoked client reader');
  const grant = await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, reader, 'write', WHOLE, false, 'time');
    return await grantTo(tx, reader, 'read', { kind: 'party', id: clientA });
  });
  expect(outcomeOf(await w.as(w.alpha, reader, { command: 'time.start', taskId: taskA }))).toEqual(
    applied,
  );
  await w.db.app.withBusiness(w.alpha, async (tx) => await revokeGrant(tx, grant));
  expect(
    outcomeOf(await w.as(w.alpha, reader, { command: 'time.log', taskId: taskA, duration: '5' })),
  ).toEqual(notFound);
  expect(
    isCommandRefusal(
      await executeRead(w.db.app, w.alpha, reader.presented, {
        read: 'task.read',
        recordId: taskA,
      }),
    ),
  ).toBe(true);
  expect(outcomeOf(await w.as(w.alpha, reader, { command: 'time.stop', taskId: taskA }))).toEqual(
    applied,
  );
});
