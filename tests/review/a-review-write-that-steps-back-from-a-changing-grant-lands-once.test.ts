// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant: #3822: an agent's review write that meets a grant being changed lets its task go, waits, and lands once, with one audit event, one register row and nothing of its first try.
//
// #3822: an agent's review write that meets a grant being changed, after it has
// written and holds its task, goes back to its savepoint, lets the task go,
// waits for the grant and does its work once more. Here the change is itself
// rolled back, so the second try lands: one revision, one capture pair or one
// verdict, counted once, with one audit event and one register row, and
// nothing of the first try beside them.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { databaseUrlFromEnvironment } from '../support/fresh-database.ts';
import { hold, waitingOn } from '../support/lock-waits.ts';
import { c35World, type C35World } from './c35-world.ts';
import {
  keptBy,
  readyWrite,
  sendWrite,
  trailOf,
  waitsForGrants,
  watched,
  WRITE_NAMES,
} from './agent-write-races.ts';

const serverUrl = databaseUrlFromEnvironment();
if (serverUrl === undefined) console.warn('#3822 one landing: DATABASE_URL is unset.');

let w: C35World;

beforeAll(async () => {
  if (serverUrl !== undefined) w = await c35World('stepsbackonce');
}, 120_000);
afterAll(async () => {
  if (serverUrl !== undefined) await w.world.drop();
});

/** What each write adds once. */
const ONCE: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'review.open': { revisions: 1, counted: 1, captures: 0, verdicts: 0 },
  'review.capture': { revisions: 0, counted: 0, captures: 2, verdicts: 0 },
  'review.record_run_review': { revisions: 0, counted: 0, captures: 0, verdicts: 1 },
};

/** ava's grants held `for update` by a transaction that then rolls back, changing nothing. */
const changing = async () =>
  await hold(
    w.world.db.appUrl,
    w.world.business,
    async (tx) => {
      await tx.query(
        `select 1 from public.grants g
          where g.business_id = $1 and g.collection = 'review' and g.action = 'write'
            and g.subject_id in ($2, $3)
          order by g.id
            for update`,
        [tx.businessId, w.ava.personId, w.ava.actorId],
      );
    },
    'rollback',
  );

/** Whether nobody holds the task: a lock no other hold allows is there for the taking. */
async function taskIsFree(taskId: string): Promise<boolean> {
  const rows = await w.world.db.admin.execute(
    'select 1 from public.records where id = $1 for update skip locked',
    [taskId],
  );
  return rows.length === 1;
}

describe.skipIf(serverUrl === undefined)(
  'an agent’s review write and a grant left as it was',
  () => {
    it.each(WRITE_NAMES)(
      '%s steps back once, holds no task while it waits, and lands once',
      async (name) => {
        const write = await readyWrite(w, name);
        const waits: string[] = [];
        const agent = watched(w, {
          before: async (sql) => {
            if (waitsForGrants(sql)) waits.push(sql);
            await Promise.resolve();
          },
        });
        const before = await keptBy(w);
        const change = await changing();
        const { operationId, answered } = sendWrite(w, write, agent.database);
        let free: boolean | undefined;
        try {
          await waitingOn(w.world.db.admin, 'transactionid', 'from public.grants g');
          free = waits.length === 1 && (await taskIsFree(write.taskId));
        } finally {
          await change.letGo();
        }
        try {
          const written = await answered;
          const after = await keptBy(w);
          expect({
            written,
            free,
            faults: agent.faults,
            added: Object.fromEntries(
              Object.entries(after).map(([key, count]) => [key, count - (before[key] ?? 0)]),
            ),
            trail: await trailOf(w, operationId),
          }).toStrictEqual({
            written: 'not-a-refusal',
            free: true,
            faults: ['55P03'],
            added: ONCE[name],
            trail: { events: ['applied'], registered: 1 },
          });
        } finally {
          await agent.database.close();
        }
      },
    );
  },
);
