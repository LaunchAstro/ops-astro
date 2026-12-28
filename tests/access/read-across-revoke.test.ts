// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C read window: a client login's read, or the live channel's recheck, stopped after its login resolved while the login is revoked and its person given grants again is refused as ended, never served on what came after the ending
/* eslint-disable max-lines-per-function -- each schedule keeps its steps in one place */
//
// A read resolves its login, then judges its grants in later statements of the
// same read-committed transaction, each seeing what committed before it began.
// Here a client login's read, and the live channel's recheck of it, are stopped
// after the login resolved and before the read judged it, while the login is
// revoked and its person is given another login. Let go, the ended login is
// refused as ended, its audit row a refusal naming no record, and never served
// on what its person was given after it ended; the new login is served. Every
// name and address is made up.

import { describe, expect, it } from 'vitest';
import {
  admitReads,
  executeRead,
  type ReadRequest,
} from '../../packages/core-commands/src/index.ts';
import { isCommandRefusal, type Database } from '../../packages/core-records/src/index.ts';
import type { Member } from '../commands/fixture.ts';
import { codeOf, noDatabase, placed, readAs, useClientLoginWorld } from './c39-c-world.ts';
import type { Placed } from './c39-c-world.ts';
import { addressFor } from './c39-t-world.ts';
import { one } from './enrolment-accept-world.ts';
import { acceptedAt, cardAddress, revoked } from './c39-c-reinvite-world.ts';
import { ATTEMPT_ROW, FIRST_READ_STATEMENT, stoppedRead } from './read-stop-world.ts';

useClientLoginWorld();

const questionnaire = (at: Placed): ReadRequest =>
  ({ read: 'questionnaire.get', clientId: at.clientId }) as ReadRequest;

/**
 * The login's questionnaire read, stopped where a later login can still commit: before its
 * resolved attempt's row, which holds its person's row against another login's accept until the
 * read ends.
 */
const stoppedQuestionnaire = (login: Member, at: Placed) =>
  stoppedRead(
    { text: ATTEMPT_ROW },
    async (db: Database) =>
      codeOf((await executeRead(db, at.business, login.presented, questionnaire(at))) as never),
    'the questionnaire read',
  );

/**
 * The live channel's recheck of the same read, twice in one batch, which records no attempt:
 * stopped at its first statement after resolution. The one answer for the batch, or the first
 * admission's.
 */
const stoppedRecheck = (login: Member, at: Placed) =>
  stoppedRead(
    { text: FIRST_READ_STATEMENT },
    async (db: Database) => {
      const admitted = await admitReads(
        db,
        at.business,
        login.presented,
        [questionnaire(at), questionnaire(at)],
        'recheck',
      );
      const first = isCommandRefusal(admitted) ? admitted : admitted[0];
      return first !== undefined && isCommandRefusal(first) ? first.code : 'applied';
    },
    'the recheck',
  );

/** The last questionnaire read the login's acting identity was audited for. */
const lastReadAudit = async (login: Member) =>
  await one<{ outcome: string; refusal_code: string | null; subject_record_id: string | null }>(
    `select outcome, refusal_code, subject_record_id from audit_events
      where actor_id = $1 and command = 'questionnaire.get'
      order by seq desc limit 1`,
    [login.actorId],
  );

/** The person's card corrected and a second login of theirs invited, accepted and made. */
async function nextLogin(at: Placed, first: Member): Promise<Member> {
  expect(await cardAddress(at, addressFor('after-revoke'))).toBe('applied');
  const second = await acceptedAt(at);
  expect(second.login.personId).toBe(first.personId);
  expect(second.login.actorId).not.toBe(first.actorId);
  return second.login;
}

describe.skipIf(noDatabase)(
  "a client login's read stopped after it resolved, across a revoke",
  () => {
    it('refuses the read as ended when its person’s next login commits before it is let go', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const read = stoppedQuestionnaire(first.login, at);
      await read.reached;
      expect(await revoked(at)).toBe('applied');
      const second = await nextLogin(at, first.login);
      read.letGo();
      expect(await read.answer).toBe('AUTH_ACCESS_ENDED');
      expect(await lastReadAudit(first.login)).toStrictEqual({
        outcome: 'refused',
        refusal_code: 'AUTH_ACCESS_ENDED',
        subject_record_id: null,
      });
      const served = await readAs(second, at.business, 'questionnaire.get', {
        clientId: at.clientId,
      });
      expect(codeOf(served)).toBe('applied');
    });

    it('refuses the live channel’s recheck as ended, once for the batch, when its person’s next login commits before it is let go', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const recheck = stoppedRecheck(first.login, at);
      await recheck.reached;
      expect(await revoked(at)).toBe('applied');
      await nextLogin(at, first.login);
      recheck.letGo();
      expect(await recheck.answer).toBe('AUTH_ACCESS_ENDED');
    });

    it('answers a read stopped across the revoke alone as ended', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const read = stoppedQuestionnaire(first.login, at);
      await read.reached;
      expect(await revoked(at)).toBe('applied');
      read.letGo();
      expect(await read.answer).toBe('AUTH_ACCESS_ENDED');
    });

    it('serves a read stopped and let go with nothing between', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const read = stoppedQuestionnaire(first.login, at);
      await read.reached;
      read.letGo();
      expect(await read.answer).toBe('applied');
      expect(await lastReadAudit(first.login)).toMatchObject({
        outcome: 'applied',
        refusal_code: null,
      });
    });
  },
);
