// SPDX-License-Identifier: AGPL-3.0-only
/* eslint-disable max-lines-per-function, no-await-in-loop -- each case fills one account's hour in order */
//
// One email, one login, and the invitation limit: a create or resend another
// business's hold refuses `LOGIN_HELD_ELSEWHERE` counts toward the acting
// person's hourly limit, as an applied act does, so a person holding
// `access:share` cannot ask about addresses without end. The refusal itself
// is answered exactly as before and writes nothing. No other refusal counts,
// and the per-address limit still counts applied acts only. The count is
// read under the account limiter's lock, which a held-elsewhere refusal keeps
// until its own audit event is committed: acts sent at once cannot all pass.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { executeCommand } from '../../packages/core-commands/src/commands/envelope.ts';
import { INVITATION_LIMITS } from '../../packages/core-commands/src/commands/invitations.ts';
import type { CommandResult } from '../../packages/core-commands/src/commands/register-store.ts';
import { connect } from '../../packages/core-records/src/index.ts';
import { enrol, grantTo, type Member } from '../commands/fixture.ts';
import { addressFor, as, c, codeOf, noDatabase, useInvitationWorld, w } from './c39-t-world.ts';
import { latch } from './enrolment-accept-world.ts';
import { HELD_ELSEWHERE, holdIn, type HoldKind } from './held-elsewhere-world.ts';

useInvitationWorld();

const LIMIT = INVITATION_LIMITS.perAccountPerHour;
const KINDS: readonly HoldKind[] = ['pending', 'teammate', 'client'];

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

const create = async (who: Member, email: string): Promise<CommandResult> =>
  await as(who, 'invitation.create', { name: 'Ivy Invitee', email, role: 'member' });

/** The refusal as the caller sees it, without the envelope's own fields. */
const answerOf = (result: CommandResult): unknown => JSON.parse(JSON.stringify(result));

/** What one person has left behind in alpha: invitations made, and audit events by outcome. */
async function trailOf(who: Member): Promise<{ made: number; held: number; applied: number }> {
  const [row] = await w.db.admin.execute<{ made: number; held: number; applied: number }>(
    `select (select count(*)::int from public.invitations
              where business_id = $1 and created_by_actor_id = $2) as made,
            (select count(*)::int from public.audit_events
              where business_id = $1 and actor_id = $2 and outcome = 'refused'
                and refusal_code = 'LOGIN_HELD_ELSEWHERE') as held,
            (select count(*)::int from public.audit_events
              where business_id = $1 and actor_id = $2 and outcome = 'applied'
                and command in ('invitation.create', 'invitation.resend')) as applied`,
    [w.alpha, who.actorId],
  );
  return row ?? { made: -1, held: -1, applied: -1 };
}

/** Resolves once `n` backends of this database wait on an advisory lock. */
async function waitingOnAdvisory(n: number): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    const [row] = await w.db.admin.execute<{ n: number }>(
      `select count(distinct l.pid)::int as n
         from pg_locks l join pg_stat_activity a on a.pid = l.pid
        where not l.granted and l.locktype = 'advisory' and a.datname = current_database()`,
    );
    if ((row?.n ?? 0) >= n) return;
    await delay(25);
  }
  throw new Error(`NEVER_WAITED: wanted ${String(n)} waiting on an advisory lock`);
}

const peopleInAlpha = async (): Promise<number> => {
  const [row] = await w.db.admin.execute<{ n: number }>(
    'select count(*)::int as n from public.people where business_id = $1',
    [w.alpha],
  );
  return row?.n ?? -1;
};

describe.skipIf(noDatabase)('held-elsewhere refusals and the hourly invitation limit', () => {
  it('held-elsewhere refusals by one person count toward their hourly limit, each answered as before and writing nothing', async () => {
    const who = await prober();
    const people = await peopleInAlpha();
    for (let n = 0; n < LIMIT; n += 1) {
      const refused = await create(who, await heldInBravo(n));
      expect(answerOf(refused), `probe ${String(n)}`).toStrictEqual(HELD_ELSEWHERE);
    }
    expect(await trailOf(who)).toStrictEqual({ made: 0, held: LIMIT, applied: 0 });
    expect(await peopleInAlpha()).toBe(people);
    // The hour is spent: a free address is refused for the account, and another held one
    // learns nothing about the other business.
    const over = await create(who, addressFor('free'));
    expect(over).toMatchObject({ code: 'RATE_LIMITED', names: ['account'] });
    expect(await create(who, await heldInBravo(0))).toMatchObject({
      code: 'RATE_LIMITED',
      names: ['account'],
    });
    expect(await trailOf(who)).toStrictEqual({ made: 0, held: LIMIT, applied: 0 });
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
    expect(await create(who, addressFor('free'))).toMatchObject({
      code: 'RATE_LIMITED',
      names: ['account'],
    });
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
      const refused = await as(who, 'invitation.resend', { invitationId });
      expect(answerOf(refused), `resend ${String(n)}`).toStrictEqual(HELD_ELSEWHERE);
    }
    expect(await trailOf(who)).toStrictEqual({ made: 1, held: LIMIT - 1, applied: 1 });
    expect(await create(who, addressFor('free'))).toMatchObject({
      code: 'RATE_LIMITED',
      names: ['account'],
    });
  });

  it('other refusals do not count toward the person limit', async () => {
    const who = await prober();
    const mine = addressFor('mine');
    expect(codeOf(await create(who, mine))).toBe('applied');
    for (let n = 0; n < LIMIT; n += 1) {
      expect(codeOf(await create(who, 'not an address'))).toBe('FIELD_VALUE_INVALID');
      expect(codeOf(await create(who, mine))).toBe('UNIQUE_VALUE_TAKEN');
    }
    expect(codeOf(await create(who, addressFor('free')))).toBe('applied');
  });

  it('held-elsewhere creates sent at once by one person with one act of room left: one is answered, the rest are refused for the account', async () => {
    const who = await prober();
    for (let n = 0; n < LIMIT - 1; n += 1) {
      expect(codeOf(await create(who, await heldInBravo(n)))).toBe(HELD_ELSEWHERE.code);
    }
    const addresses = await Promise.all([0, 1, 2, 3, 4].map(async (n) => await heldInBravo(n)));
    // alpha's audit chain key, held on a connection of its own: every act reaches its audit
    // write and waits there, so each act's count is read before any of them commits.
    const holder = connect(w.db.appUrl);
    const [taken, gate] = [latch(), latch()];
    const holding = holder.withBusiness(w.alpha, async (tx) => {
      await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [w.alpha]);
      taken.open();
      await gate.opened;
    });
    await taken.opened;
    const pools = addresses.map(() => connect(w.db.appUrl));
    try {
      const acts = addresses.map(
        async (email, n) =>
          await executeCommand(pools[n] ?? w.db.app, w.alpha, who.presented, 'api', {
            command: 'invitation.create',
            operationId: randomUUID(),
            name: 'Ivy Invitee',
            email,
            role: 'member',
          } as never),
      );
      // Each act waits: on the chain key, or on the account limiter its first holder keeps.
      await waitingOnAdvisory(addresses.length);
      gate.open();
      await holding;
      const codes = (await Promise.all(acts)).map((result) => codeOf(result)).toSorted();
      expect(codes).toStrictEqual([
        HELD_ELSEWHERE.code,
        'RATE_LIMITED',
        'RATE_LIMITED',
        'RATE_LIMITED',
        'RATE_LIMITED',
      ]);
      expect(await trailOf(who)).toStrictEqual({ made: 0, held: LIMIT, applied: 0 });
    } finally {
      gate.open();
      await holding.catch(() => null);
      await Promise.all([holder, ...pools].map(async (pool) => await pool.close()));
    }
  });
});
