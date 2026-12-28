// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: the idle limit passing while the login provider answers a renewal is refused AUTH_SESSION_IDLE, so the page keeps the drafts; a provider refusal, a sign-out, a password reset or access ended in that time is still told as itself
//
// A tab renews just before the eight-hour idle limit, and the provider answers
// just after it. The renewal then met the idle end, so it is refused
// `AUTH_SESSION_IDLE` and the page keeps the person's drafts, also when another
// tab's renewal moved the row meanwhile. A provider that refuses the token, a
// sign-out, a password reset or access ended in that time is still told as
// itself, never as idle. Steps are ordered by the provider stand-in, never by
// a sleep.

import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import type { FactorSession, ProviderAnswer } from '../../packages/core-commands/src/index.ts';
import {
  openResetWindow,
  settleResetWindow,
} from '../../packages/core-records/src/identity/sessions.ts';
import { SESSION_IDLE_SECONDS } from '../../packages/core-records/src/index.ts';
import { personPath, serverUrl } from '../acceptance/world.ts';
import { gate } from '../support/lock-waits.ts';
import { ended, idleFor, rowOf } from './renewal-rows.ts';
import {
  adopted,
  asked,
  asOwner,
  cookieHeaders,
  memberOf,
  provideWith,
  read,
  renew,
  renewedToken,
  rotateAtProvider,
  send,
  useRenewalWorld,
  world,
  type Answered,
} from './renewal-world.ts';

useRenewalWorld('renewallateidle');

/** Waits until the provider was asked `times`, looking every 10 ms, for at most 5 seconds. */
async function askedTimes(times: number): Promise<void> {
  for (let look = 0; look < 500; look += 1) {
    if (asked.length === times) return;
    // oxlint-disable-next-line no-await-in-loop -- polls, one look at a time
    await delay(10);
  }
  throw new Error(`the provider was never asked ${String(times)} times`);
}

type Who = Awaited<ReturnType<typeof adoptedMember>>;

async function adoptedMember() {
  const who = await memberOf();
  return { ...(await adopted({ subject: who.subject })), personId: who.personId };
}

/** One renewal held at the provider while `meanwhile` happens, then the idle limit passes. */
async function renewedLate(
  who: Who,
  answer: (refreshToken: string) => Promise<ProviderAnswer<FactorSession>>,
  meanwhile: (who: Who) => Promise<void> = async () => await Promise.resolve(),
): Promise<Answered> {
  const held = gate();
  provideWith(async (refreshToken) => {
    await held.promise;
    return await answer(refreshToken);
  });
  const renewing = renew(who.token);
  await askedTimes(1);
  await meanwhile(who);
  await idleFor(who.sessionId, SESSION_IDLE_SECONDS + 1);
  held.release();
  return await renewing;
}

async function keptIdle(sessionId: string): Promise<boolean> {
  const rows = await world.db.admin.execute<{ readonly n: number }>(
    'select count(*)::int as n from ops.idle_ended_sessions where session_id = $1::uuid',
    [sessionId],
  );
  return (rows[0]?.n ?? 0) > 0;
}

const signOut = async (who: Who): Promise<void> => {
  const path = personPath('alpha', '/account/sessions/sign-out');
  const out = await send(path, cookieHeaders(who.token), {});
  expect(out.status, out.text).toBe(200);
};

const resetPassword = async (who: Who): Promise<void> => {
  await world.db.app.withBusiness(world.alpha, async (tx) => {
    await settleResetWindow(tx, await openResetWindow(tx, who.subject));
  });
};

const endAccess = async (who: Who): Promise<void> => {
  const result = (await asOwner('access.end', { holderId: who.personId })) as {
    readonly refused?: boolean;
  };
  expect(result.refused, JSON.stringify(result)).not.toBe(true);
};

describe.skipIf(serverUrl === undefined)(
  'the idle limit passing while the provider answers',
  () => {
    it('is refused as idle then and after, and the token minted meanwhile opens nothing', async () => {
      const who = await adoptedMember();
      let minted: string | undefined;
      const late = await renewedLate(who, async (refreshToken) => {
        const answer = await rotateAtProvider(refreshToken);
        if (answer.ok) minted = answer.value.accessToken;
        return answer;
      });

      expect([late.status, late.code]).toEqual([401, 'AUTH_SESSION_IDLE']);
      expect(renewedToken(late)).toBeUndefined();
      expect(await rowOf(who.sessionId)).toBeUndefined();
      expect(await ended(who.sessionId)).toBe(true);
      expect(await keptIdle(who.sessionId)).toBe(true);
      expect(minted).toBeDefined();
      expect((await read(minted ?? '')).code).toBe('AUTH_SESSION_EXPIRED');
      expect((await renew(who.token)).code).toBe('AUTH_SESSION_IDLE');
    });

    it('is refused as idle in a second tab too, whose row the first tab’s renewal moved', async () => {
      const who = await adoptedMember();
      // Both reach the provider before either is answered; then one, and later the other.
      const [early, held] = [gate(), gate()];
      let first = true;
      provideWith(async (refreshToken) => {
        const mine = first ? early : held;
        first = false;
        await mine.promise;
        return await rotateAtProvider(refreshToken);
      });
      const tabs = [renew(who.token), renew(who.token)] as const;
      await askedTimes(2);
      early.release();
      const moved = await Promise.race(tabs);
      expect(moved.status, moved.text).toBe(200);
      await idleFor(who.sessionId, SESSION_IDLE_SECONDS + 1);
      held.release();
      const answers = await Promise.all(tabs);
      expect(answers.map((each) => each.code).toSorted()).toEqual(['AUTH_SESSION_IDLE', 'ok']);
    });
  },
);

describe.skipIf(serverUrl === undefined)('another ending while the provider answers', () => {
  it('a provider that refuses the token is a revocation, never idle', async () => {
    const who = await adoptedMember();
    const late = await renewedLate(
      who,
      async () => await Promise.resolve({ ok: false, fault: 'refused' }),
    );
    expect(late.code).toBe('AUTH_SESSION_EXPIRED');
    expect(await keptIdle(who.sessionId)).toBe(false);
    expect((await renew(who.token)).code).toBe('AUTH_SESSION_EXPIRED');
  });

  it.each([
    ['a sign-out', signOut, 'AUTH_SESSION_EXPIRED'],
    ['a password reset', resetPassword, 'AUTH_SESSION_EXPIRED'],
    ['access ended', endAccess, 'AUTH_ACCESS_ENDED'],
  ] as const)('%s in that time still wins over the idle end', async (_name, ending, code) => {
    const who = await adoptedMember();
    const late = await renewedLate(who, rotateAtProvider, ending);
    expect(late.code, late.text).toBe(code);
    expect(renewedToken(late)).toBeUndefined();
  });

  it('access ended, then the row swept as idle by another sign-in, is told as access ended', async () => {
    const who = await adoptedMember();
    const late = await renewedLate(who, rotateAtProvider, async () => {
      await endAccess(who);
      await idleFor(who.sessionId, SESSION_IDLE_SECONDS + 1);
      await adopted();
      expect(await rowOf(who.sessionId)).toBeUndefined();
      expect(await keptIdle(who.sessionId)).toBe(true);
    });
    expect(late.code, late.text).toBe('AUTH_ACCESS_ENDED');
    expect(renewedToken(late)).toBeUndefined();
  });

  it('access ended, then the idle limit passed before the next renewal, is told as access ended', async () => {
    const who = await adoptedMember();
    await endAccess(who);
    await idleFor(who.sessionId, SESSION_IDLE_SECONDS + 1);
    const codes = [(await renew(who.token)).code, (await renew(who.token)).code];
    expect(codes).toEqual(['AUTH_ACCESS_ENDED', 'AUTH_ACCESS_ENDED']);
    expect(await ended(who.sessionId)).toBe(true);
    expect(asked).toEqual([]);
  });
});
