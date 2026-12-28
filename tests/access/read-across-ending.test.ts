// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C58 read window: a teammate's read, the task stream's admission at the door and on recheck, and the board's join, stopped at their grant reads while the teammate's access is ended and a task shared with them, are refused as ended, never served on the share
/* eslint-disable max-lines-per-function -- each schedule keeps its steps in one place */
//
// A teammate's read, the live channel's admission of their task stream at the
// door and on recheck, and the board's join, each stopped after the login
// resolved and at the statement that counts grants, while the teammate's
// access is ended and a task is then shared with their person. A share needs
// no membership, so the person holds a live read grant again. Let go, the
// ended login is refused as ended, never served, admitted or joined on the
// share; a join left with no grant at all is refused as ended too. Every name
// is made up.

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  admitReads,
  executeRead,
  joinLiveBoard,
  type ReadRequest,
} from '../../packages/core-commands/src/index.ts';
import { shareRecord } from '../../packages/core-records/src/authority/shares.ts';
import { isCommandRefusal, type Database } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { as, c, codeOf, noDatabase, useClientLoginWorld, w } from './c39-c-world.ts';
import { CAPABILITIES, GRANT_CHECK, stoppedRead, type Stop } from './read-stop-world.ts';

useClientLoginWorld();

/** Holds `share` on tasks: the share's sharer. */
let lead: Member;
beforeAll(async () => {
  lead = await enrol(w.db.app, w.alpha, 'Lee Lead');
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, lead, 'share');
  });
});

/** A member of alpha who reads every task there. */
async function teammate(): Promise<Member> {
  const member = await enrol(w.db.app, w.alpha, `Tam Teammate ${randomUUID().slice(0, 6)}`);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, member, 'read');
  });
  return member;
}

/** The teammate's access ended by the administrator, then (unless `share` is false) the world's task shared with them. */
async function endedThenShared(member: Member, share = true): Promise<void> {
  expect(codeOf(await as(c.admin, 'access.end', { holderId: member.personId }))).toBe('applied');
  if (!share) return;
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    const shared = await shareRecord(tx, lead, {
      collection: 'task',
      recordId: w.task,
      personId: member.personId,
    });
    expect(shared.ok).toBe(true);
  });
}

const execution = (recordId: string): ReadRequest =>
  ({ read: 'task.execution', recordId }) as ReadRequest;

const stoppedExecution = (member: Member) =>
  stoppedRead(
    { text: GRANT_CHECK },
    async (db: Database) =>
      codeOf((await executeRead(db, w.alpha, member.presented, execution(w.task))) as never),
    'the task.execution read',
  );

/** The task stream's admission of two requests, stopped at the second one's grant check. */
const stoppedAdmission = (member: Member, at: 'door' | 'recheck') =>
  stoppedRead(
    { text: GRANT_CHECK, nth: 2 } satisfies Stop,
    async (db: Database) => {
      const admitted = await admitReads(
        db,
        w.alpha,
        member.presented,
        [execution(w.task), execution(w.task)],
        at,
      );
      if (isCommandRefusal(admitted)) return admitted.code;
      return admitted.map((one) => (isCommandRefusal(one) ? one.code : 'applied')).join(',');
    },
    `the ${at} admission`,
  );

describe.skipIf(noDatabase)(
  "a teammate's read stopped at its grant check, across their ending and a share",
  () => {
    it('refuses the task.execution read as ended', async () => {
      const member = await teammate();
      const read = stoppedExecution(member);
      await read.reached;
      await endedThenShared(member);
      read.letGo();
      expect(await read.answer).toBe('AUTH_ACCESS_ENDED');
    });

    for (const at of ['door', 'recheck'] as const) {
      it(`refuses the task stream's ${at} admission as ended, once for the batch`, async () => {
        const member = await teammate();
        const admission = stoppedAdmission(member, at);
        await admission.reached;
        await endedThenShared(member);
        admission.letGo();
        expect(await admission.answer).toBe('AUTH_ACCESS_ENDED');
      });
    }

    for (const share of [true, false]) {
      it(`refuses the board's join as ended, ${share ? 'a share' : 'nothing'} after the ending`, async () => {
        const member = await teammate();
        const join = stoppedRead(
          { text: CAPABILITIES },
          async (db: Database) => {
            const joined = await joinLiveBoard(db, w.alpha, member.presented);
            return isCommandRefusal(joined) ? joined.code : 'applied';
          },
          "the board's join",
        );
        await join.reached;
        await endedThenShared(member, share);
        join.letGo();
        expect(await join.answer).toBe('AUTH_ACCESS_ENDED');
      });
    }

    it('serves the task.execution read stopped and let go with nothing between', async () => {
      const member = await teammate();
      const read = stoppedExecution(member);
      await read.reached;
      read.letGo();
      expect(await read.answer).toBe('applied');
    });
  },
);
