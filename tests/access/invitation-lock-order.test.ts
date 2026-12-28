// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: One lock order for invitation acts across addresses, on separate connections: a resend waiting on its address or account limit lock holds no invitation row; a create of x, a two-row locker and a resend of y sharing the account limit all end with no deadlock counted; the worker's expiry sweep ends the lapsed invitation a waiting resend names; a resend queued behind another resend of the same invitation judges its lifetime after the address lock
/* eslint-disable max-lines, max-lines-per-function, no-await-in-loop -- each schedule keeps its interleaving in one place; a wait polls the database in turn */
//
// One lock order for invitation acts across addresses: every act takes its
// address's lock, then the limit locks, then invitation rows. A resend that
// waits on a limit lock holds no invitation row, so nothing that holds a row
// and then wants another can close a cycle through the account's limit lock
// with a create of another address.
//
// The deadlock proof: one inviter, two addresses x and y. A create of x holds
// the account's limit lock and waits on x's lapsed invitation, which a
// two-row locker holds while it wants y's; a resend of y waits on the
// account's limit lock. All of them end, and the database counts no
// deadlock. Beside the same create, the worker's expiry sweep ends the lapsed
// invitation a waiting resend names, since the resend holds no row. A resend
// judges its invitation's lifetime after its address lock, so one queued
// behind another resend of the same invitation sees that extension. Every
// name and address is made up.

import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { expireInvitations } from '../../packages/core-commands/src/commands/invitations.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { addressFor, c, codeOf, invite, noDatabase, useInvitationWorld, w } from './c39-t-world.ts';
import { act, holding, until, waiters, within, type Held } from './c39-c-race-world.ts';
import { latch, one } from './enrolment-accept-world.ts';

useInvitationWorld();

/** Setup, three acts, the bounded waits, the deadlock count and clean-up. */
const BUDGET = 90_000;

type Settled<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

/** Settled from the start, so a failure is kept for the checks, never unhandled. */
const settle = async <T>(work: Promise<T>): Promise<Settled<T>> =>
  await work.then(
    (value) => ({ ok: true, value }) as const,
    (reason: unknown) => ({ ok: false, reason: String(reason) }) as const,
  );

const addressLimit = (address: string): string => `limit:${w.alpha}:invitation:address:${address}`;
const accountLimit = (): string => `limit:${w.alpha}:invitation:account:${c.admin.actorId}`;

/** The advisory lock `key` held on a connection of its own until released. */
const hold = async (key: string): Promise<Held> =>
  await holding(w.alpha, 'select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);

/** The business's audit chain, as its trigger takes it. */
const holdChain = async (): Promise<Held> =>
  await holding(w.alpha, 'select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [w.alpha]);

/** Backends of this database waiting on the advisory lock `key`. */
async function waitingOn(key: string): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where a.datname = current_database() and not l.granted and l.locktype = 'advisory'
        and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)`,
    [key],
  );
  return row.n;
}

/** Polls until a backend waits on `key`; false once the bound passes. */
async function cameToWait(key: string, tries = 200): Promise<boolean> {
  for (let tried = 0; tried < tries; tried += 1) {
    if ((await waitingOn(key)) > 0) return true;
    await delay(25);
  }
  return false;
}

async function untilWaiting(key: string, step: string): Promise<void> {
  if (!(await cameToWait(key))) throw new Error(`NEVER_WAITED: ${step}`);
}

/** Once the locker holds both rows (0) or waits on one (1). */
async function lockedOrWaiting(both: Promise<void>): Promise<number> {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await Promise.race([both.then(() => true), delay(25, false)])) return 0;
    if ((await waiters('row')) > 0) return 1;
  }
  throw new Error('NEVER_WAITED: the two-row locker neither locked nor waited');
}

/** Deadlocks this database has counted: an ended backend has reported its own. */
const deadlocks = async (): Promise<number> =>
  (
    await one<{ n: number }>(
      'select deadlocks::int as n from pg_stat_database where datname = current_database()',
      [],
    )
  ).n;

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

/** The deadlocks counted once the closed connections' backends have gone and reported. */
async function deadlocksOnceGone(baseline: number): Promise<number> {
  for (let tries = 0; tries < 120 && (await sessions()) > baseline; tries += 1) {
    await delay(25);
  }
  return await deadlocks();
}

/** A team invitation of the administrator's to a new address, lapsed a minute ago. */
async function lapsed(address: string): Promise<string> {
  const id = await invite(c.admin, address);
  await w.db.admin.execute(
    "update invitations set expires_at = now() - interval '1 minute' where id = $1",
    [id],
  );
  return id;
}

const stateOf = async (id: string): Promise<{ state: string; revision: number }> =>
  await one('select state, revision::int as revision from invitations where id = $1', [id]);

/** A connection of its own for each act, closed by the case whatever happens. */
function connections(): { open: () => Database; closeAll: () => Promise<void> } {
  const opened: Database[] = [];
  return {
    open: () => {
      const db = connect(w.db.appUrl);
      opened.push(db);
      return db;
    },
    closeAll: async () => {
      await Promise.allSettled(opened.map(async (db) => await db.close()));
    },
  };
}

const resendOn = async (db: Database, id: string): Promise<CommandResult> =>
  await act(db, w.alpha, c.admin, 'invitation.resend', { invitationId: id });

const createOn = async (db: Database, address: string): Promise<CommandResult> =>
  await act(db, w.alpha, c.admin, 'invitation.create', {
    name: 'Xan Example',
    email: address,
    role: 'member',
  });

const outcome = (result: Settled<CommandResult>): string =>
  result.ok ? codeOf(result.value) : result.reason;

describe.skipIf(noDatabase)('one lock order for invitation acts across addresses', () => {
  it.each(['address', 'account'] as const)(
    'a resend waiting on its %s limit lock holds no invitation row',
    async (kind) => {
      const address = addressFor('resent');
      const id = await invite(c.admin, address);
      const before = await stateOf(id);
      const own = connections();
      const limit = await hold(kind === 'address' ? addressLimit(address) : accountLimit());
      try {
        const resend = settle(resendOn(own.open(), id));
        await untilWaiting(
          kind === 'address' ? addressLimit(address) : accountLimit(),
          'the resend at its limit lock',
        );
        const free = await one<{ n: number }>(
          `select count(*)::int as n from (select id from invitations where id = $1
              for update skip locked) as row`,
          [id],
        );
        expect(free.n, 'the invitation row is free while the resend waits on a limit').toBe(1);
        await limit.release();
        expect(outcome(await within(resend, 'the resend'))).toBe('applied');
        expect((await stateOf(id)).revision).toBe(before.revision + 1);
      } finally {
        await limit.release();
        await own.closeAll();
      }
    },
  );

  it(
    "the worker's expiry sweep ends the lapsed invitation a resend waiting on its limit names, beside a create of x holding the account limit, and all three end",
    async () => {
      await expireInvitations(w.db.app, w.alpha);
      const [x, y] = [addressFor('created'), addressFor('resent')];
      const ix = await lapsed(x);
      const iy = await invite(c.admin, y);
      const [baseline, counted] = [await sessions(), await deadlocks()];
      const own = connections();
      const held: Held[] = [];
      try {
        held.push(await hold(addressLimit(y)));
        // Live when the resend judges it; lapsed while the resend waits for its limit.
        await w.db.admin.execute(
          "update invitations set expires_at = clock_timestamp() + interval '3 seconds' where id = $1",
          [iy],
        );
        const resend = settle(resendOn(own.open(), iy));
        await untilWaiting(addressLimit(y), 'the resend of y at its address limit');
        const chain = await holdChain();
        held.push(chain);
        // The sweep starts once y's invitation has lapsed.
        await w.db.admin.execute(
          `select pg_sleep(greatest(0, extract(epoch from expires_at - clock_timestamp())) + 0.05)
             from invitations where id = $1`,
          [iy],
        );
        const sweep = settle(expireInvitations(own.open(), w.alpha));
        await untilWaiting(w.alpha, 'the sweep at the audit chain, holding its rows');
        const create = settle(createOn(own.open(), x));
        await until('row', 1, "the create of x at x's lapsed invitation");
        await held[0]?.release();
        await untilWaiting(accountLimit(), 'the resend of y at the account limit');
        await chain.release();
        const [swept, created, resent] = [
          await within(sweep, 'the sweep'),
          await within(create, 'the create of x'),
          await within(resend, 'the resend of y'),
        ];
        await own.closeAll();
        expect(await deadlocksOnceGone(baseline), 'deadlocks the database counted').toBe(counted);
        expect(
          swept.ok && swept.value.toSorted(),
          'the sweep ends both lapsed invitations',
        ).toStrictEqual([ix, iy].toSorted());
        expect(outcome(created)).toBe('applied');
        expect(outcome(resent), 'the resend finds its invitation ended').toBe(
          'TRANSITION_NOT_PERMITTED',
        );
        expect((await stateOf(iy)).state).toBe('expired');
      } finally {
        await Promise.allSettled(held.map(async (h) => await h.release()));
        await own.closeAll();
      }
    },
    BUDGET,
  );

  it(
    'a create of x, a two-row locker holding x and wanting y, and a resend of y all end with no deadlock',
    async () => {
      const [x, y] = [addressFor('created'), addressFor('resent')];
      const ix = await lapsed(x);
      const iy = await invite(c.admin, y);
      const [baseline, counted] = [await sessions(), await deadlocks()];
      const own = connections();
      const limit = await hold(addressLimit(y));
      const [gate, both] = [latch(), latch()];
      try {
        const resend = settle(resendOn(own.open(), iy));
        await untilWaiting(addressLimit(y), 'the resend of y at its address limit');
        // Any transaction that locks x's invitation and then y's, in that order.
        const locker = settle(
          own.open().withBusiness(w.alpha, async (tx) => {
            for (const id of [ix, iy]) {
              await tx.query(
                'select id from invitations where business_id = $1 and id = $2 for update',
                [w.alpha, id],
              );
            }
            both.open();
            await gate.opened;
          }),
        );
        const lockerWaits = await lockedOrWaiting(both.opened);
        const create = settle(createOn(own.open(), x));
        // The create waits on x's row; the locker too, if it still wants y's.
        await until('row', lockerWaits + 1, "the create of x at x's lapsed invitation");
        await limit.release();
        await cameToWait(accountLimit(), 120);
        gate.open();
        const [locked, created, resent] = [
          await within(locker, 'the two-row locker'),
          await within(create, 'the create of x'),
          await within(resend, 'the resend of y'),
        ];
        await own.closeAll();
        expect(await deadlocksOnceGone(baseline), 'deadlocks the database counted').toBe(counted);
        expect(locked).toStrictEqual({ ok: true, value: undefined });
        expect(outcome(created)).toBe('applied');
        expect(outcome(resent)).toBe('applied');
        expect(await stateOf(ix)).toMatchObject({ state: 'expired' });
      } finally {
        gate.open();
        await limit.release();
        await own.closeAll();
      }
    },
    BUDGET,
  );

  it(
    'a resend queued on the address behind a resend of the same invitation judges its lifetime after that wait, so it sees the extension',
    async () => {
      const address = addressFor('twice');
      const id = await invite(c.admin, address);
      const before = await stateOf(id);
      const own = connections();
      const chain = await holdChain();
      try {
        await w.db.admin.execute(
          "update invitations set expires_at = clock_timestamp() + interval '3 seconds' where id = $1",
          [id],
        );
        // The first resend extends the invitation and waits on the chain, holding the address.
        const first = settle(resendOn(own.open(), id));
        await untilWaiting(w.alpha, 'the first resend at the audit chain');
        // The old lifetime passes before the second reads it.
        await w.db.admin.execute(
          `select pg_sleep(greatest(0, extract(epoch from expires_at - clock_timestamp())) + 0.05)
             from invitations where id = $1`,
          [id],
        );
        const second = settle(resendOn(own.open(), id));
        await untilWaiting(`login-address:${address}`, 'the second resend at the address');
        await chain.release();
        expect(outcome(await within(first, 'the first resend'))).toBe('applied');
        expect(outcome(await within(second, 'the second resend'))).toBe('applied');
        expect((await stateOf(id)).revision).toBe(before.revision + 2);
      } finally {
        await chain.release();
        await own.closeAll();
      }
    },
    BUDGET,
  );
});
