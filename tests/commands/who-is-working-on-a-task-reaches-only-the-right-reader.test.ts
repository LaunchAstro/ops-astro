// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Who is working on a task: staff get names only, owners and admins of the business get start times, external clients, other clients and other businesses get nothing.
//
// Spec #3649, ticket #3656 (owner decisions Q76 and Q77). A staff reader of a
// task is told who else is working on it now, by name only: another person's
// start or elapsed time is absent from the answer, not hidden on screen. An
// owner or admin of the business also gets each start time. An external
// client, a reader of another client and an admin of another business get
// nothing. The live message's reach and content are proved beside the
// publisher (`time-entry-live-signals-reach-only-their-readers`).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { addClient, grantTo, shareWithClient, type Member } from './fixture.ts';
import { CANARY, outcomeOf, timeWorld, type TimeWorld } from './time-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let w: TimeWorld;
let taskA: string;
let taskB: string;
let shared: string;
let foreign: string;
let outsider: Member;
const clientA = randomUUID();
const clientB = randomUUID();
const applied = { applied: true };
/** An ISO instant anywhere in an answer: no other person's may reach a staff reader. */
const INSTANT = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;

async function clientTask(client: string, title: string): Promise<string> {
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

async function makeRole(business: BusinessId, member: Member, role: 'owner' | 'admin') {
  await w.db.admin.execute(
    'update public.memberships set role_key = $3 where business_id = $1 and person_id = $2',
    [business, member.personId, role],
  );
}

const read = async (business: BusinessId, member: Member, recordId: string) =>
  await executeRead(w.db.app, business, member.presented, { read: 'task.read', recordId });

const working = async (member: Member, taskId: string, business = w.alpha) =>
  (await w.timeOf(business, member, taskId)).time?.othersWorking;

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await timeWorld('workingnow');
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, w.ada, 'share');
  });
  await addClient(w.db.app, w.alpha, clientA, w.ada);
  await addClient(w.db.app, w.alpha, clientB, w.ada);
  taskA = await clientTask(clientA, 'Staff client work');
  taskB = await clientTask(clientB, CANARY);
  shared = await w.fresh(w.alpha, w.ada, 'Explicitly shared work');
  foreign = await w.fresh(w.bravo, w.bravoOwner, CANARY);
  outsider = await shareWithClient(w.db.app, w.alpha, w.ada, shared);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, w.clientA, 'read', { kind: 'party', id: clientA }, true);
  });
  await makeRole(w.alpha, w.ada, 'admin');
  await makeRole(w.bravo, w.bravoOwner, 'owner');
  expect(outcomeOf(await w.as(w.alpha, w.noah, { command: 'time.start', taskId: taskA }))).toEqual(
    applied,
  );
  expect(
    outcomeOf(await w.as(w.bravo, w.bravoOwner, { command: 'time.start', taskId: foreign })),
  ).toEqual(applied);
}, 180_000);
afterAll(async () => await w?.db.drop());

it('positive, staff: a staff reader sees a teammate working on the task by name, with no time', async () => {
  const shown = await working(w.taskOnly, taskA);
  expect(shown).toEqual([{ person: { personId: w.noah.personId, name: 'noah' } }]);
});

it("staff: another person's start or elapsed time is absent from a staff reader's answer", async () => {
  const answer = await read(w.alpha, w.taskOnly, taskA);
  expect(isCommandRefusal(answer)).toBe(false);
  const time = (await w.timeOf(w.alpha, w.taskOnly, taskA)).time;
  // The reader holds no timer and no entry here: any instant in `time` would be someone else's.
  expect(time?.running).toBeNull();
  expect(time?.entries).toEqual([]);
  expect(JSON.stringify(time)).not.toMatch(INSTANT);
  for (const key of ['startedAt', 'elapsed', 'minutes'])
    expect(JSON.stringify(time?.othersWorking)).not.toContain(key);
});

it("positive, admin: an admin of the business also gets the teammate's start time", async () => {
  const shown = await working(w.ada, taskA);
  expect(shown).toHaveLength(1);
  expect(shown?.[0]?.person).toEqual({ personId: w.noah.personId, name: 'noah' });
  expect(Number.isNaN(Date.parse(shown?.[0]?.startedAt ?? ''))).toBe(false);
});

it("client: a reader of one client sees its marker and cannot read another client's task", async () => {
  expect(await working(w.clientA, taskA)).toEqual([
    { person: { personId: w.noah.personId, name: 'noah' } },
  ]);
  const other = await read(w.alpha, w.clientA, taskB);
  expect(isCommandRefusal(other)).toBe(true);
  expect(JSON.stringify(other)).not.toContain(w.noah.personId);
  expect(JSON.stringify(other)).not.toContain(CANARY);
});

it("person: the reader's own running timer is never listed among the others", async () => {
  expect(outcomeOf(await w.as(w.alpha, w.ada, { command: 'time.start', taskId: taskA }))).toEqual(
    applied,
  );
  try {
    const mine = await w.timeOf(w.alpha, w.ada, taskA);
    expect(mine.time?.running).not.toBeNull();
    expect(mine.time?.othersWorking?.map((row) => row.person.personId)).toEqual([w.noah.personId]);
    expect((await working(w.noah, taskA))?.map((row) => row.person.personId)).toEqual([
      w.ada.personId,
    ]);
  } finally {
    await w.as(w.alpha, w.ada, { command: 'time.stop', taskId: taskA });
  }
});

it('external: an external client reading a shared task is sent no one working on it', async () => {
  await w.as(w.alpha, w.noah, { command: 'time.stop', taskId: taskA });
  expect(outcomeOf(await w.as(w.alpha, w.noah, { command: 'time.start', taskId: shared }))).toEqual(
    applied,
  );
  try {
    const seen = await read(w.alpha, outsider, shared);
    expect(isCommandRefusal(seen), JSON.stringify(seen)).toBe(false);
    const body = JSON.stringify(seen);
    expect(body).not.toContain('othersWorking');
    expect(body).not.toContain(w.noah.personId);
  } finally {
    await w.as(w.alpha, w.noah, { command: 'time.stop', taskId: shared });
    await w.as(w.alpha, w.noah, { command: 'time.start', taskId: taskA });
  }
});

it("business: an owner of another business sees none of this business's timers", async () => {
  expect(await working(w.bravoOwner, foreign, w.bravo)).toEqual([]);
  const across = await read(w.alpha, w.bravoOwner, taskA);
  expect(isCommandRefusal(across)).toBe(true);
  expect(JSON.stringify(across)).not.toContain(w.noah.personId);
  expect(JSON.stringify(await w.timeOf(w.alpha, w.ada, taskA))).not.toContain(
    w.bravoOwner.personId,
  );
});
