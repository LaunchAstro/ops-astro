// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite invariant isolation: C39-C expiry: the worker's sweep skips a lapsed client invitation an act holds, waits on the audit chain with no row wait, and the next pass ends it with one audit event
/* eslint-disable max-lines, no-await-in-loop, max-lines-per-function -- a wait polls the database in turn; the schedule keeps its interleaving in one place */
//
// The worker's expiry sweep meets a lapsed client invitation an act holds. It
// skips that row (`skip locked`), ends the other lapsed one, and waits on the
// audit chain with no wait on the held row, before or after it takes the
// chain: the pass ends while the act still holds the row, which it leaves
// exactly as it was. The next pass ends it, by the worker, with one audit
// event, and a pass after that finds nothing. Every name and address is made
// up.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { expireInvitations } from '../../packages/core-commands/src/commands/invitations.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import {
  c,
  codeOf,
  inviteLogin,
  noDatabase,
  placed,
  useClientLoginWorld,
  w,
} from './c39-c-world.ts';
import { within } from './c39-c-race-world.ts';
import { latch, one } from './enrolment-accept-world.ts';

useClientLoginWorld();

/** Setup, the pause, three bounded passes, the checks and the clean-up, with room to spare. */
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
 * The sweep's connection: one backend, so its pid is the pass's. It joins `opened` before its
 * first statement, so whoever opened it closes it whatever happens.
 */
async function sweeper(
  opened: Database[],
): Promise<{ readonly db: Database; readonly pid: number }> {
  const db = connect(w.db.appUrl, { max: 1 });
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

/** Every waiting backend of this database, what it waits on and who blocks it, in one look. */
async function waits(): Promise<readonly Wait[]> {
  const rows = await w.db.admin.execute<Wait>(
    `select l.pid, pg_blocking_pids(l.pid) as by,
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
      where a.datname = current_database() and not l.granted`,
    [w.alpha],
  );
  return rows
    .map(({ pid, on, by }) => ({ pid, on, by: by.toSorted((m, n) => m - n) }))
    .toSorted((m, n) => m.pid - n.pid);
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

/** The look once a backend waits. */
async function blocked(): Promise<readonly Wait[]> {
  for (let tries = 0; tries < 400; tries += 1) {
    const seen = await waits();
    if (seen.length > 0) return seen;
    await delay(25);
  }
  throw new Error('NEVER_WAITED: the pass never waited');
}

/** A client invitation of the administrator's at a new client, lapsed a minute ago; answers its id. */
async function lapsedInvitation(): Promise<string> {
  const made = await inviteLogin(c.admin, await placed(w.alpha));
  expect(codeOf(made), 'the invitation to lapse').toBe('applied');
  const id = String((made as { recordId?: unknown }).recordId);
  await w.db.admin.execute(
    `update invitations set expires_at = now() - interval '1 minute'
      where business_id = $1 and id = $2`,
    [w.alpha, id],
  );
  return id;
}

interface Expiry {
  readonly state: string;
  readonly revision: number;
  readonly ended: boolean;
  /** The kind of actor behind each expiry event naming the invitation. */
  readonly events: readonly string[];
}

/** An invitation's state, revision, whether it ended, and its expiry events. */
const expiryOf = async (id: string): Promise<Expiry> =>
  await one<{ state: string; revision: number; ended: boolean; events: string[] }>(
    `select i.state, i.revision::int as revision, i.ended_at is not null as ended,
            array(select ac.kind from audit_events a
                    join actors ac on ac.business_id = a.business_id and ac.id = a.actor_id
                   where a.business_id = i.business_id and a.subject_record_id = i.id
                     and a.command = 'invitation.expire') as events
       from invitations i where i.business_id = $1 and i.id = $2`,
    [w.alpha, id],
  );

describe.skipIf(noDatabase)('the expiry sweep beside an act holding a lapsed invitation', () => {
  it(
    'skips the held row, waits on the chain and on no row, and the next pass ends it by the worker with one audit event',
    async () => {
      const [held, free] = [await lapsedInvitation(), await lapsedInvitation()];
      const before = await expiryOf(held);
      expect(before).toMatchObject({ state: 'pending', ended: false, events: [] });
      const opened: Database[] = [];
      let acting: Holder | undefined;
      let chain: Holder | undefined;
      let pass: Promise<PromiseSettledResult<readonly string[]>> | undefined;
      let caseFailed = false;
      try {
        const sweep = await sweeper(opened);
        // An act's lock on the invitation's row: it ends nothing, and holds the row to its commit.
        acting = await holder(
          'select id from invitations where business_id = $1 and id = $2 for update',
          [w.alpha, held],
        );
        chain = await holder(CHAIN, [w.alpha]);
        // Settled from the start, so a failure is held for the checks, never unhandled.
        pass = expireInvitations(sweep.db, w.alpha).then(
          (value) => ({ status: 'fulfilled', value }) as const,
          (reason: unknown) => ({ status: 'rejected', reason }) as const,
        );
        expect(
          await blocked(),
          'the pass waits on the held chain, never on the held row',
        ).toStrictEqual([{ pid: sweep.pid, on: 'chain', by: [chain.pid] }]);
        await chain.release();
        // Ended while the act still holds its row: it never waited on that row after the chain.
        expect(await within(pass, 'the pass beside the act')).toStrictEqual({
          status: 'fulfilled',
          value: [free],
        });
        expect(await expiryOf(held), 'the held row is left as it was').toStrictEqual(before);
        expect(await expiryOf(free)).toStrictEqual({
          state: 'expired',
          revision: before.revision + 1,
          ended: true,
          events: ['worker'],
        });
        await acting.release();
        expect(await within(expireInvitations(sweep.db, w.alpha), 'the next pass')).toStrictEqual([
          held,
        ]);
        expect(await within(expireInvitations(sweep.db, w.alpha), 'a pass after')).toStrictEqual(
          [],
        );
      } catch (failed) {
        caseFailed = true;
        throw failed;
      } finally {
        await cleanUp(
          [
            async () => await chain?.release(),
            async () => await acting?.release(),
            async () => {
              if (pass !== undefined) await within(pass, 'the pass, drained');
            },
            ...opened.map((db) => async () => await db.close()),
          ],
          caseFailed,
        );
      }
      expect(await expiryOf(held)).toStrictEqual({
        state: 'expired',
        revision: before.revision + 1,
        ended: true,
        events: ['worker'],
      });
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
