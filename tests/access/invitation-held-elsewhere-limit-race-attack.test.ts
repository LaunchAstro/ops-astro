// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the held-elsewhere limit attacked with fixed interleavings on separate connections: probes at once near the limit, mixed creates and resends, the hour edge during a wait, one address raced by two people and two businesses, probes behind a revoke, a resend and the expiry pass, killed probes, a lost answer and a retry; the person limit is never over-run and nothing else is written
/* eslint-disable max-lines, max-lines-per-function, no-await-in-loop -- each schedule keeps its interleaving in one place */
//
// The person's hourly invitation limit, attacked on separate connections with
// fixed interleavings. A create or resend refused `LOGIN_HELD_ELSEWHERE` counts
// toward the acting person's limit as an applied act does, read under the
// person limiter's lock, which the refusal keeps until its audit event commits.
// Each schedule holds a key on a blocker connection, sees the acts wait on the
// database's own lock table, and only then lets go. After each:
//
// - P1: the person's applied acts and held refusals in the hour never pass the limit;
// - P2: every refusal answers exactly as it always has (code, names, fix);
// - P3: a refusal writes nothing beyond its register row and its refused event;
// - P4: every act ends inside its bound, and no act was run twice (a deadlock's
//   retry runs the attempt again, so each connection shows one attempt);
// - P5: other refusals and other persons are never charged.

import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import {
  expireInvitations,
  INVITATION_LIMITS,
} from '../../packages/core-commands/src/commands/invitations.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { signOutSession, type FactorProvider } from '../../packages/core-commands/src/index.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { addressFor, c, codeOf, noDatabase, useInvitationWorld, w } from './c39-t-world.ts';
import { latch } from './enrolment-accept-world.ts';
import { HELD_ELSEWHERE, holdIn, type HoldKind } from './held-elsewhere-world.ts';

useInvitationWorld();

const LIMIT = INVITATION_LIMITS.perAccountPerHour;
const KINDS: readonly HoldKind[] = ['pending', 'teammate', 'client'];
const BOUND = 20_000;
const SLOW = 120_000;

/** The account limit's refusal, exactly as it has always answered. */
const LIMITED = {
  refused: true,
  code: 'RATE_LIMITED',
  names: ['account'],
  fixes: ['Too many invitations for this account this hour.'],
} as const;

// --- The cast and their acts ---

/** A fresh person holding `access:share` in `business`, so no case spends another's hour. */
async function inviterIn(business: string): Promise<Member> {
  const who = await enrol(w.db.app, business, `Prober ${randomUUID().slice(0, 6)}`);
  await w.db.app.withBusiness(business, async (tx) => {
    await grantTo(tx, who, 'share', undefined, false, 'access');
  });
  return who;
}

const prober = async (): Promise<Member> => await inviterIn(w.alpha);

/** An address bravo holds, as the n-th kind in turn. */
async function heldInBravo(n: number): Promise<string> {
  const email = addressFor('held');
  await holdIn(
    w.db.app,
    w.bravo,
    email,
    KINDS[n % KINDS.length] ?? 'pending',
    c.bravoAdmin.actorId,
  );
  return email;
}

type OperationId = ReturnType<typeof randomUUID>;

interface On {
  readonly database?: Database;
  readonly operationId?: OperationId;
  readonly business?: string;
}

/** One act as `who`, in alpha unless told, on `database`, under `operationId`. */
async function act(
  who: Member,
  command: string,
  body: Readonly<Record<string, unknown>>,
  { database = w.db.app, operationId = randomUUID(), business = w.alpha }: On = {},
): Promise<CommandResult> {
  return await executeCommand(database, business, who.presented, 'api', {
    command,
    operationId,
    ...body,
  } as never);
}

const create = async (who: Member, email: string, on: On = {}): Promise<CommandResult> =>
  await act(who, 'invitation.create', { name: 'Ivy Invitee', email, role: 'member' }, on);

const resend = async (who: Member, invitationId: string, on: On = {}): Promise<CommandResult> =>
  await act(who, 'invitation.resend', { invitationId }, on);

const revoke = async (who: Member, invitationId: string, on: On = {}): Promise<CommandResult> =>
  await act(who, 'invitation.revoke', { invitationId }, on);

/** The answer as the caller receives it. */
const answerOf = (result: CommandResult): unknown => JSON.parse(JSON.stringify(result));

/** The answer to an address this business holds already: a pending invitation, a member or a login. */
const TAKEN_HERE = {
  refused: true,
  code: 'UNIQUE_VALUE_TAKEN',
  names: ['email'],
  fixes: ['This address already has a pending invitation or a login in this business.'],
};

const idOf = (result: CommandResult): string => String((result as { recordId?: unknown }).recordId);

/** `n` acts by `who` that count: held-elsewhere refusals, or applied creates. */
async function spend(who: Member, n: number, kind: 'held' | 'applied'): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    const email = kind === 'held' ? await heldInBravo(i) : addressFor('spent');
    expect(codeOf(await create(who, email)), `${kind} ${String(i)}`).toBe(
      kind === 'held' ? HELD_ELSEWHERE.code : 'applied',
    );
  }
}

/** An invitation `who` made in alpha to a fresh address, and the address. */
async function madeBy(who: Member, name: string): Promise<{ id: string; address: string }> {
  const address = addressFor(name);
  const made = await create(who, address);
  expect(codeOf(made)).toBe('applied');
  return { id: idOf(made), address };
}

// --- What the records say ---

/** The person's acts in `business` the limit counts, read now: applied, and held refusals. */
async function counted(who: Member, business: string = w.alpha): Promise<number> {
  const [row] = await w.db.admin.execute<{ n: number }>(
    `select count(*)::int as n from public.audit_events
      where business_id = $1 and actor_id = $2
        and command in ('invitation.create', 'invitation.resend')
        and occurred_at > now() - interval '1 hour'
        and (outcome = 'applied' or (outcome = 'refused' and refusal_code = 'LOGIN_HELD_ELSEWHERE'))`,
    [business, who.actorId],
  );
  return row?.n ?? -1;
}

/** Audit events naming `who` as actor in any business but `home`. */
async function chargedOutside(who: Member, home: string): Promise<number> {
  const [row] = await w.db.admin.execute<{ n: number }>(
    'select count(*)::int as n from public.audit_events where business_id <> $1 and actor_id = $2',
    [home, who.actorId],
  );
  return row?.n ?? -1;
}

/** What a business holds that a refusal must not add to. */
async function rowsIn(
  business: string = w.alpha,
): Promise<{ people: number; invitations: number; actors: number }> {
  const [row] = await w.db.admin.execute<{ people: number; invitations: number; actors: number }>(
    `select (select count(*)::int from public.people where business_id = $1) as people,
            (select count(*)::int from public.invitations where business_id = $1) as invitations,
            (select count(*)::int from public.actors where business_id = $1) as actors`,
    [business],
  );
  return row ?? { people: -1, invitations: -1, actors: -1 };
}

/** The register rows and audit events one operation left, by outcome. */
async function operationTrail(
  operationId: string,
  business: string = w.alpha,
): Promise<{ register: number; events: string[] }> {
  const [register] = await w.db.admin.execute<{ n: number }>(
    'select count(*)::int as n from public.operations where business_id = $1 and operation_id = $2',
    [business, operationId],
  );
  const events = await w.db.admin.execute<{ outcome: string }>(
    `select outcome from public.audit_events
      where business_id = $1 and operation_id = $2 order by seq`,
    [business, operationId],
  );
  return { register: register?.n ?? -1, events: events.map((event) => event.outcome) };
}

/** One invitation's moving parts. */
async function invitation(id: string): Promise<Record<string, unknown> | undefined> {
  const [row] = await w.db.admin.execute<Record<string, unknown>>(
    'select state, revision, ended_at, expires_at from public.invitations where id = $1',
    [id],
  );
  return row;
}

/** The expiry events one invitation has. */
async function expiriesOf(id: string): Promise<number> {
  const [row] = await w.db.admin.execute<{ n: number }>(
    `select count(*)::int as n from public.audit_events
      where command = 'invitation.expire' and subject_record_id = $1`,
    [id],
  );
  return row?.n ?? -1;
}

/** Ends an invitation's lifetime a minute ago, as data the clock has passed. */
async function lapse(id: string): Promise<void> {
  await w.db.admin.execute(
    `update public.invitations set expires_at = now() - interval '1 minute' where id = $1`,
    [id],
  );
}

// --- Locks, observed on the database's own lock table ---

/** The person limiter's lock key, as `hasRoom` names it. */
const accountKey = (who: Member, business: string = w.alpha): string =>
  `limit:${business}:invitation:account:${who.actorId}`;
/** The address's lock key across every business (`login-address.ts`). */
const addressKey = (email: string): string => `login-address:${email}`;
/** The business's audit chain key, which every audit event's trigger takes. */
const chainKey = (business: string = w.alpha): string => business;
/** The business's worker key, which an expiry takes before its events. */
const workerKey = (business: string = w.alpha): string => `worker-actor:${business}`;
/** The operation identity's door (`enter`). */
const operationKey = (who: Member, operationId: string): string =>
  `operation:${w.alpha}:${who.actorId}:${createHash('sha256').update(operationId).digest('hex')}`;

type Seen = Readonly<Record<string, { holders: number[]; waiters: number[] }>>;

/** Backends holding (granted) or waiting on (not granted) each advisory key, in one look. */
async function onKeys(...keys: string[]): Promise<Seen> {
  const rows = await w.db.admin.execute<{ key: string; pid: number; granted: boolean }>(
    `select k.key, l.pid, l.granted from unnest($1::text[]) as k(key)
       join pg_locks l on l.locktype = 'advisory' and l.objsubid = 1
        and l.database = (select oid from pg_database where datname = current_database())
        and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended(k.key, 0)`,
    [keys],
  );
  const of = (key: string, granted: boolean): number[] =>
    rows
      .filter((row) => row.key === key && row.granted === granted)
      .map((row) => row.pid)
      .toSorted((a, b) => a - b);
  return Object.fromEntries(
    keys.map((key) => [key, { holders: of(key, true), waiters: of(key, false) }]),
  );
}

const at = (seen: Seen, key: string): { holders: number[]; waiters: number[] } =>
  seen[key] ?? { holders: [], waiters: [] };

/** Backends of this database waiting on a row. */
async function rowWaiters(): Promise<number[]> {
  const rows = await w.db.admin.execute<{ pid: number }>(
    `select distinct l.pid from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where not l.granted and a.datname = current_database()
        and l.locktype in ('transactionid', 'tuple')`,
  );
  return rows.map((row) => row.pid);
}

/** Looks until `done` holds of what it sees; fails naming `step` and the last look otherwise. */
async function until<T>(
  look: () => Promise<T>,
  done: (seen: T) => boolean,
  step: string,
): Promise<T> {
  let seen = await look();
  for (let tries = 0; tries < 400 && !done(seen); tries += 1) {
    await delay(25);
    seen = await look();
  }
  if (!done(seen)) throw new Error(`NEVER_REACHED: ${step} (${JSON.stringify(seen)})`);
  return seen;
}

/** An advisory key held in `business` on a connection of its own until released. */
async function holding(
  key: string,
  business: string = w.alpha,
): Promise<{ release: () => Promise<void> }> {
  const db = connect(w.db.appUrl);
  const [taken, gate] = [latch(), latch()];
  const done = db.withBusiness(business, async (tx) => {
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    taken.open();
    await gate.opened;
  });
  await Promise.race([taken.opened, done]);
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      gate.open();
      try {
        await done;
      } finally {
        await db.close();
      }
    },
  };
}

/** The work, or a `HUNG` failure naming it once the bound passes. */
async function within<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`HUNG: ${what}`)), BOUND);
  });
  try {
    return await Promise.race([work, hung]);
  } finally {
    clearTimeout(timer);
  }
}

/** `n` app connections of their own, so each act's statements and backend are its alone. */
const poolsOf = (n: number): Database[] => Array.from({ length: n }, () => connect(w.db.appUrl));

/** How many attempts a connection ran: one, unless a deadlock or a unique race retried it. */
const attemptsOn = (pool: Database): number =>
  pool.log.entries.filter((entry) => /^savepoint command_attempt;?$/iu.test(entry.text.trim()))
    .length;

/** The fault a killed act ended with, or `null` if it answered. */
const faultOf = async (work: Promise<unknown>): Promise<unknown> =>
  await work.then(
    () => null,
    (fault: unknown) => fault ?? new Error('rejected'),
  );

async function terminate(pid: number): Promise<void> {
  const [row] = await w.db.admin.execute<{ done: boolean }>(
    'select pg_terminate_backend($1) as done',
    [pid],
  );
  expect(row?.done).toBe(true);
}

const only = (pids: readonly number[]): number => {
  expect(pids).toHaveLength(1);
  return pids[0] ?? -1;
};

describe.skipIf(noDatabase)('the held-elsewhere limit, attacked with fixed interleavings', () => {
  // Eight probes at once. The person limiter and the audit chain are both held; the probes
  // queue on the limiter; the limiter is let go, and the act that takes it must still hold it
  // while it waits on the chain, the rest queued behind it.
  it.each([25, 29, 30])(
    'eight held-elsewhere creates sent at once by one person with %i acts counted: exactly the room left is answered held, the rest are refused for the account',
    async (spent) => {
      const K = 8;
      const room = Math.max(0, LIMIT - spent);
      const who = await prober();
      await spend(who, Math.ceil(spent / 2), 'applied');
      await spend(who, spent - Math.ceil(spent / 2), 'held');
      expect(await counted(who)).toBe(spent);
      const addresses = await Promise.all(
        Array.from({ length: K }, async (_, n) => await heldInBravo(n)),
      );
      const before = await rowsIn();
      const operations = addresses.map(() => randomUUID());
      const account = await holding(accountKey(who));
      const chain = await holding(chainKey());
      const pools = poolsOf(K);
      try {
        const sent = addresses.map(
          async (email, n) =>
            await create(who, email, {
              database: pools[n] ?? w.db.app,
              operationId: operations[n] ?? randomUUID(),
            }),
        );
        await until(
          async () => await onKeys(accountKey(who)),
          (seen) => at(seen, accountKey(who)).waiters.length === K,
          'all eight wait on the person limiter',
        );
        await account.release();
        // Settled: every act waits, on the limiter or on the chain, and none is running.
        const settled = await until(
          async () => await onKeys(accountKey(who), chainKey()),
          (seen) =>
            at(seen, accountKey(who)).waiters.length + at(seen, chainKey()).waiters.length === K,
          'every act waits on the limiter or the chain',
        );
        if (room > 0) {
          const leader = only(at(settled, chainKey()).waiters);
          expect(
            at(settled, accountKey(who)).holders,
            'the leader keeps the limiter',
          ).toStrictEqual([leader]);
          expect(at(settled, accountKey(who)).waiters).toHaveLength(K - 1);
        } else {
          expect(at(settled, chainKey()).waiters).toHaveLength(K);
          expect(at(settled, accountKey(who)).holders).toStrictEqual([]);
        }
        await chain.release();
        const answers = (await within(Promise.all(sent), 'the eight probes')).map((result) =>
          answerOf(result),
        );
        expect(
          answers.filter((answer) => codeOf(answer as CommandResult) !== 'RATE_LIMITED'),
        ).toStrictEqual(Array.from({ length: room }, () => HELD_ELSEWHERE));
        expect(
          answers.filter((answer) => codeOf(answer as CommandResult) === 'RATE_LIMITED'),
        ).toStrictEqual(Array.from({ length: K - room }, () => LIMITED));
        expect(await counted(who)).toBe(Math.max(spent, LIMIT));
        expect(await rowsIn()).toStrictEqual(before);
        for (const operationId of operations) {
          expect(await operationTrail(operationId)).toStrictEqual({
            register: 1,
            events: ['refused'],
          });
        }
        expect(pools.map((pool) => attemptsOn(pool))).toStrictEqual(pools.map(() => 1));
      } finally {
        await account.release();
        await chain.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );

  // Applied and held creates and resends from one person at once, on the same schedule.
  it.each([1, 3])(
    'applied creates, held creates, held resends and applied resends sent at once by one person with %i acts of room: exactly that many count, the rest are refused for the account, nothing else is written',
    async (room) => {
      const who = await prober();
      const heldOne = await madeBy(who, 'resent-held');
      await holdIn(w.db.app, w.bravo, heldOne.address, 'teammate', c.bravoAdmin.actorId);
      const freeOne = await madeBy(who, 'resent-free');
      await spend(who, LIMIT - room - 2, 'held');
      expect(await counted(who)).toBe(LIMIT - room);
      const heldBefore = await invitation(heldOne.id);
      const freeBefore = await invitation(freeOne.id);
      // A held create leads the queue: an applied leader keeps its locks whatever a refusal does.
      const kinds = [
        'held create',
        'applied create',
        'held resend',
        'applied resend',
        'applied create',
        'held create',
      ] as const;
      const targets = await Promise.all(
        kinds.map(async (kind, n) =>
          kind === 'applied create'
            ? addressFor('raced')
            : kind === 'held create'
              ? await heldInBravo(n)
              : kind === 'held resend'
                ? heldOne.id
                : freeOne.id,
        ),
      );
      const before = await rowsIn();
      const account = await holding(accountKey(who));
      const chain = await holding(chainKey());
      const pools = poolsOf(kinds.length);
      try {
        const send = async (n: number): Promise<CommandResult> => {
          const on = { database: pools[n] ?? w.db.app };
          const target = targets[n] ?? '';
          return kinds[n]?.endsWith('create') === true
            ? await create(who, target, on)
            : await resend(who, target, on);
        };
        // The leader first, seen waiting on the limiter, then the rest behind it.
        const leading = send(0);
        await until(
          async () => await onKeys(accountKey(who)),
          (seen) => at(seen, accountKey(who)).waiters.length === 1,
          'the leader waits on the person limiter',
        );
        const sent = [leading, ...kinds.slice(1).map(async (_, n) => await send(n + 1))];
        await until(
          async () => await onKeys(accountKey(who)),
          (seen) => at(seen, accountKey(who)).waiters.length === kinds.length,
          'all six wait on the person limiter',
        );
        await account.release();
        const settled = await until(
          async () => await onKeys(accountKey(who), chainKey()),
          (seen) =>
            at(seen, accountKey(who)).waiters.length + at(seen, chainKey()).waiters.length ===
            kinds.length,
          'every act waits on the limiter or the chain',
        );
        const leader = only(at(settled, chainKey()).waiters);
        expect(at(settled, accountKey(who)).holders, 'the leader keeps the limiter').toStrictEqual([
          leader,
        ]);
        await chain.release();
        const answers = (await within(Promise.all(sent), 'the six acts')).map((result) =>
          answerOf(result),
        );
        kinds.forEach((kind, n) => {
          const allowed = kind.startsWith('held')
            ? [HELD_ELSEWHERE, LIMITED]
            : ['applied', LIMITED];
          const answer = answers[n] as CommandResult;
          const said = codeOf(answer) === 'applied' ? 'applied' : answers[n];
          expect(allowed, `${kind} ${String(n)}`).toContainEqual(said);
        });
        const won = answers.filter((answer) => codeOf(answer as CommandResult) !== 'RATE_LIMITED');
        expect(won).toHaveLength(room);
        expect(await counted(who)).toBe(LIMIT);
        // Nothing but the applied acts wrote: the held resend's invitation is as it was.
        expect(await invitation(heldOne.id)).toStrictEqual(heldBefore);
        const createdWon = kinds.filter(
          (kind, n) =>
            kind === 'applied create' && codeOf(answers[n] as CommandResult) === 'applied',
        ).length;
        const after = await rowsIn();
        expect(after.invitations - before.invitations).toBe(createdWon);
        expect(after.people - before.people).toBe(createdWon);
        expect(after.actors).toBe(before.actors);
        const resentWon = codeOf(answers[3] as CommandResult) === 'applied';
        expect((await invitation(freeOne.id))?.['revision']).toBe(
          Number(freeBefore?.['revision']) + (resentWon ? 1 : 0),
        );
        expect(pools.map((pool) => attemptsOn(pool))).toStrictEqual(pools.map(() => 1));
      } finally {
        await account.release();
        await chain.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );

  // The hour is the counting transaction's own (`now()`, its start). One counted act is
  // moved to 300 ms inside the hour of a waiter's transaction, then left to age out on the
  // wall clock while the waiter waits on the person limiter.
  it.each(['held', 'applied'] as const)(
    'a %s act that ages out of the hour while a probe waits on the person limiter still counts for that probe, and not for a probe begun after',
    async (edge) => {
      const who = await prober();
      await spend(who, LIMIT / 2, edge === 'held' ? 'applied' : 'held');
      await spend(who, LIMIT / 2, edge);
      const [moved] = await w.db.admin.execute<{ id: string }>(
        `select id from public.audit_events
          where business_id = $1 and actor_id = $2 and outcome = $3
          order by seq desc limit 1`,
        [w.alpha, who.actorId, edge === 'held' ? 'refused' : 'applied'],
      );
      const blocker = await holding(accountKey(who));
      const db = connect(w.db.appUrl);
      try {
        const waiting = create(who, await heldInBravo(0), { database: db });
        const seen = await until(
          async () => await onKeys(accountKey(who)),
          (look) => at(look, accountKey(who)).waiters.length === 1,
          'the probe waits on the person limiter',
        );
        const waiter = only(at(seen, accountKey(who)).waiters);
        await w.db.admin.transaction(async (execute) => {
          await execute('set local session_replication_role = replica');
          await execute(
            `update public.audit_events
                set occurred_at = (select xact_start from pg_stat_activity where pid = $2)
                                  - interval '1 hour' + interval '300 milliseconds'
              where id = $1`,
            [moved?.id, waiter],
          );
        });
        // The event leaves the hour on the wall clock while the probe still waits.
        await until(
          async () =>
            await w.db.admin.execute<{ gone: boolean }>(
              `select occurred_at <= clock_timestamp() - interval '1 hour' as gone
                 from public.audit_events where id = $1`,
              [moved?.id],
            ),
          (rows) => rows[0]?.gone === true,
          'the moved event ages out',
        );
        expect(await counted(who), 'a count begun now no longer sees it').toBe(LIMIT - 1);
        expect(at(await onKeys(accountKey(who)), accountKey(who)).waiters).toStrictEqual([waiter]);
        await blocker.release();
        // The probe's hour began when its transaction did: it counts the event, more, never fewer.
        expect(answerOf(await within(waiting, 'the waiting probe'))).toStrictEqual(LIMITED);
        // A probe begun after the event aged out has the room it left.
        expect(answerOf(await create(who, await heldInBravo(1)))).toStrictEqual(HELD_ELSEWHERE);
        expect(await counted(who)).toBe(LIMIT);
        expect(answerOf(await create(who, addressFor('free')))).toStrictEqual(LIMITED);
      } finally {
        await blocker.release();
        await db.close();
      }
    },
    SLOW,
  );

  // One held address raced by two people of one business. The address lock comes first;
  // the leader keeps it, with its own limiter, while it waits on the chain.
  it(
    'two people of one business probing the same held address at once each spend their own last act of room, one after the other on the address lock',
    async () => {
      const [p, q] = [await prober(), await prober()];
      await spend(p, LIMIT - 1, 'applied');
      await spend(q, LIMIT - 1, 'applied');
      const email = await heldInBravo(1);
      const before = await rowsIn();
      const chain = await holding(chainKey());
      const pools = poolsOf(2);
      try {
        const first = create(p, email, { database: pools[0] ?? w.db.app });
        const lead = await until(
          async () => await onKeys(chainKey(), addressKey(email), accountKey(p)),
          (seen) => at(seen, chainKey()).waiters.length === 1,
          'the leader waits on the chain',
        );
        const leader = only(at(lead, chainKey()).waiters);
        expect(at(lead, addressKey(email)).holders).toStrictEqual([leader]);
        expect(at(lead, accountKey(p)).holders).toStrictEqual([leader]);
        const second = create(q, email, { database: pools[1] ?? w.db.app });
        const follow = await until(
          async () => await onKeys(addressKey(email), accountKey(q)),
          (seen) => at(seen, addressKey(email)).waiters.length === 1,
          'the follower waits on the address',
        );
        expect(at(follow, accountKey(q)).holders, 'nor yet its own limiter').toStrictEqual([]);
        await chain.release();
        const answers = await within(Promise.all([first, second]), 'the two probes');
        expect(answers.map((result) => answerOf(result))).toStrictEqual([
          HELD_ELSEWHERE,
          HELD_ELSEWHERE,
        ]);
        expect([await counted(p), await counted(q)]).toStrictEqual([LIMIT, LIMIT]);
        expect(await rowsIn()).toStrictEqual(before);
        expect(pools.map((pool) => attemptsOn(pool))).toStrictEqual([1, 1]);
      } finally {
        await chain.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );

  it.each(['alpha', 'bravo'])(
    'people of two businesses probing one address both hold as a client login, %s leading: each is refused as taken in its own business, charged nothing, with no deadlock',
    async (leading) => {
      const email = addressFor('both');
      await holdIn(w.db.app, w.alpha, email, 'client', c.admin.actorId);
      await holdIn(w.db.app, w.bravo, email, 'client', c.bravoAdmin.actorId);
      const [inAlpha, inBravo] = [await prober(), await inviterIn(w.bravo)];
      const [first, second] =
        leading === 'alpha'
          ? [
              { who: inAlpha, business: w.alpha },
              { who: inBravo, business: w.bravo },
            ]
          : [
              { who: inBravo, business: w.bravo },
              { who: inAlpha, business: w.alpha },
            ];
      const before = [await rowsIn(w.alpha), await rowsIn(w.bravo)];
      const chain = await holding(chainKey(first.business), first.business);
      const pools = poolsOf(2);
      try {
        const lead = create(first.who, email, {
          database: pools[0] ?? w.db.app,
          business: first.business,
        });
        const seen = await until(
          async () => await onKeys(chainKey(first.business), addressKey(email)),
          (look) => at(look, chainKey(first.business)).waiters.length === 1,
          'the leader waits on its chain',
        );
        // A refusal as taken undoes its act, its locks with it, before its audit event.
        expect(at(seen, addressKey(email)).holders).toStrictEqual([]);
        const follow = create(second.who, email, {
          database: pools[1] ?? w.db.app,
          business: second.business,
        });
        expect(answerOf(await within(follow, 'the other business'))).toStrictEqual(TAKEN_HERE);
        await chain.release();
        expect(answerOf(await within(lead, 'the leader'))).toStrictEqual(TAKEN_HERE);
        expect(await counted(inAlpha, w.alpha)).toBe(0);
        expect(await counted(inBravo, w.bravo)).toBe(0);
        expect(await chargedOutside(inAlpha, w.alpha)).toBe(0);
        expect(await chargedOutside(inBravo, w.bravo)).toBe(0);
        expect([await rowsIn(w.alpha), await rowsIn(w.bravo)]).toStrictEqual(before);
        expect(pools.map((pool) => attemptsOn(pool))).toStrictEqual([1, 1]);
      } finally {
        await chain.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );

  // A held probe keeping the person limiter while an administrator revokes and resends the
  // person's other invitations, the person resends one, and the expiry pass runs. The person's
  // resend waits on the limiter holding no invitation row, so the revoke of the same invitation
  // goes on to the chain and ends it first.
  it.each([1, 2])(
    "a held probe holding the person limiter beside the person's own resend, an administrator's revoke and resend of the person's other invitations and the expiry pass, with %i acts of room: all end, in lock order, with no deadlock",
    async (room) => {
      const who = await prober();
      const mine = await madeBy(who, 'other-one');
      const theirs = await madeBy(who, 'other-two');
      const lapsed = await madeBy(who, 'other-lapsed');
      await lapse(lapsed.id);
      await spend(who, LIMIT - room - 3, 'held');
      expect(await counted(who)).toBe(LIMIT - room);
      const [probed, queued] = [await heldInBravo(0), await heldInBravo(1)];
      const chain = await holding(chainKey());
      const pools = poolsOf(6);
      const [a, b, cc, d, e, f] = pools as [
        Database,
        Database,
        Database,
        Database,
        Database,
        Database,
      ];
      try {
        const probe = create(who, probed, { database: a });
        const lead = await until(
          async () => await onKeys(chainKey(), accountKey(who)),
          (seen) => at(seen, chainKey()).waiters.length === 1,
          'the probe waits on the chain',
        );
        const leader = only(at(lead, chainKey()).waiters);
        expect(at(lead, accountKey(who)).holders).toStrictEqual([leader]);
        const ownResend = resend(who, mine.id, { database: b });
        await until(
          async () => await onKeys(accountKey(who)),
          (seen) => at(seen, accountKey(who)).waiters.length === 1,
          "the person's resend waits on the limiter",
        );
        const revoked = revoke(c.admin, mine.id, { database: cc });
        await until(
          async () => await onKeys(chainKey()),
          (seen) => at(seen, chainKey()).waiters.length === 2,
          'the revoke waits on the chain, past the row the resend does not hold',
        );
        expect(await rowWaiters()).toStrictEqual([]);
        const adminResend = resend(c.admin, theirs.id, { database: d });
        await until(
          async () => await onKeys(chainKey()),
          (seen) => at(seen, chainKey()).waiters.length === 3,
          "the administrator's resend waits on the chain",
        );
        const expiring = expireInvitations(e, w.alpha);
        await until(
          async () => await onKeys(chainKey()),
          (seen) => at(seen, chainKey()).waiters.length === 4,
          'the expiry pass waits on the chain',
        );
        const behind = create(who, queued, { database: f });
        await until(
          async () => await onKeys(accountKey(who)),
          (seen) => at(seen, accountKey(who)).waiters.length === 2,
          'a second probe queues on the limiter',
        );
        await chain.release();
        const [probeAnswer, ownAnswer, revokeAnswer, adminAnswer, expired, behindAnswer] =
          await within(
            Promise.all([probe, ownResend, revoked, adminResend, expiring, behind]),
            'the six',
          );
        expect(answerOf(probeAnswer)).toStrictEqual(HELD_ELSEWHERE);
        // With room left, the person's resend finds the invitation the revoke ended: not counted,
        // so the queued probe has the last act of room and is refused held, counted.
        expect(room === 2 ? codeOf(ownAnswer) : answerOf(ownAnswer)).toStrictEqual(
          room === 2 ? 'TRANSITION_NOT_PERMITTED' : LIMITED,
        );
        expect(codeOf(revokeAnswer)).toBe('applied');
        expect(codeOf(adminAnswer)).toBe('applied');
        expect(expired).toContain(lapsed.id);
        expect(answerOf(behindAnswer)).toStrictEqual(room === 2 ? HELD_ELSEWHERE : LIMITED);
        expect(await counted(who)).toBe(LIMIT);
        expect((await invitation(mine.id))?.['state']).toBe('revoked');
        expect(pools.slice(0, 4).map((pool) => attemptsOn(pool))).toStrictEqual([1, 1, 1, 1]);
        expect(attemptsOn(f)).toBe(1);
      } finally {
        await chain.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );

  // The expiry pass and a probe at once over the person's own lapsed invitation to an
  // address another business now holds: the probe's expiry and the pass's meet on its row.
  // The pass skips a row an act holds, so with the probe first a later pass ends it.
  it.each(['pass', 'probe'])(
    "the expiry pass and a held probe of the person's own lapsed invitation at once, the %s taking its row first: the invitation expires once, by a pass, and the probe is refused held and counted once",
    async (first) => {
      const who = await prober();
      const lapsed = await madeBy(who, 'lapsing');
      await lapse(lapsed.id);
      await holdIn(w.db.app, w.bravo, lapsed.address, 'teammate', c.bravoAdmin.actorId);
      const base = await counted(who);
      const operationId = randomUUID();
      const worker = await holding(workerKey());
      const pools = poolsOf(2);
      const [a, b] = pools as [Database, Database];
      try {
        let probe: Promise<CommandResult>;
        let pass: Promise<readonly string[]>;
        if (first === 'pass') {
          pass = expireInvitations(b, w.alpha);
          await until(
            async () => await onKeys(workerKey()),
            (seen) => at(seen, workerKey()).waiters.length === 1,
            'the pass waits on the worker key',
          );
          probe = create(who, lapsed.address, { database: a, operationId });
          await until(rowWaiters, (pids) => pids.length === 1, 'the probe waits on the row');
        } else {
          probe = create(who, lapsed.address, { database: a, operationId });
          const seen = await until(
            async () => await onKeys(workerKey(), accountKey(who)),
            (look) => at(look, workerKey()).waiters.length === 1,
            "the probe's expiry waits on the worker key",
          );
          expect(at(seen, accountKey(who)).holders).toStrictEqual(at(seen, workerKey()).waiters);
          const skipped = await within(expireInvitations(b, w.alpha), 'the pass beside the probe');
          expect(skipped, 'the pass skips the row the probe holds').not.toContain(lapsed.id);
          pass = Promise.resolve(skipped);
        }
        await worker.release();
        const [answer, expired] = await within(Promise.all([probe, pass]), 'probe and pass');
        expect(answerOf(answer)).toStrictEqual(HELD_ELSEWHERE);
        if (first === 'pass') expect(expired).toContain(lapsed.id);
        else expect(await expireInvitations(b, w.alpha)).toContain(lapsed.id);
        expect((await invitation(lapsed.id))?.['state']).toBe('expired');
        expect(await expiriesOf(lapsed.id)).toBe(1);
        expect(await operationTrail(operationId)).toStrictEqual({
          register: 1,
          events: ['refused'],
        });
        expect(await counted(who)).toBe(base + 1);
        expect(attemptsOn(a)).toBe(1);
      } finally {
        await worker.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );

  // A held probe's connection killed at each step; its retry under the same operation id.
  it(
    'a held probe killed while it holds the person limiter, its expiry written and waiting on the worker key, charges nothing, undoes nothing it left, and its retry is charged once',
    async () => {
      const who = await prober();
      const lapsed = await madeBy(who, 'killed-lapsed');
      await lapse(lapsed.id);
      await holdIn(w.db.app, w.bravo, lapsed.address, 'teammate', c.bravoAdmin.actorId);
      await spend(who, LIMIT - 3, 'applied');
      expect(await counted(who)).toBe(LIMIT - 2);
      const row = await invitation(lapsed.id);
      const operationId = randomUUID();
      const worker = await holding(workerKey());
      const pools = poolsOf(2);
      const [a, b] = pools as [Database, Database];
      try {
        const killed = create(who, lapsed.address, { database: a, operationId });
        const seen = await until(
          async () => await onKeys(workerKey(), accountKey(who)),
          (look) => at(look, workerKey()).waiters.length === 1,
          'the probe waits on the worker key',
        );
        const victim = only(at(seen, workerKey()).waiters);
        expect(at(seen, accountKey(who)).holders).toStrictEqual([victim]);
        const behind = create(who, await heldInBravo(0), { database: b });
        await until(
          async () => await onKeys(accountKey(who)),
          (look) => at(look, accountKey(who)).waiters.length === 1,
          'another probe waits behind it',
        );
        await terminate(victim);
        expect(await within(faultOf(killed), 'the killed probe')).not.toBeNull();
        expect(answerOf(await within(behind, 'the probe behind'))).toStrictEqual(HELD_ELSEWHERE);
        await worker.release();
        expect(await invitation(lapsed.id)).toStrictEqual(row);
        expect(await counted(who)).toBe(LIMIT - 1);
        const retried = await within(create(who, lapsed.address, { operationId }), 'the retry');
        expect(answerOf(retried)).toStrictEqual(HELD_ELSEWHERE);
        expect(await invitation(lapsed.id)).toStrictEqual(row);
        const trail = await operationTrail(operationId);
        expect(trail.register).toBe(1);
        expect(trail.events.filter((event) => event !== 'failed')).toStrictEqual(['refused']);
        expect(await counted(who)).toBe(LIMIT);
        expect(answerOf(await create(who, addressFor('free')))).toStrictEqual(LIMITED);
      } finally {
        await worker.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );

  it(
    'a held probe killed while it waits on the audit chain holding the person limiter charges nothing, lets the probe behind it in, and its retry is charged once',
    async () => {
      const who = await prober();
      await spend(who, LIMIT - 2, 'applied');
      const [email, other] = [await heldInBravo(0), await heldInBravo(1)];
      const operationId = randomUUID();
      const before = await rowsIn();
      const chain = await holding(chainKey());
      const pools = poolsOf(2);
      const [a, b] = pools as [Database, Database];
      try {
        const killed = create(who, email, { database: a, operationId });
        const seen = await until(
          async () => await onKeys(chainKey(), accountKey(who)),
          (look) => at(look, chainKey()).waiters.length === 1,
          'the probe waits on the chain',
        );
        const victim = only(at(seen, chainKey()).waiters);
        expect(at(seen, accountKey(who)).holders).toStrictEqual([victim]);
        const behind = create(who, other, { database: b });
        await until(
          async () => await onKeys(accountKey(who)),
          (look) => at(look, accountKey(who)).waiters.length === 1,
          'another probe waits behind it',
        );
        await terminate(victim);
        // The probe behind takes the limiter the killed one let go, and keeps it on the chain.
        await until(
          async () => await onKeys(accountKey(who), chainKey()),
          (look) =>
            at(look, accountKey(who)).holders.length === 1 &&
            at(look, chainKey()).waiters.includes(at(look, accountKey(who)).holders[0] ?? -1),
          'the probe behind holds the limiter and waits on the chain',
        );
        await chain.release();
        expect(await within(faultOf(killed), 'the killed probe')).not.toBeNull();
        expect(answerOf(await within(behind, 'the probe behind'))).toStrictEqual(HELD_ELSEWHERE);
        expect(await counted(who)).toBe(LIMIT - 1);
        const retried = await within(create(who, email, { operationId }), 'the retry');
        expect(answerOf(retried)).toStrictEqual(HELD_ELSEWHERE);
        const trail = await operationTrail(operationId);
        expect(trail.register).toBe(1);
        expect(trail.events.filter((event) => event !== 'failed')).toStrictEqual(['refused']);
        expect(await counted(who)).toBe(LIMIT);
        expect(await rowsIn()).toStrictEqual(before);
        expect(answerOf(await create(who, addressFor('free')))).toStrictEqual(LIMITED);
      } finally {
        await chain.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );

  it(
    'a held probe killed while it waits on the person limiter charges nothing, and its retry is charged once',
    async () => {
      const who = await prober();
      await spend(who, LIMIT - 1, 'applied');
      const email = await heldInBravo(0);
      const operationId = randomUUID();
      const account = await holding(accountKey(who));
      const db = connect(w.db.appUrl);
      try {
        const killed = create(who, email, { database: db, operationId });
        const seen = await until(
          async () => await onKeys(accountKey(who)),
          (look) => at(look, accountKey(who)).waiters.length === 1,
          'the probe waits on the limiter',
        );
        await terminate(only(at(seen, accountKey(who)).waiters));
        expect(await within(faultOf(killed), 'the killed probe')).not.toBeNull();
        await account.release();
        expect(await counted(who)).toBe(LIMIT - 1);
        const retried = await within(create(who, email, { operationId }), 'the retry');
        expect(answerOf(retried)).toStrictEqual(HELD_ELSEWHERE);
        expect(await counted(who)).toBe(LIMIT);
        const trail = await operationTrail(operationId);
        expect(trail.register).toBe(1);
        expect(trail.events.filter((event) => event !== 'failed')).toStrictEqual(['refused']);
      } finally {
        await account.release();
        await db.close();
      }
    },
    SLOW,
  );

  it(
    "a held probe with the last act of room, its answer lost after commit, is answered as stored on retry and charged once, though the person's hour is now spent",
    async () => {
      const who = await prober();
      await spend(who, LIMIT - 1, 'held');
      const email = await heldInBravo(0);
      const operationId = randomUUID();
      const first = await create(who, email, { operationId });
      expect(answerOf(first)).toStrictEqual(HELD_ELSEWHERE);
      expect(await counted(who)).toBe(LIMIT);
      const again = await create(who, email, { operationId });
      expect(answerOf(again)).toStrictEqual(HELD_ELSEWHERE);
      expect(await operationTrail(operationId)).toStrictEqual({
        register: 1,
        events: ['refused', 'replayed'],
      });
      expect(await counted(who)).toBe(LIMIT);
      expect(answerOf(await create(who, await heldInBravo(1)))).toStrictEqual(LIMITED);
    },
    SLOW,
  );

  // A replay racing its first attempt: the first holds the operation's door to commit.
  it(
    'a retry of a held probe sent while the first attempt still waits on the chain queues on the operation door, then answers as stored and charges nothing',
    async () => {
      const who = await prober();
      await spend(who, LIMIT - 1, 'applied');
      const email = await heldInBravo(0);
      const operationId = randomUUID();
      const chain = await holding(chainKey());
      const pools = poolsOf(2);
      const [a, b] = pools as [Database, Database];
      try {
        const first = create(who, email, { database: a, operationId });
        const lead = await until(
          async () => await onKeys(chainKey(), accountKey(who), operationKey(who, operationId)),
          (seen) => at(seen, chainKey()).waiters.length === 1,
          'the first attempt waits on the chain',
        );
        const leader = only(at(lead, chainKey()).waiters);
        expect(at(lead, operationKey(who, operationId)).holders).toStrictEqual([leader]);
        expect(at(lead, accountKey(who)).holders).toStrictEqual([leader]);
        const retry = create(who, email, { database: b, operationId });
        await until(
          async () => await onKeys(operationKey(who, operationId)),
          (seen) => at(seen, operationKey(who, operationId)).waiters.length === 1,
          'the retry waits on the operation door',
        );
        await chain.release();
        const answers = await within(Promise.all([first, retry]), 'attempt and retry');
        expect(answers.map((result) => answerOf(result))).toStrictEqual([
          HELD_ELSEWHERE,
          HELD_ELSEWHERE,
        ]);
        expect(await operationTrail(operationId)).toStrictEqual({
          register: 1,
          events: ['refused', 'replayed'],
        });
        expect(await counted(who)).toBe(LIMIT);
        expect(pools.map((pool) => attemptsOn(pool))).toStrictEqual([1, 0]);
      } finally {
        await chain.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );

  // A refusal at commit after a lock wait: an applied create queued behind a held probe on
  // the person limiter, whose session signs out while it waits, keeps nothing and is not counted.
  it(
    'a create queued behind a held probe whose session signs out while it waits is refused at commit, keeps nothing and is not charged',
    async () => {
      const who = await prober();
      await spend(who, LIMIT - 2, 'applied');
      const email = await heldInBravo(0);
      const free = addressFor('signed-out');
      const leaving = { ...who, presented: { ...who.presented, sessionId: randomUUID() } };
      const operationId = randomUUID();
      const done = Promise.resolve({ ok: true, value: undefined } as const);
      const provider: FactorProvider = {
        verifiedFactors: () => Promise.resolve({ ok: true, value: [] }),
        enrol: () => Promise.resolve({ ok: false, fault: 'refused' }),
        verify: () => Promise.resolve({ ok: false, fault: 'refused' }),
        remove: () => done,
        signOut: () => done,
      };
      const before = await rowsIn();
      const chain = await holding(chainKey());
      const pools = poolsOf(2);
      const [a, b] = pools as [Database, Database];
      try {
        const probe = create(who, email, { database: a });
        await until(
          async () => await onKeys(chainKey()),
          (seen) => at(seen, chainKey()).waiters.length === 1,
          'the probe waits on the chain',
        );
        const queued = create(leaving, free, { database: b, operationId });
        await until(
          async () => await onKeys(accountKey(who)),
          (seen) => at(seen, accountKey(who)).waiters.length === 1,
          'the create waits on the limiter',
        );
        let signedOut = false;
        const signing = signOutSession(
          {
            database: w.db.app,
            businessId: w.alpha,
            presented: leaving.presented,
            accessToken: 'token',
          },
          {},
          provider,
        ).finally(() => {
          signedOut = true;
        });
        await until(
          async () => await onKeys(chainKey()),
          (seen) => signedOut || at(seen, chainKey()).waiters.length === 2,
          'the sign-out waits on the chain or has ended',
        );
        await chain.release();
        expect(await within(signing, 'the sign-out')).toMatchObject({ ended: 1 });
        const [probed, refusedAtCommit] = await within(Promise.all([probe, queued]), 'the two');
        expect(answerOf(probed)).toStrictEqual(HELD_ELSEWHERE);
        expect(codeOf(refusedAtCommit)).toBe('AUTH_SESSION_EXPIRED');
        // Refused at commit, it holds no operation id: nothing is registered or named by it.
        expect(await operationTrail(operationId)).toStrictEqual({ register: 0, events: [] });
        const [ended] = await w.db.admin.execute<{ n: number }>(
          `select count(*)::int as n from public.audit_events
          where business_id = $1 and actor_id = $2 and command = 'invitation.create'
            and refusal_code = 'AUTH_SESSION_EXPIRED'`,
          [w.alpha, who.actorId],
        );
        expect(ended?.n).toBe(1);
        expect(await rowsIn()).toStrictEqual(before);
        expect(await counted(who)).toBe(LIMIT - 1);
        expect(codeOf(await create(who, addressFor('room')))).toBe('applied');
        expect(answerOf(await create(who, addressFor('free')))).toStrictEqual(LIMITED);
      } finally {
        await chain.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
    SLOW,
  );
});
