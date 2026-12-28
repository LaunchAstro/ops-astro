// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: a LOGIN_HELD_ELSEWHERE refusal of invitation.create or invitation.resend counts toward the person's hourly invitation limit and no other refusal does, a replay adds no charge, the refusal leaves an expired invitation as it was, the hour edge holds while a probe waits, and probes sent at once wait behind the person limiter so the limit is never over-run
/* eslint-disable max-lines, max-lines-per-function, no-await-in-loop -- each case fills one person's hour in order */
//
// One email, one login, and the invitation limit: a create or resend another
// business's hold refuses `LOGIN_HELD_ELSEWHERE` counts toward the acting
// person's hourly limit, as an applied act does, so a person holding
// `access:share` cannot ask about addresses without end. The refusal itself
// is answered exactly as before and writes nothing; its replay charges
// nothing. No other refusal counts, and the per-address limit still counts
// applied acts only. The hour is the counting transaction's own: an event
// exactly an hour before its start no longer counts. The count is read under
// the person's limiter lock, which a held-elsewhere refusal keeps until its
// audit event commits, so acts sent at once cannot all pass.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { INVITATION_LIMITS } from '../../packages/core-commands/src/commands/invitations.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { connect, type Database } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { addressFor, c, codeOf, noDatabase, useInvitationWorld, w } from './c39-t-world.ts';
import { latch } from './enrolment-accept-world.ts';
import { HELD_ELSEWHERE, holdIn, type HoldKind } from './held-elsewhere-world.ts';

useInvitationWorld();

const LIMIT = INVITATION_LIMITS.perAccountPerHour;
const KINDS: readonly HoldKind[] = ['pending', 'teammate', 'client'];
const OVER_ACCOUNT = { code: 'RATE_LIMITED', names: ['account'] };
const BOUND = 20_000;

/** A fresh person holding `access:share` in alpha, so no case spends another's hour. */
async function prober(): Promise<Member> {
  const who = await enrol(w.db.app, w.alpha, `Prober ${randomUUID().slice(0, 6)}`);
  await w.db.app.withBusiness(w.alpha, async (tx) => {
    await grantTo(tx, who, 'share', undefined, false, 'access');
  });
  return who;
}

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

/** One act as `who` in alpha, on `database`, under `operationId`. */
async function act(
  who: Member,
  command: string,
  body: Readonly<Record<string, unknown>>,
  { database = w.db.app, operationId = randomUUID() } = {},
): Promise<CommandResult> {
  return await executeCommand(database, w.alpha, who.presented, 'api', {
    command,
    operationId,
    ...body,
  } as never);
}

type OperationId = ReturnType<typeof randomUUID>;

const create = async (
  who: Member,
  email: string,
  options: { database?: Database; operationId?: OperationId } = {},
): Promise<CommandResult> =>
  await act(who, 'invitation.create', { name: 'Ivy Invitee', email, role: 'member' }, options);

/** The answer as the caller receives it. */
const answerOf = (result: CommandResult): unknown => JSON.parse(JSON.stringify(result));

/** `n` acts by `who` that count: held-elsewhere refusals, or applied creates. */
async function spend(who: Member, n: number, kind: 'held' | 'applied'): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    const email = kind === 'held' ? await heldInBravo(i) : addressFor('spent');
    expect(codeOf(await create(who, email)), `${kind} ${String(i)}`).toBe(
      kind === 'held' ? HELD_ELSEWHERE.code : 'applied',
    );
  }
}

/** What one person has left behind in alpha: invitations made, and audit events by kind. */
async function trailOf(
  who: Member,
): Promise<{ made: number; held: number; applied: number; replayed: number }> {
  const [row] = await w.db.admin.execute<{
    made: number;
    held: number;
    applied: number;
    replayed: number;
  }>(
    `select (select count(*)::int from public.invitations
              where business_id = $1 and created_by_actor_id = $2) as made,
            (select count(*)::int from public.audit_events
              where business_id = $1 and actor_id = $2 and outcome = 'refused'
                and refusal_code = 'LOGIN_HELD_ELSEWHERE') as held,
            (select count(*)::int from public.audit_events
              where business_id = $1 and actor_id = $2 and outcome = 'applied'
                and command in ('invitation.create', 'invitation.resend')) as applied,
            (select count(*)::int from public.audit_events
              where business_id = $1 and actor_id = $2 and outcome = 'replayed') as replayed`,
    [w.alpha, who.actorId],
  );
  return row ?? { made: -1, held: -1, applied: -1, replayed: -1 };
}

/** What alpha holds that a refusal must not add to. */
async function alphaRows(): Promise<{ people: number; invitations: number; actors: number }> {
  const [row] = await w.db.admin.execute<{ people: number; invitations: number; actors: number }>(
    `select (select count(*)::int from public.people where business_id = $1) as people,
            (select count(*)::int from public.invitations where business_id = $1) as invitations,
            (select count(*)::int from public.actors where business_id = $1) as actors`,
    [w.alpha],
  );
  return row ?? { people: -1, invitations: -1, actors: -1 };
}

/** The register rows and audit events one operation left, by outcome. */
async function operationTrail(
  operationId: string,
): Promise<{ register: number; events: string[] }> {
  const [register] = await w.db.admin.execute<{ n: number }>(
    'select count(*)::int as n from public.operations where business_id = $1 and operation_id = $2',
    [w.alpha, operationId],
  );
  const events = await w.db.admin.execute<{ outcome: string }>(
    `select outcome from public.audit_events
      where business_id = $1 and operation_id = $2 order by seq`,
    [w.alpha, operationId],
  );
  return { register: register?.n ?? -1, events: events.map((event) => event.outcome) };
}

// --- Locks, observed on the database's own lock table ---

/** The person limiter's lock key, as `hasRoom` names it. */
const accountKey = (who: Member): string => `limit:${w.alpha}:invitation:account:${who.actorId}`;

/** Backends holding (granted) or waiting on (not granted) one advisory key. */
async function onKey(key: string): Promise<{ holders: number[]; waiters: number[] }> {
  const rows = await w.db.admin.execute<{ pid: number; granted: boolean }>(
    `select l.pid, l.granted from pg_locks l
      where l.locktype = 'advisory' and l.objsubid = 1
        and l.database = (select oid from pg_database where datname = current_database())
        and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)`,
    [key],
  );
  return {
    holders: rows.filter((row) => row.granted).map((row) => row.pid),
    waiters: rows.filter((row) => !row.granted).map((row) => row.pid),
  };
}

/** Backends of this database waiting on any advisory lock. */
async function advisoryWaiters(): Promise<number[]> {
  const rows = await w.db.admin.execute<{ pid: number }>(
    `select distinct l.pid from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where not l.granted and l.locktype = 'advisory' and a.datname = current_database()`,
  );
  return rows.map((row) => row.pid);
}

/** Resolves once `n` backends wait on an advisory lock; fails naming `step` otherwise. */
async function untilWaiting(n: number, step: string): Promise<number[]> {
  for (let tries = 0; tries < 400; tries += 1) {
    const waiting = await advisoryWaiters();
    if (waiting.length >= n) return waiting;
    await delay(25);
  }
  throw new Error(`NEVER_WAITED: ${step} (wanted ${String(n)} waiting on an advisory lock)`);
}

/** An advisory key held in alpha on a connection of its own until released. */
async function holding(key: string): Promise<{ release: () => Promise<void> }> {
  const db = connect(w.db.appUrl);
  const [taken, gate] = [latch(), latch()];
  const done = db.withBusiness(w.alpha, async (tx) => {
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

describe.skipIf(noDatabase)('held-elsewhere refusals and the hourly invitation limit', () => {
  it('held-elsewhere refusals by one person count toward their hourly limit, each answered as before, writing nothing, and a replay charges nothing', async () => {
    const who = await prober();
    const before = await alphaRows();
    for (let n = 0; n < LIMIT - 1; n += 1) {
      const refused = await create(who, await heldInBravo(n));
      expect(answerOf(refused), `probe ${String(n)}`).toStrictEqual(HELD_ELSEWHERE);
    }
    expect(await trailOf(who)).toStrictEqual({ made: 0, held: LIMIT - 1, applied: 0, replayed: 0 });
    expect(await alphaRows()).toStrictEqual(before);
    // A stored refusal sent again by its operation id answers the same and charges nothing.
    const operationId = randomUUID();
    const email = await heldInBravo(0);
    const first = await create(who, email, { operationId });
    expect(answerOf(first)).toStrictEqual(HELD_ELSEWHERE);
    const replay = await create(who, email, { operationId });
    expect(answerOf(replay)).toStrictEqual(answerOf(first));
    expect(await operationTrail(operationId)).toStrictEqual({
      register: 1,
      events: ['refused', 'replayed'],
    });
    expect(await trailOf(who)).toStrictEqual({ made: 0, held: LIMIT, applied: 0, replayed: 1 });
    // The hour is spent: a free address is refused for the account, and another held one
    // learns nothing about the other business.
    expect(await create(who, addressFor('free'))).toMatchObject(OVER_ACCOUNT);
    expect(await create(who, await heldInBravo(1))).toMatchObject(OVER_ACCOUNT);
    expect(await trailOf(who)).toStrictEqual({ made: 0, held: LIMIT, applied: 0, replayed: 1 });
    expect(await alphaRows()).toStrictEqual(before);
    // Another person's hour is their own.
    expect(codeOf(await create(c.second, addressFor('other')))).toBe('applied');
  });

  it('applied invitations and held-elsewhere refusals add up to one hourly limit', async () => {
    const who = await prober();
    for (let n = 0; n < LIMIT; n += 1) {
      const result = await create(who, n % 2 === 0 ? addressFor('mixed') : await heldInBravo(n));
      expect(codeOf(result), `act ${String(n)}`).toBe(
        n % 2 === 0 ? 'applied' : HELD_ELSEWHERE.code,
      );
    }
    expect(await create(who, addressFor('free'))).toMatchObject(OVER_ACCOUNT);
  });

  it('a resend refused because another business has come to hold the address counts toward the person limit, and not toward the address limit', async () => {
    const who = await prober();
    const email = addressFor('resent');
    const made = await create(who, email);
    expect(codeOf(made)).toBe('applied');
    const invitationId = String((made as { recordId: string }).recordId);
    await holdIn(w.db.app, w.bravo, email, 'teammate', c.bravoAdmin.actorId);
    // More resends than the address's own limit: refusals never spend the address's hour.
    for (let n = 1; n < LIMIT; n += 1) {
      const refused = await act(who, 'invitation.resend', { invitationId });
      expect(answerOf(refused), `resend ${String(n)}`).toStrictEqual(HELD_ELSEWHERE);
    }
    expect(await trailOf(who)).toStrictEqual({
      made: 1,
      held: LIMIT - 1,
      applied: 1,
      replayed: 0,
    });
    expect(await create(who, addressFor('free'))).toMatchObject(OVER_ACCOUNT);
  });

  it('other refusals do not count toward the person limit: the room left is exactly what applied acts used', async () => {
    const who = await prober();
    // Three applied acts on one address use its hour; the fourth is refused for the address.
    const mine = addressFor('mine');
    const made = await create(who, mine);
    const invitationId = String((made as { recordId: string }).recordId);
    for (let n = 1; n < INVITATION_LIMITS.perAddressPerHour; n += 1) {
      expect(codeOf(await act(who, 'invitation.resend', { invitationId }))).toBe('applied');
    }
    let used = INVITATION_LIMITS.perAddressPerHour;
    for (let n = 0; n < LIMIT; n += 1) {
      expect(await act(who, 'invitation.resend', { invitationId })).toMatchObject({
        code: 'RATE_LIMITED',
        names: ['email'],
      });
      expect(codeOf(await create(who, 'not an address'))).toBe('FIELD_VALUE_INVALID');
    }
    // Another address already pending in alpha.
    const pending = addressFor('pending');
    expect(codeOf(await create(c.second, pending))).toBe('applied');
    for (let n = 0; n < LIMIT; n += 1) {
      expect(codeOf(await create(who, pending))).toBe('UNIQUE_VALUE_TAKEN');
    }
    // Exactly the room the applied acts left.
    for (; used < LIMIT; used += 1) {
      expect(codeOf(await create(who, addressFor('room'))), `act ${String(used)}`).toBe('applied');
    }
    expect(await create(who, addressFor('free'))).toMatchObject(OVER_ACCOUNT);
  });

  it('a held-elsewhere create that met its own expired invitation undoes the expiry and writes only its register row and refused event', async () => {
    const who = await prober();
    const email = addressFor('lapsed');
    const made = await create(who, email);
    const invitationId = String((made as { recordId: string }).recordId);
    await w.db.admin.execute(
      `update public.invitations set expires_at = now() - interval '1 minute' where id = $1`,
      [invitationId],
    );
    await holdIn(w.db.app, w.bravo, email, 'teammate', c.bravoAdmin.actorId);
    const row = async () =>
      await w.db.admin.execute(
        'select state, revision, ended_at, expires_at from public.invitations where id = $1',
        [invitationId],
      );
    const expiries = async () =>
      await w.db.admin.execute<{ n: number }>(
        `select count(*)::int as n from public.audit_events
          where business_id = $1 and command = 'invitation.expire' and subject_record_id = $2`,
        [w.alpha, invitationId],
      );
    const [lapsedBefore, rowsBefore, expiriesBefore] = [
      await row(),
      await alphaRows(),
      await expiries(),
    ];
    expect(lapsedBefore[0]).toMatchObject({ state: 'pending', ended_at: null });
    const operationId = randomUUID();
    expect(answerOf(await create(who, email, { operationId }))).toStrictEqual(HELD_ELSEWHERE);
    expect(await row()).toStrictEqual(lapsedBefore);
    expect(await alphaRows()).toStrictEqual(rowsBefore);
    expect(await expiries()).toStrictEqual(expiriesBefore);
    expect(await operationTrail(operationId)).toStrictEqual({ register: 1, events: ['refused'] });
  });

  // The counting transaction's start, pinned: its `now()` is its `xact_start`, read while it
  // waits on the person limiter; one counted event is then moved to that start less an hour,
  // give or take a microsecond, before the act counts.
  it.each([
    { edge: 'held', shift: '1 microsecond', answer: 'RATE_LIMITED' },
    { edge: 'held', shift: '0', answer: HELD_ELSEWHERE.code },
    { edge: 'held', shift: '-1 microsecond', answer: HELD_ELSEWHERE.code },
    { edge: 'applied', shift: '1 microsecond', answer: 'RATE_LIMITED' },
    { edge: 'applied', shift: '0', answer: HELD_ELSEWHERE.code },
  ] as const)(
    'a $edge act at the hour floor shifted by $shift is answered $answer',
    async ({ edge, shift, answer }) => {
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
        const counted = create(who, await heldInBravo(0), { database: db });
        await untilWaiting(1, 'the act waits on the person limiter');
        const { waiters } = await onKey(accountKey(who));
        expect(waiters).toHaveLength(1);
        await w.db.admin.transaction(async (execute) => {
          await execute('set local session_replication_role = replica');
          await execute(
            `update public.audit_events
                set occurred_at = (select xact_start from pg_stat_activity where pid = $2)
                                  - interval '1 hour' + $3::interval
              where id = $1`,
            [moved?.id, waiters[0], shift],
          );
        });
        await blocker.release();
        expect(codeOf(await within(counted, 'the act after the blocker'))).toBe(answer);
      } finally {
        await blocker.release();
        await db.close();
      }
    },
  );

  // A fixed schedule: alpha's audit chain key is held, so the leader stops at its audit write;
  // it must still hold the person limiter there, and the followers must wait behind it.
  it.each([
    { leader: 'held', followers: ['held', 'held', 'held'] },
    { leader: 'held', followers: ['applied', 'held', 'applied'] },
    { leader: 'applied', followers: ['held', 'held', 'held'] },
  ] as const)(
    'with one act of room left, a $leader leader and followers $followers sent behind it: only the leader is answered',
    async ({ leader, followers }) => {
      const who = await prober();
      await spend(who, LIMIT - 1, 'held');
      const addressOf = async (kind: 'held' | 'applied', n: number): Promise<string> =>
        kind === 'held' ? await heldInBravo(n) : addressFor('raced');
      const leaderAddress = await addressOf(leader, 0);
      const followerAddresses = await Promise.all(
        followers.map(async (kind, n) => await addressOf(kind, n + 1)),
      );
      const chain = await holding(w.alpha);
      const pools = [leaderAddress, ...followerAddresses].map(() => connect(w.db.appUrl));
      try {
        const first = create(who, leaderAddress, { database: pools[0] ?? w.db.app });
        const [leaderPid] = await untilWaiting(1, 'the leader waits on the audit chain');
        expect((await onKey(accountKey(who))).holders).toStrictEqual([leaderPid]);
        const rest = followerAddresses.map(
          async (email, n) => await create(who, email, { database: pools[n + 1] ?? w.db.app }),
        );
        await untilWaiting(1 + followers.length, 'the followers wait');
        expect((await onKey(accountKey(who))).waiters).toHaveLength(followers.length);
        await chain.release();
        const answers = await within(Promise.all([first, ...rest]), 'the raced acts');
        expect(answers.map((answer) => codeOf(answer))).toStrictEqual([
          leader === 'held' ? HELD_ELSEWHERE.code : 'applied',
          ...followers.map(() => 'RATE_LIMITED'),
        ]);
        const trail = await trailOf(who);
        expect(trail.held + trail.applied).toBe(LIMIT);
      } finally {
        await chain.release();
        await Promise.all(pools.map(async (pool) => await pool.close()));
      }
    },
  );
});
