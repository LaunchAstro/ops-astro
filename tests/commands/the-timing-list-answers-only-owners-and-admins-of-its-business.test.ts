// SPDX-License-Identifier: AGPL-3.0-only
//
// Ticket #3660 (owner decision Q77): `time.team` lists who is timing what now
// for an owner or admin of the business, over the tasks they may read: the
// person, the task and the start. A staff member, an external client and an
// owner of another business get none of this business's timers.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import type { BusinessId } from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { addClient, grantTo, shareWithClient, type Member } from './fixture.ts';
import { CANARY, WHOLE, outcomeOf, timeWorld, type TimeWorld } from './time-world.ts';

const serverUrl = databaseUrlFromEnvironment();
const it = serverUrl === undefined ? vitestIt.skip : vitestIt;
let w: TimeWorld;
let taskA: string;
let taskB: string;
let foreign: string;
let outsider: Member;
const clientA = randomUUID();
const clientB = randomUUID();
const applied = { applied: true };

interface Row {
  readonly person: { readonly personId: string; readonly name: string };
  readonly task: { readonly id: string; readonly title: string | null };
  readonly startedAt: string;
}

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

const team = async (business: BusinessId, member: Member) =>
  await executeRead(w.db.app, business, member.presented, { read: 'time.team' } as never);
const rows = (answer: unknown): readonly Row[] =>
  (answer as { readonly running?: readonly Row[] }).running ?? [];

beforeAll(async () => {
  if (serverUrl === undefined) return;
  w = await timeWorld('timinglist');
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, w.ada, 'share');
  });
  await addClient(w.db.app, w.alpha, clientA, w.ada);
  await addClient(w.db.app, w.alpha, clientB, w.ada);
  taskA = await clientTask(clientA, 'Staff client work');
  taskB = await clientTask(clientB, CANARY);
  foreign = await w.fresh(w.bravo, w.bravoOwner, CANARY);
  const shared = await w.fresh(w.alpha, w.ada, 'Explicitly shared work');
  outsider = await shareWithClient(w.db.app, w.alpha, w.ada, shared);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, w.clientA, 'read', { kind: 'party', id: clientA }, true);
    await grantTo(tx, outsider, 'write', WHOLE, false, 'time');
  });
  await makeRole(w.alpha, w.ada, 'admin');
  await makeRole(w.alpha, w.clientA, 'admin');
  await makeRole(w.bravo, w.bravoOwner, 'owner');
  for (const [member, task] of [
    [w.noah, taskA],
    [w.ada, taskB],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one start each, in order
    expect(outcomeOf(await w.as(w.alpha, member, { command: 'time.start', taskId: task }))).toEqual(
      applied,
    );
  }
  expect(
    outcomeOf(await w.as(w.bravo, w.bravoOwner, { command: 'time.start', taskId: foreign })),
  ).toEqual(applied);
}, 180_000);
afterAll(async () => await w?.db.drop());

it('positive: an admin of the business sees who is timing what now, with each start', async () => {
  const answer = await team(w.alpha, w.ada);
  expect(isCommandRefusal(answer)).toBe(false);
  const seen = rows(answer).map((row) => `${row.person.personId} ${row.task.id}`);
  expect(seen.toSorted()).toEqual(
    [`${w.noah.personId} ${taskA}`, `${w.ada.personId} ${taskB}`].toSorted(),
  );
  for (const row of rows(answer)) expect(Number.isNaN(Date.parse(row.startedAt))).toBe(false);
});

it('client: an admin who reads one client sees only timers on that client', async () => {
  const answer = await team(w.alpha, w.clientA);
  expect(rows(answer).map((row) => row.task.id)).toEqual([taskA]);
  expect(JSON.stringify(answer)).not.toContain(CANARY);
  expect(JSON.stringify(answer)).not.toContain(taskB);
});

it("a staff member is refused the list and receives no one else's start", async () => {
  const answer = await team(w.alpha, w.noah);
  expect(isCommandRefusal(answer)).toBe(true);
  expect(JSON.stringify(answer)).not.toContain(w.ada.personId);
  expect(JSON.stringify(answer)).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
});

it("an owner of another business sees only their own business's timers", async () => {
  const own = await team(w.bravo, w.bravoOwner);
  expect(rows(own).map((row) => row.task.id)).toEqual([foreign]);
  const here = await team(w.alpha, w.bravoOwner);
  expect(isCommandRefusal(here)).toBe(true);
  expect(JSON.stringify(here)).not.toContain(w.noah.personId);
});

it('an external client is refused the list', async () => {
  const answer = await team(w.alpha, outsider);
  expect(isCommandRefusal(answer)).toBe(true);
  expect(JSON.stringify(answer)).not.toContain(w.noah.personId);
});
