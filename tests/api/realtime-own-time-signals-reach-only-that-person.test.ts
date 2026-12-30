// SPDX-License-Identifier: AGPL-3.0-only
//
// #3655: a person's own time changing tells that person, at commit, once per
// transaction, on their own `account` topic, so their timer and My time read
// again. It says that something changed and never what. Another staff member,
// another business and a person who has left are told nothing. That owners and
// admins are told too is `timing-list-signals-reach-only-...`'s; that the API
// mints `account` as the reader's own alone is `task-live-topics-stay-...`'s.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  deleteTimeEntry,
  logTime,
  setTimeEntryNote,
  startTimer,
  stopTimer,
} from '../../packages/core-records/src/tasks/time.ts';
import type { TenantQuery } from '../../packages/core-records/src/tenancy/database.ts';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { createRealtimeDatabase, type RealtimeDatabase } from '../support/realtime-database.ts';
import {
  clearSignals,
  liveWorld,
  mayReceive,
  minted,
  signals,
  topicOf,
  TOPIC_SHAPE,
  type LivePerson,
  type LiveWorld,
  type Signal,
} from './live-publish-world.ts';

const NOTE = `canary-${randomUUID()}`;

let hosted: RealtimeDatabase;
let alpha: LiveWorld;
let beta: LiveWorld;

const own = (world: LiveWorld, person: LivePerson): string =>
  topicOf(world.id, 'account', person.person);
const as = (person: LivePerson) => ({ personId: person.person, actorId: person.actor });

/** The `account` signals one committed write sends. */
async function toldBy(world: LiveWorld, write: (tx: TenantQuery) => Promise<unknown>) {
  await clearSignals(hosted.admin);
  const answer = await hosted.app.withBusiness(world.id, write);
  const sent = (await signals(hosted.admin)).filter((one) => one.topic.includes(':account:'));
  return { answer, sent };
}

/** One signal, on Ben's own topic, that names no time, task, note or entry. */
function toldBenAlone(sent: readonly Signal[], entryId?: string): void {
  expect(sent.map((one) => `${one.event} ${one.topic}`)).toEqual([
    `changed ${own(alpha, alpha.ben)}`,
  ]);
  expect(sent[0]?.topic).toMatch(TOPIC_SHAPE);
  expect(Object.keys(sent[0]?.payload ?? {}).toSorted()).toEqual(['id', 'r']);
  const text = JSON.stringify(sent[0]);
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/u);
  for (const hidden of [NOTE, alpha.tasks[0], alpha.clients[0], ...(entryId ? [entryId] : [])])
    expect(text).not.toContain(hidden);
}

// eslint-disable-next-line max-lines-per-function -- one suite over shared databases
describe.skipIf(databaseUrlFromEnvironment() === undefined)('own time signals', () => {
  beforeAll(async () => {
    hosted = await createRealtimeDatabase('live_own_time');
    alpha = await liveWorld(hosted.app, 'alpha');
    beta = await liveWorld(hosted.app, 'beta');
  }, 240_000);

  afterAll(async () => {
    await hosted?.drop();
  });

  beforeEach(async () => {
    await clearSignals(hosted.admin);
  });

  it('starting, stopping, logging, noting and deleting each tell that person once, and never what', async () => {
    const ben = as(alpha.ben);
    const taskId = alpha.tasks[0];
    const started = await toldBy(alpha, async (tx) => await startTimer(tx, { ...ben, taskId }));
    expect(started.answer).toMatchObject({ kind: 'started' });
    toldBenAlone(started.sent);
    const stopped = await toldBy(alpha, async (tx) => await stopTimer(tx, { ...ben, taskId }));
    expect(stopped.answer).toMatchObject({ kind: 'stopped' });
    toldBenAlone(stopped.sent);
    let entryId = '';
    const logged = await toldBy(alpha, async (tx) => {
      const answer = await logTime(tx, { ...ben, taskId, minutes: 30, note: NOTE });
      if (answer.kind === 'logged') entryId = answer.entryId;
    });
    expect(entryId).not.toBe('');
    toldBenAlone(logged.sent, entryId);
    const noted = await toldBy(
      alpha,
      async (tx) => await setTimeEntryNote(tx, { ...ben, entryId, note: `${NOTE} again` }),
    );
    expect(noted.answer).toBe(true);
    toldBenAlone(noted.sent, entryId);
    const deleted = await toldBy(
      alpha,
      async (tx) => await deleteTimeEntry(tx, { ...ben, entryId }),
    );
    expect(deleted.answer).toBe('deleted');
    toldBenAlone(deleted.sent, entryId);
  });

  it('nothing is told before the commit, and nothing of a rolled-back start', async () => {
    const start = async (tx: TenantQuery) =>
      await startTimer(tx, { ...as(alpha.ben), taskId: alpha.tasks[0] });
    await expect(
      hosted.app.withBusiness(alpha.id, async (tx) => {
        expect(await start(tx)).toMatchObject({ kind: 'started' });
        expect(await signals(hosted.admin)).toEqual([]);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await signals(hosted.admin)).toEqual([]);
  });

  it("by person: another staff member is not told, and their token hears nothing of Ben's", async () => {
    const { sent } = await toldBy(
      alpha,
      async (tx) =>
        await logTime(tx, { ...as(alpha.ben), taskId: alpha.tasks[0], minutes: 5, note: '' }),
    );
    expect(sent.map((one) => one.topic)).not.toContain(own(alpha, alpha.ada));
    const topic = own(alpha, alpha.ben);
    expect(await mayReceive(hosted.admin, topic, minted(alpha.id, [topic]))).toBe(true);
    const adas = minted(alpha.id, [own(alpha, alpha.ada)]);
    expect(await mayReceive(hosted.admin, topic, adas)).toBe(false);
  });

  it('by business: time in one tells nobody of the other, and its token hears nothing', async () => {
    const { sent } = await toldBy(
      beta,
      async (tx) =>
        await logTime(tx, { ...as(beta.ben), taskId: beta.tasks[0], minutes: 5, note: '' }),
    );
    expect(sent.map((one) => one.topic)).toEqual([own(beta, beta.ben)]);
    const topic = own(alpha, alpha.ben);
    expect(await mayReceive(hosted.admin, topic, minted(beta.id, [topic]))).toBe(false);
  });

  it('a person who has left is not told when their old entry changes', async () => {
    let entryId = '';
    await toldBy(beta, async (tx) => {
      const input = { ...as(beta.ada), taskId: beta.tasks[1], minutes: 5, note: '' };
      const answer = await logTime(tx, input);
      if (answer.kind === 'logged') entryId = answer.entryId;
      await tx.query(
        `update public.memberships set active = false, ended_at = now()
          where business_id = $1 and person_id = $2`,
        [tx.businessId, beta.ada.person],
      );
    });
    const { answer, sent } = await toldBy(
      beta,
      async (tx) => await setTimeEntryNote(tx, { ...as(beta.ada), entryId, note: 'late' }),
    );
    expect(answer).toBe(true);
    expect(sent).toEqual([]);
  });
});
