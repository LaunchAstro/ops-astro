// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #3822: an agent's review.open, review.capture and review.record_run_review never wait for the delegating person's grants while they hold the task, so each and access.end of that person settle with no deadlock and the write is refused.
//
// #3822, as #2402 was for a pin: `access.end` takes the person's grants, then
// the tasks their live work holds. An agent inside the person's delegation
// takes no access lock at the door, so a review write that waited for those
// grants while it held its task could close a cycle with it, which Postgres
// breaks by aborting one (40P01). `review.open`, `review.capture` and
// `review.record_run_review` never wait there: a write that meets the change
// lets its task go, waits for the grants, and is then judged on what the
// change left, so it is refused and keeps nothing. The command entry retries a
// 40P01 once, so each side's statements are watched for one.

import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { latch } from '../support/lock-wait-race.ts';
import { grantTo } from '../commands/fixture.ts';
import { c35World, type C35World } from './c35-world.ts';
import {
  asManager,
  keptBy,
  locksTask,
  readyWrite,
  sendWrite,
  trailOf,
  untilBlockedBy,
  waitsForGrants,
  watched,
  WRITE_NAMES,
  type AgentWrite,
  type Watched,
} from './agent-write-races.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#3822 review and access.end: DATABASE_URL is unset.');

/** The refusal of a write whose person's access ended while it waited, as each finds it first. */
const REFUSED: Readonly<Record<string, string>> = {
  'review.open': 'DELEGATION_NOT_LIVE',
  'review.capture': 'NOT_FOUND',
  'review.record_run_review': 'NOT_FOUND',
};

const deadlocked = (sides: Readonly<Record<string, Watched>>): readonly string[] =>
  Object.entries(sides).flatMap(([side, { faults }]) =>
    faults.filter((code) => code === '40P01').map(() => side),
  );

const endAva = async (w: C35World, other: Watched): Promise<string> =>
  await asManager(w, { command: 'access.end', holderId: w.ava.personId }, other.database);

/** The write paused as it holds its task; access.end of ava until it waits; then the write let go. */
async function raced(w: C35World, name: string, write: AgentWrite) {
  const reached = latch();
  const resume = latch();
  const paused = watched(w, {
    after: async (sql, parameters) => {
      if (!locksTask(sql, parameters, write.taskId)) return;
      reached.open();
      await resume.promise;
    },
  });
  const other = watched(w);
  const before = await keptBy(w);
  const { operationId, answered: writing } = sendWrite(w, write, paused.database);
  let ending: Promise<string> | undefined;
  try {
    // Holding its task, or already answered without it, which the assertion then shows.
    const held = await Promise.race([reached.promise.then(() => true), writing.then(() => false)]);
    ending = endAva(w, other);
    if (held) await untilBlockedBy(w, paused.pid());
    resume.open();
    const [written, ended] = await Promise.all([writing, ending]);
    return {
      held,
      written,
      ended,
      deadlocks: deadlocked({ [name]: paused, 'access.end': other }),
      kept: { before, after: await keptBy(w) },
      trail: await trailOf(w, operationId),
    };
  } finally {
    resume.open();
    await Promise.allSettled([writing, ending]);
    await paused.database.close();
    await other.database.close();
  }
}

/** What a backend is doing, as the server says it. */
async function stateOf(w: C35World, pid: number): Promise<string | undefined> {
  const [backend] = await w.world.db.admin.execute<{ readonly state: string }>(
    'select state from pg_stat_activity where pid = $1',
    [pid],
  );
  return backend?.state;
}

/** As `raced`, but the write is stopped again, its transaction open, before it waits for a grant. */
async function racedAndStopped(w: C35World, name: string, write: AgentWrite) {
  const reached = latch();
  const resume = latch();
  const steppedBack = latch();
  const goOn = latch();
  let holding = false;
  const paused = watched(w, {
    before: async (sql) => {
      if (!holding || !waitsForGrants(sql)) return;
      steppedBack.open();
      await goOn.promise;
    },
    after: async (sql, parameters) => {
      if (!locksTask(sql, parameters, write.taskId)) return;
      holding = true;
      reached.open();
      await resume.promise;
    },
  });
  const other = watched(w);
  const { answered: writing } = sendWrite(w, write, paused.database);
  let ending: Promise<string> | undefined;
  try {
    await Promise.race([reached.promise, writing]);
    ending = endAva(w, other);
    await untilBlockedBy(w, paused.pid());
    resume.open();
    await Promise.race([steppedBack.promise, writing]);
    // The write is stopped where it stands, so only its rollback can let access.end through.
    const ended = await Promise.race([ending, delay(5_000, 'still waiting')]);
    const writer = await stateOf(w, paused.pid());
    goOn.open();
    return {
      ended,
      writer,
      written: await writing,
      deadlocks: deadlocked({ [name]: paused, 'access.end': other }),
    };
  } finally {
    resume.open();
    goOn.open();
    await Promise.allSettled([writing, ending]);
    await paused.database.close();
    await other.database.close();
  }
}

/** A world of its own whose manager may end access, and `name` ready to send. */
async function inWorld<T>(
  part: string,
  name: string,
  run: (w: C35World, write: AgentWrite) => Promise<T>,
): Promise<T> {
  const w = await c35World(`${part}${name.replaceAll(/[^a-z]/gu, '')}`);
  try {
    await w.world.db.app.withBusiness(w.world.business, async (tx) => {
      await grantTo(tx, w.admin, 'manage', undefined, false, 'access');
    });
    return await run(w, await readyWrite(w, name));
  } finally {
    await w.world.drop();
  }
}

describe.skipIf(serverUrl === undefined)('an agent’s review write and access.end', () => {
  it.each(WRITE_NAMES)(
    '%s paused as it holds its task, and access.end of its person, settle with no deadlock',
    async (name) => {
      const seen = await inWorld('end', name, async (w, write) => await raced(w, name, write));
      expect(seen).toStrictEqual({
        held: true,
        written: REFUSED[name],
        ended: 'not-a-refusal',
        deadlocks: [],
        kept: { before: seen.kept.before, after: seen.kept.before },
        trail: { events: ['refused'], registered: 1 },
      });
    },
    120_000,
  );

  it.each(WRITE_NAMES)(
    '%s that steps back lets its task go: access.end answers while the write is still open',
    async (name) => {
      const seen = await inWorld(
        'free',
        name,
        async (w, write) => await racedAndStopped(w, name, write),
      );
      expect(seen).toStrictEqual({
        ended: 'not-a-refusal',
        writer: 'idle in transaction',
        written: REFUSED[name],
        deadlocks: [],
      });
    },
    120_000,
  );
});
