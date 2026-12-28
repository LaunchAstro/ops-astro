// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C expiry: two client-login invites whose expiry sets are each other's lapsed invitations both apply with no deadlock, and each lapsed invitation is expired once with one audit event
/* eslint-disable max-lines, no-await-in-loop, max-lines-per-function -- a wait polls the database in turn; the schedule keeps its interleaving in one place */
//
// Two client-login invites at once whose expiry sets are the same two lapsed
// invitations, each reached by the other route: one invite's address is the
// lapsed row of the other's client, and its client's lapsed row is at the
// other's address. Each invite expires its address's lapsed rows and its
// client's in one statement, before any audit event takes the chain, so the
// second waits on the first's rows holding none of its own: no deadlock (each
// invite runs once, never retried), both invites applied, and each lapsed
// invitation expired once, by the worker, with one audit event. Every name and
// address is made up.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { createStatementLog } from '../../packages/core-records/src/tenancy/statements.ts';
import { enrol as enrolMember } from '../commands/fixture.ts';
import {
  addressFor,
  c,
  codeOf,
  inviteLogin,
  newClient,
  newContact,
  noDatabase,
  shareAt,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { act, within } from './c39-c-race-world.ts';
import { latch, one } from './enrolment-accept-world.ts';

useClientLoginWorld();

/** Setup, the pause, two bounded acts, the checks and the clean-up, with room to spare. */
const BUDGET = 90_000;

/** The business's audit chain, as its trigger takes it. */
const CHAIN = 'select pg_advisory_xact_lock(hashtextextended($1::text, 0))';

/** A lock held on a connection of its own until released, and the backend holding it. */
interface Holder {
  readonly pid: number;
  release(): Promise<void>;
}

/** One statement's locks held in alpha on its own backend; released at most once. */
async function holder(sql: string, values: unknown[]): Promise<Holder> {
  const db = connect(w.db.appUrl, { max: 1 });
  const [gate, ready] = [latch(), latch()];
  let pid = 0;
  const done = db.withBusiness(w.alpha, async (tx) => {
    await tx.query(sql, values);
    const [row] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
    pid = row?.pid ?? 0;
    ready.open();
    await gate.opened;
  });
  try {
    await Promise.race([ready.opened, done]);
  } catch (failed) {
    // A statement that never took its locks leaves no connection behind.
    await db.close();
    throw failed;
  }
  let gone: Promise<void> | undefined;
  return {
    pid,
    release: async () =>
      await (gone ??= (async () => {
        gate.open();
        try {
          await done;
        } finally {
          await db.close();
        }
      })()),
  };
}

/**
 * Every clean-up step, in order, whichever of them fails: a holder whose backend died still lets
 * the next one go and the connections close. The first failure is thrown after the last step,
 * unless the case already failed, whose own failure is the one to read.
 */
async function cleanUp(
  steps: readonly (() => Promise<unknown>)[],
  caseFailed = false,
): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (failed) {
      failures.push(failed);
    }
  }
  if (failures.length > 0 && !caseFailed) throw failures[0];
}

/**
 * An act's connection: one backend, so its pid is the act's, and every statement it sent kept.
 * It joins `opened` before its first statement, so whoever opened it closes it whatever happens.
 */
async function actor(opened: Database[]): Promise<{ readonly db: Database; readonly pid: number }> {
  const db = connect(w.db.appUrl, { max: 1, log: createStatementLog() });
  opened.push(db);
  const pid = await db.withBusiness(w.alpha, async (tx) => {
    const [row] = await tx.query<{ pid: number }>('select pg_backend_pid() as pid');
    return row?.pid ?? 0;
  });
  return { db, pid };
}

interface Wait {
  readonly pid: number;
  /** The business's audit chain, its worker key, a row, or another lock. */
  readonly on: string;
  readonly by: readonly number[];
}

interface Look {
  readonly waits: readonly Wait[];
  /** Who holds the business's worker key. */
  readonly worker: readonly number[];
}

/** Every waiting backend of this database, what it waits on and who blocks it, in one look. */
async function look(): Promise<Look> {
  const rows = await w.db.admin.execute<{
    pid: number;
    on: string;
    by: number[];
    granted: boolean;
  }>(
    `select l.pid, l.granted, pg_blocking_pids(l.pid) as by,
            case when l.locktype = 'advisory'
                  and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1::text, 0)
                 then 'chain'
                 when l.locktype = 'advisory'
                  and ((l.classid::bigint << 32) | l.objid::bigint)
                      = hashtextextended('worker-actor:' || $1::text, 0)
                 then 'worker'
                 when l.locktype in ('transactionid', 'tuple') then 'row'
                 else l.locktype end as on
       from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where a.datname = current_database() and (not l.granted or l.locktype = 'advisory')`,
    [w.alpha],
  );
  return {
    waits: rows
      .filter((row) => !row.granted)
      .map(({ pid, on, by }) => ({ pid, on, by: by.toSorted((m, n) => m - n) }))
      .toSorted((m, n) => m.pid - n.pid),
    worker: rows.filter((row) => row.granted && row.on === 'worker').map((row) => row.pid),
  };
}

/** The look once at least `n` backends wait. */
async function blocked(n: number): Promise<Look> {
  for (let tries = 0; tries < 400; tries += 1) {
    const seen = await look();
    if (seen.waits.length >= n) return seen;
    await delay(25);
  }
  throw new Error(`NEVER_WAITED: wanted ${String(n)} waiting backends`);
}

/** Client backends of this database other than the asker's own. */
const sessions = async (): Promise<number> =>
  (
    await one<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = current_database() and backend_type = 'client backend'
          and pid <> pg_backend_pid()`,
      [],
    )
  ).n;

/** The client backends once they are back to `count`, or as many as there are after a bound. */
async function sessionsBackTo(count: number): Promise<number> {
  let now = await sessions();
  for (let tries = 0; tries < 80 && now !== count; tries += 1) {
    await delay(25);
    now = await sessions();
  }
  return now;
}

/** Whether nobody holds `key`'s lock now (a try that is let go at once). */
const keyFree = async (key: string): Promise<boolean> =>
  (
    await one<{ got: boolean }>(
      'select pg_try_advisory_xact_lock(hashtextextended($1::text, 0)) as got',
      [key],
    )
  ).got;

/** How many attempts a connection's command ran: one, unless a deadlock retried it. */
const attemptsOn = (database: Database): number =>
  database.log.entries.filter((entry) => /^savepoint command_attempt;?$/iu.test(entry.text.trim()))
    .length;

/** How many expiry statements a connection sent. */
const expiriesSentOn = (database: Database): number =>
  database.log.entries.filter((entry) =>
    /^update invitations set state = 'expired'/iu.test(entry.text.trim()),
  ).length;

/** A client invitation of the administrator's, lapsed a minute ago; answers its id. */
async function lapsedInvitation(clientId: string, address: string): Promise<string> {
  const personId = await newContact(w.alpha, clientId, address);
  const made = await inviteLogin(c.admin, { clientId, personId });
  expect(codeOf(made), 'the invitation to lapse').toBe('applied');
  const id = String((made as { recordId?: unknown }).recordId);
  await w.db.admin.execute(
    `update invitations set expires_at = now() - interval '1 minute'
      where business_id = $1 and id = $2`,
    [w.alpha, id],
  );
  return id;
}

/** An invitation's state, and the kind of actor behind each expiry event naming it. */
const expiryOf = async (id: string): Promise<{ state: string; events: string[] }> =>
  await one(
    `select i.state,
            array(select ac.kind from audit_events a
                    join actors ac on ac.business_id = a.business_id and ac.id = a.actor_id
                   where a.business_id = i.business_id and a.subject_record_id = i.id
                     and a.command = 'invitation.expire') as events
       from invitations i where i.business_id = $1 and i.id = $2`,
    [w.alpha, id],
  );

/** The client's pending invitations, by address. */
const pendingAt = async (clientId: string): Promise<readonly string[]> =>
  (
    await w.db.admin.execute<{ address: string }>(
      `select address from invitations
        where business_id = $1 and client_id = $2 and state = 'pending' order by 1`,
      [w.alpha, clientId],
    )
  ).map((row) => row.address);

describe.skipIf(noDatabase)("two client-login invites whose expiry sets are each other's", () => {
  it(
    'both apply once each with no deadlock while the chain is held, and each lapsed invitation is expired once by the worker',
    async () => {
      const [p, q] = [addressFor('mirror-p'), addressFor('mirror-q')];
      const [x, y] = [await newClient(w.alpha), await newClient(w.alpha)];
      // At X's address-to-be Q, and at Y's address-to-be P: each invite's two routes cross.
      const atX = await lapsedInvitation(x, q);
      const atY = await lapsedInvitation(y, p);
      const [toX, toY] = [await newContact(w.alpha, x, p), await newContact(w.alpha, y, q)];
      // A second teammate, so the two invites take different account limits.
      const lead = await enrolMember(w.db.app, w.alpha, 'Rae Client Lead');
      await shareAt(lead, y);

      const opened: Database[] = [];
      let chain: Holder | undefined;
      let settled: Promise<PromiseSettledResult<unknown>[]> | undefined;
      let caseFailed = false;
      try {
        const [a, b] = [await actor(opened), await actor(opened)];
        chain = await holder(CHAIN, [w.alpha]);
        // Settled from the start, so a failure is held for the checks, never unhandled.
        settled = Promise.allSettled([
          act(a.db, w.alpha, c.admin, 'client_login.invite', { clientId: x, contactRecordId: toX }),
          act(b.db, w.alpha, lead, 'client_login.invite', { clientId: y, contactRecordId: toY }),
        ]);
        const seen = await blocked(2);
        await chain.release();
        const outcomes = await within(settled, 'two invites');

        // Whichever went first holds both lapsed rows and the worker key, and waits on the
        // held chain; the other waits on a row of the first's statement, holding none.
        const first = seen.waits.find((wait) => wait.on === 'chain')?.pid ?? -1;
        const second = first === a.pid ? b.pid : a.pid;
        expect.soft([a.pid, b.pid], 'the invite on the chain is one of the two').toContain(first);
        expect.soft(seen, 'the pause, with the chain held').toStrictEqual({
          waits: [
            { pid: first, on: 'chain', by: [chain.pid] },
            { pid: second, on: 'row', by: [first] },
          ].toSorted((m, n) => m.pid - n.pid),
          worker: [first],
        });
        expect
          .soft([attemptsOn(a.db), attemptsOn(b.db)], 'no deadlock: each invite ran once')
          .toStrictEqual([1, 1]);
        expect
          .soft([expiriesSentOn(a.db), expiriesSentOn(b.db)], 'one expiry statement each')
          .toStrictEqual([1, 1]);
        expect(
          outcomes.map((outcome) =>
            outcome.status === 'fulfilled'
              ? codeOf(outcome.value as never)
              : String(outcome.reason),
          ),
          'both invites apply',
        ).toStrictEqual(['applied', 'applied']);
      } catch (failed) {
        caseFailed = true;
        throw failed;
      } finally {
        await cleanUp(
          [
            async () => await chain?.release(),
            async () => {
              if (settled !== undefined) await within(settled, 'the invites, drained');
            },
            ...opened.map((db) => async () => await db.close()),
          ],
          caseFailed,
        );
      }
      expect(await expiryOf(atX)).toStrictEqual({ state: 'expired', events: ['worker'] });
      expect(await expiryOf(atY)).toStrictEqual({ state: 'expired', events: ['worker'] });
      expect(await pendingAt(x)).toStrictEqual([p]);
      expect(await pendingAt(y)).toStrictEqual([q]);
    },
    BUDGET,
  );

  it('a lock holder whose statement fails closes its connection, so a failed setup leaves none behind', async () => {
    const before = await sessions();
    await expect(holder('select 1 / 0', [])).rejects.toThrow(/division by zero/u);
    expect(await sessionsBackTo(before), 'client backends after the failed hold').toBe(before);
  });

  it('the clean-up runs every step when a holder dies before its release, so no lock or connection is left', async () => {
    const before = await sessions();
    const key = `clean-up:${randomUUID()}`;
    const other = await holder(CHAIN, [key]);
    const chain = await holder(CHAIN, [w.alpha]);
    const spare = connect(w.db.appUrl, { max: 1 });
    try {
      await spare.withBusiness(w.alpha, async (tx) => await tx.query('select 1'));
      await w.db.admin.execute('select pg_terminate_backend($1)', [chain.pid]);
      await expect(
        cleanUp([
          async () => await chain.release(),
          async () => await other.release(),
          async () => await spare.close(),
        ]),
        'the dead holder fails its release',
      ).rejects.toThrow();
      expect(await keyFree(key), 'the next holder let go of its lock').toBe(true);
      expect(await sessionsBackTo(before), 'client backends after the clean-up').toBe(before);
    } finally {
      await other.release().catch(() => null);
      await spare.close();
    }
  });
});
