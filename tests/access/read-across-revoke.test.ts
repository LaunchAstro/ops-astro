// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function -- each schedule keeps its steps in one place */
//
// A read resolves its login, then judges its grants in later statements of the
// same read-committed transaction, each seeing what committed before it began.
// Here a client login's read, and the live channel's recheck, are stopped
// after the login resolved and before the read judged it, while the
// login is revoked and its person is then given grants again through another
// login. Let go, the ended login is refused as
// ended and its audit row says so; it is never served on what its person was
// given after it ended. Every name and address is made up.

import { describe, expect, it } from 'vitest';
import {
  admitReads,
  executeRead,
  type ReadRequest,
} from '../../packages/core-commands/src/index.ts';
import {
  connect,
  isCommandRefusal,
  type Database,
  type TransactionQuery,
} from '../../packages/core-records/src/index.ts';
import type { Member } from '../commands/fixture.ts';
import { codeOf, noDatabase, placed, useClientLoginWorld, w } from './c39-c-world.ts';
import type { Placed } from './c39-c-world.ts';
import { addressFor } from './c39-t-world.ts';
import { latch, one } from './enrolment-accept-world.ts';
import { acceptedAt, cardAddress, revoked } from './c39-c-reinvite-world.ts';
import { within } from './c39-c-race-world.ts';

useClientLoginWorld();

/**
 * Where each door is stopped: after its login has resolved, at the last point a later grant can
 * still commit. A read records its resolved attempt next, and that row holds its person's row
 * against the accept of another login until the read ends; the live channel's recheck records
 * nothing, so it is stopped at its first statement after resolution (the system field keys).
 */
const STOP_AT = {
  read: 'insert into public.authentication_attempts',
  recheck: "write_mode = 'system' and deactivated_at is null",
} as const;

/** Every transaction of `db` with its query stopped before the first statement carrying `at`. */
function stoppedBefore(
  db: Database,
  at: string,
  reached: () => void,
  gate: Promise<void>,
): Database {
  let stopped = false;
  const stopping = (tx: TransactionQuery): TransactionQuery => ({
    businessId: tx.businessId,
    query: async <Row>(text: string, parameters?: readonly unknown[]) => {
      if (!stopped && text.includes(at)) {
        stopped = true;
        reached();
        await gate;
      }
      return await tx.query<Row>(text, parameters);
    },
    savepoint: async (work) => await tx.savepoint(async (inner) => await work(stopping(inner))),
  });
  return {
    log: db.log,
    close: async () => await db.close(),
    withBusiness: async (business, run, options) =>
      await db.withBusiness(business, async (tx) => await run(stopping(tx)), options),
  };
}

type Door = 'read' | 'recheck';

/**
 * The login's questionnaire read (or the live channel's recheck of it), on a connection of its
 * own, stopped after its login resolved until `letGo`: its answer's code once let go.
 */
function stoppedRead(login: Member, at: Placed, door: Door) {
  const [reached, gate] = [latch(), latch()];
  const db = connect(w.db.appUrl);
  const stopped = stoppedBefore(db, STOP_AT[door], reached.open, gate.opened);
  const request = { read: 'questionnaire.get', clientId: at.clientId } as ReadRequest;
  let answered = false;
  const asked = async (): Promise<string> => {
    if (door === 'read') {
      return codeOf((await executeRead(stopped, at.business, login.presented, request)) as never);
    }
    const admitted = await admitReads(stopped, at.business, login.presented, [request], 'recheck');
    const first = isCommandRefusal(admitted) ? admitted : admitted[0];
    return first !== undefined && isCommandRefusal(first) ? first.code : 'applied';
  };
  const answer = within(
    asked().finally(() => {
      answered = true;
    }),
    door,
  ).finally(async () => await db.close());
  return {
    answer,
    // A read that answers without stopping fails here, rather than waiting out the bound.
    reached: within(
      Promise.race([
        reached.opened,
        answer.then((code) => {
          throw new Error(`NEVER_STOPPED: the read answered ${code} first`);
        }),
      ]),
      'reaching the read',
    ),
    letGo: () => {
      expect(answered, 'the read waited at the stop').toBe(false);
      gate.open();
    },
  };
}

/** The last questionnaire read the login's acting identity was audited for. */
const lastReadAudit = async (login: Member) =>
  await one<{ outcome: string; refusal_code: string | null }>(
    `select outcome, refusal_code from audit_events
      where actor_id = $1 and command = 'questionnaire.get'
      order by seq desc limit 1`,
    [login.actorId],
  );

/** The person's card corrected and a second login of theirs invited, accepted and made. */
async function nextLogin(at: Placed, first: Member): Promise<void> {
  expect(await cardAddress(at, addressFor('after-revoke'))).toBe('applied');
  const second = await acceptedAt(at);
  expect(second.login.personId).toBe(first.personId);
}

describe.skipIf(noDatabase)(
  "a client login's read stopped after it resolved, across a revoke",
  () => {
    it('refuses the read as ended when its person’s next login commits before it is let go', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const read = stoppedRead(first.login, at, 'read');
      await read.reached;
      expect(await revoked(at)).toBe('applied');
      await nextLogin(at, first.login);
      read.letGo();
      expect(await read.answer).toBe('AUTH_ACCESS_ENDED');
      expect(await lastReadAudit(first.login)).toStrictEqual({
        outcome: 'refused',
        refusal_code: 'AUTH_ACCESS_ENDED',
      });
    });

    it('refuses the live channel’s recheck as ended when its person’s next login commits before it is let go', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const recheck = stoppedRead(first.login, at, 'recheck');
      await recheck.reached;
      expect(await revoked(at)).toBe('applied');
      await nextLogin(at, first.login);
      recheck.letGo();
      expect(await recheck.answer).toBe('AUTH_ACCESS_ENDED');
    });

    it('answers a read stopped across the revoke alone as ended', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const read = stoppedRead(first.login, at, 'read');
      await read.reached;
      expect(await revoked(at)).toBe('applied');
      read.letGo();
      expect(await read.answer).toBe('AUTH_ACCESS_ENDED');
    });

    it('serves a read stopped and let go with nothing between', async () => {
      const at = await placed();
      const first = await acceptedAt(at);
      const read = stoppedRead(first.login, at, 'read');
      await read.reached;
      read.letGo();
      expect(await read.answer).toBe('applied');
      expect(await lastReadAudit(first.login)).toStrictEqual({
        outcome: 'applied',
        refusal_code: null,
      });
    });
  },
);
