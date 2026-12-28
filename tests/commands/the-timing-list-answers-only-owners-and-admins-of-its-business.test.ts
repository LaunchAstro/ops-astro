// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: Q77 timing list answers owners and admins of the business alone, over the tasks they may read.
//
// Ticket #3660 (owner decision Q77): `time.team` lists who is timing what now
// for an owner or admin of the business, over the tasks they may read: the
// person, the task and the start. A staff member, an external client and an
// owner of another business get none of this business's timers, and nor does an
// owner or admin whose grants reach no task. An agent key is refused before
// the read, whoever issued it, with task read ticked among its keys.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it as vitestIt } from 'vitest';
import { executeCredentialCommand } from '../../packages/core-commands/src/commands/credential-envelope.ts';
import { executeRead } from '../../packages/core-commands/src/reads/execute.ts';
import { isCommandRefusal } from '../../packages/core-commands/src/commands/refusal.ts';
import {
  configuredCredentialKeys,
  issueAgentCredential,
  type BusinessId,
} from '../../packages/core-records/src/index.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { addClient, enrol, grantTo, shareWithClient, type Member } from './fixture.ts';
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

async function makeRole(business: BusinessId, member: Member, role: 'owner' | 'admin' | 'member') {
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

/** Refused for want of a grant, naming nobody and no start. */
function refusedNamingNobody(answer: unknown): void {
  expect(answer).toMatchObject({ code: 'SCOPE_NOT_GRANTED' });
  const text = JSON.stringify(answer);
  for (const member of [w.ada, w.noah]) expect(text).not.toContain(member.personId);
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
}

it.each(['owner', 'admin'] as const)(
  'an %s whose grants reach no task is refused the list, and sees it once they do',
  async (role) => {
    const member = await enrol(w.db.app, w.alpha, `no-task-${role}`);
    await makeRole(w.alpha, member, role);
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, member, 'write', WHOLE, false, 'time');
    });
    refusedNamingNobody(await team(w.alpha, member));
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, member, 'read');
    });
    const seen = rows(await team(w.alpha, member)).map((row) => row.task.id);
    expect(seen.toSorted()).toEqual([taskA, taskB].toSorted());
  },
);

/** A live agent key of `member`'s, with task read ticked. */
async function keyOf(member: Member): Promise<string> {
  const keys = configuredCredentialKeys();
  if (!keys.ok) throw new Error('no credential keyring');
  const made = await w.db.app.withBusiness(
    w.alpha,
    async (tx) =>
      await issueAgentCredential(tx, keys.keys, {
        personId: member.personId,
        actorId: member.actorId,
        purpose: `timing_${randomUUID().slice(0, 8)}`,
        scope: [{ collection: 'task', action: 'read' }],
        expiresAt: new Date(Date.now() + 3_600_000),
      }),
  );
  return made.credential;
}

it.each(['owner', 'admin', 'member'] as const)(
  "an agent key issued by the business's %s is refused the list, task read ticked",
  async (role) => {
    const issuer = await enrol(w.db.app, w.alpha, `issuer-${role}`);
    await makeRole(w.alpha, issuer, role);
    await w.db.app.withBusiness(w.alpha, async (tx) => {
      await grantTo(tx, issuer, 'read');
    });
    const own = await w.fresh(w.alpha, w.ada, 'Internal work');
    const call = { credential: await keyOf(issuer), now: new Date() };
    const ask = async (request: object) =>
      await executeCredentialCommand(w.db.app, w.alpha, call, request as never);
    expect(isCommandRefusal(await ask({ command: 'task.read', recordId: own }))).toBe(false);
    const answer = await ask({ command: 'time.team' });
    expect(answer).toMatchObject({ code: 'DELEGATION_EXCLUDES_OPERATION' });
    expect(JSON.stringify(answer)).not.toContain(w.noah.personId);
  },
);
