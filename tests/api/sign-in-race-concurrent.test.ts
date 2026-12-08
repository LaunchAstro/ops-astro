// SPDX-License-Identifier: AGPL-3.0-only
//
// #2717 race attacks 2 and 4: sign-ins at once, and a login's businesses
// changing under a sign-in. The API runs over pools of its own (four
// connections each), so two requests really are in the database together:
// where a case needs them to meet, each waits at the ending's lock until all
// have arrived, inside their own open transactions. Every interleaving is
// forced by a stop in the real path; nothing is timed by a sleep.

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SignInLookup } from '../../packages/core-records/src/identity/sign-in.ts';
import {
  connect,
  connectAsAdmin,
  type AdminConnection,
  type Database,
} from '../../packages/core-records/src/tenancy/database.ts';
import { serverUrl } from '../acceptance/world.ts';
import { gate } from '../support/lock-waits.ts';
import {
  build,
  ended,
  memberIn,
  OWN_PAGES,
  post,
  seen,
  signals,
  tokenFor,
  useSignInWorld,
  world,
  type Posted,
} from './sign-in-world.ts';

useSignInWorld('signinrace2');

const LOGOUT = 'POST /logout?scope=local';
const TWO = 'login-in-two-businesses';

let appPool: Database;
let lookupPool: AdminConnection;

beforeAll(() => {
  if (serverUrl === undefined) return;
  const admin = new URL(process.env['DATABASE_ADMIN_URL'] ?? process.env['DATABASE_URL'] ?? '');
  admin.pathname = `/${world.db.name}`;
  appPool = connect(world.db.appUrl, { max: 4 });
  lookupPool = connectAsAdmin(admin.toString(), { max: 4 });
});

afterAll(async () => {
  await appPool?.close();
  await lookupPool?.close();
});

interface Hooks {
  /** After the lookup's transaction commits, before anything else of that request. */
  readonly afterLookup?: () => Promise<void>;
  /** Inside the ending's transaction, before it takes the session's key. */
  readonly atEnding?: () => Promise<void>;
  /** Whether this ending's transaction fails (an outage after the lookup answered). */
  readonly endingFails?: () => boolean;
}

/** The sign-in login over its own pool, with `hooks` at the lookup and the ending. */
function lookupWith(hooks: Hooks): SignInLookup {
  return {
    async transaction(run, options) {
      const seenKind: { kind: 'lookup' | 'ending' | 'other' } = { kind: 'other' };
      const result = await lookupPool.transaction(async (own) => {
        const execute = async (text: string, parameters?: readonly unknown[]): Promise<unknown> => {
          if (text.includes('pg_advisory_xact_lock')) {
            seenKind.kind = 'ending';
            if (hooks.endingFails?.() === true) throw new Error('the sign-in login dropped');
            await hooks.atEnding?.();
          }
          if (text.includes('sign_in_businesses')) seenKind.kind = 'lookup';
          return await own(text, parameters);
        };
        return await run(execute as AdminConnection['execute']);
      }, options);
      if (seenKind.kind === 'lookup') await hooks.afterLookup?.();
      return result;
    },
  };
}

/** Holds each arrival until `count` have arrived (or three seconds pass). */
function barrier(count: number): { readonly arrive: () => Promise<void>; arrived: number } {
  const all = gate();
  const state = {
    arrived: 0,
    async arrive(): Promise<void> {
      state.arrived += 1;
      if (state.arrived >= count) all.release();
      await Promise.race([all.promise, delay(3000)]);
    },
  };
  return state;
}

const plain = (): ReturnType<typeof build> => build(lookupPool, appPool);
const via = (hooks: Hooks): ReturnType<typeof build> => build(lookupWith(hooks), appPool);

const refusalText = async (): Promise<string> =>
  (await post('business', undefined, {}, OWN_PAGES, '', plain())).text;

const logouts = (): number => seen.filter((each) => each.route === LOGOUT).length;
const twoSignals = (): number => signals.filter((each) => String(each.kind) === TWO).length;

function noServerError(answers: readonly Posted[]): void {
  for (const [index, answer] of answers.entries()) {
    expect(answer.status, `answer ${index}: ${answer.text}`).toBeLessThan(500);
  }
}

describe.skipIf(serverUrl === undefined)('#2717 race: sign-ins at once', () => {
  it('2. two sign-ins at once for one session of a login with no business: both the one refusal, one ending, one provider sign-out', async () => {
    const subject = `nobody-${randomUUID()}`;
    const session = randomUUID();
    const token = await tokenFor(subject, session);
    const meet = barrier(2);
    const api = via({ atEnding: meet.arrive });
    const answers = await Promise.all([
      post('business', token, {}, OWN_PAGES, '', api),
      post('business', token, {}, OWN_PAGES, '', api),
    ]);
    expect(meet.arrived, 'both endings were open together').toBe(2);
    noServerError(answers);
    const expected = await refusalText();
    expect(answers.map((each) => each.text)).toEqual([expected, expected]);
    expect(await ended(session)).toBe(true);
    expect(logouts(), 'the provider is asked once').toBe(1);
  });

  it('2. two sign-ins at once for one session of a login in two businesses: one ending, one sign-out, one alert', async () => {
    const subject = `twice-${randomUUID()}`;
    await memberIn('alpha', subject);
    await memberIn('bravo', subject);
    const session = randomUUID();
    const token = await tokenFor(subject, session);
    const meet = barrier(2);
    const api = via({ atEnding: meet.arrive });
    const answers = await Promise.all([
      post('business', token, {}, OWN_PAGES, '', api),
      post('business', token, {}, OWN_PAGES, '', api),
    ]);
    expect(meet.arrived).toBe(2);
    noServerError(answers);
    expect(await ended(session)).toBe(true);
    expect(logouts(), 'the provider is asked once').toBe(1);
    expect(twoSignals(), 'the data error is reported once for the session').toBe(1);
  });

  it('2. two sign-ins at once for one session refused by its business: one ending, one sign-out', async () => {
    const subject = `refused-${randomUUID()}`;
    const { personId } = await memberIn('alpha', subject);
    await world.db.admin.execute(
      `update public.memberships set active = false, ended_at = now()
        where business_id = $1 and person_id = $2`,
      [world.alpha, personId],
    );
    const session = randomUUID();
    const token = await tokenFor(subject, session);
    const meet = barrier(2);
    const api = via({ atEnding: meet.arrive });
    const answers = await Promise.all([
      post('business', token, {}, OWN_PAGES, '', api),
      post('business', token, {}, OWN_PAGES, '', api),
    ]);
    expect(meet.arrived).toBe(2);
    noServerError(answers);
    expect(answers.every((each) => each.body['key'] === undefined)).toBe(true);
    expect(await ended(session)).toBe(true);
    expect(logouts()).toBe(1);
  });

  it('2. two sessions of one login in two businesses at once: each ended, each signed out once with its own token, one alert per session', async () => {
    const subject = `twice-two-${randomUUID()}`;
    await memberIn('alpha', subject);
    await memberIn('bravo', subject);
    const [one, two] = [randomUUID(), randomUUID()];
    const tokens = [await tokenFor(subject, one), await tokenFor(subject, two)];
    const meet = barrier(2);
    const api = via({ atEnding: meet.arrive });
    const answers = await Promise.all(
      tokens.map(async (token) => await post('business', token, {}, OWN_PAGES, '', api)),
    );
    expect(meet.arrived).toBe(2);
    noServerError(answers);
    expect([await ended(one), await ended(two)]).toEqual([true, true]);
    expect(
      seen
        .filter((each) => each.route === LOGOUT)
        .map((each) => each.authorization)
        .toSorted(),
    ).toEqual(tokens.map((token) => `Bearer ${token}`).toSorted());
    expect(twoSignals()).toBe(2);
  });

  it('2. two business calls and an abandon at once on one session of a login with no business: one ending, one sign-out, no 5xx', async () => {
    const subject = `nobody-three-${randomUUID()}`;
    const session = randomUUID();
    const token = await tokenFor(subject, session);
    const meet = barrier(3);
    const api = via({ atEnding: meet.arrive });
    const answers = await Promise.all([
      post('business', token, {}, OWN_PAGES, '', api),
      post('abandon', token, {}, OWN_PAGES, '', api),
      post('business', token, {}, OWN_PAGES, '', api),
    ]);
    expect(meet.arrived).toBe(3);
    noServerError(answers);
    expect(answers[1]?.body).toEqual({ ok: true });
    expect(await ended(session)).toBe(true);
    expect(logouts()).toBe(1);
  });

  it('2. an ending that fails after the lookup answered is not lost silently: the answer is 503 (the page tries again) or the session is ended', async () => {
    const subject = `lost-${randomUUID()}`;
    const session = randomUUID();
    const token = await tokenFor(subject, session);
    const answer = await post(
      'business',
      token,
      {},
      OWN_PAGES,
      '',
      via({ endingFails: () => true }),
    );
    const endedNow = await ended(session);
    expect(
      answer.status === 503 || endedNow,
      `the ending failed, the answer was ${answer.status} and the session ended: ${endedNow}`,
    ).toBe(true);
  });

  it('2. a login in two businesses whose first ending fails and whose replay then ends it raises the alert once for the session', async () => {
    const subject = `twice-retry-${randomUUID()}`;
    await memberIn('alpha', subject);
    await memberIn('bravo', subject);
    const session = randomUUID();
    const token = await tokenFor(subject, session);
    let first = true;
    const api = via({
      endingFails: () => {
        const fails = first;
        first = false;
        return fails;
      },
    });
    const answers = [
      await post('business', token, {}, OWN_PAGES, '', api),
      await post('business', token, {}, OWN_PAGES, '', api),
    ];
    // The failed ending is an outage (F2): 503, so the page sends it again, and that replay ends it.
    expect(answers.map((answer) => answer.status)).toEqual([503, 401]);
    expect(await ended(session)).toBe(true);
    expect(logouts()).toBe(1);
    expect(twoSignals(), 'one half-made sign-in, alerted twice').toBe(1);
  });
});

describe.skipIf(serverUrl === undefined)(
  '#2717 race: a login’s businesses change under a sign-in',
  () => {
    it('4. a second login row added in bravo after the lookup, before the business transaction: the sign-in commits after it, so no alpha key', async () => {
      const subject = `grows-${randomUUID()}`;
      await memberIn('alpha', subject);
      const session = randomUUID();
      let added = false;
      const answer = await post(
        'business',
        await tokenFor(subject, session),
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            if (added) return;
            added = true;
            await memberIn('bravo', subject);
          },
        }),
      );
      expect(added).toBe(true);
      expect(answer.status).toBeLessThan(500);
      expect(
        answer.body['key'],
        'a login committed into two businesses before the sign-in committed was answered a key',
      ).toBeUndefined();
    });

    it('4. the bravo login row removed after the lookup saw two: the one refusal, ended once, alerted once, no 5xx; the next sign-in lands in alpha', async () => {
      const subject = `shrinks-${randomUUID()}`;
      await memberIn('alpha', subject);
      const bravo = await memberIn('bravo', subject);
      const session = randomUUID();
      let removed = false;
      const answer = await post(
        'business',
        await tokenFor(subject, session),
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            if (removed) return;
            removed = true;
            await world.db.admin.transaction(async (execute) => {
              await execute(
                'delete from public.person_logins where business_id = $1 and login_id = $2',
                [world.bravo, bravo.loginId],
              );
              await execute('delete from public.logins where business_id = $1 and id = $2', [
                world.bravo,
                bravo.loginId,
              ]);
            });
          },
        }),
      );
      expect(removed).toBe(true);
      expect(answer.status).toBe(401);
      expect(answer.text).toBe(await refusalText());
      expect(await ended(session)).toBe(true);
      expect(logouts()).toBe(1);
      expect(twoSignals()).toBe(1);
      const next = await post('business', await tokenFor(subject), {}, OWN_PAGES, '', plain());
      expect(next.body).toEqual({ answer: 'business', key: 'alpha' });
    });

    it('4. an abandon committed between the lookup and the ending of a business call on one session of a login in two businesses: the data error is still alerted once', async () => {
      const subject = `twice-abandon-${randomUUID()}`;
      await memberIn('alpha', subject);
      await memberIn('bravo', subject);
      const session = randomUUID();
      const token = await tokenFor(subject, session);
      let abandoned: Posted | undefined;
      const answer = await post(
        'business',
        token,
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            abandoned ??= await post('abandon', token, {}, OWN_PAGES, '', plain());
          },
        }),
      );
      expect(abandoned?.body).toEqual({ ok: true });
      expect(answer.status).toBe(401);
      expect(await ended(session)).toBe(true);
      expect(logouts(), 'the provider is asked once').toBe(1);
      expect(twoSignals(), 'the login in two businesses was never reported').toBe(1);
    });

    it('4. an abandon committed between the lookup and the business transaction of a member’s call on the same session: no key', async () => {
      const subject = `abandon-member-${randomUUID()}`;
      await memberIn('alpha', subject);
      const session = randomUUID();
      const token = await tokenFor(subject, session);
      let abandoned: Posted | undefined;
      const answer = await post(
        'business',
        token,
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            abandoned ??= await post('abandon', token, {}, OWN_PAGES, '', plain());
          },
        }),
      );
      expect(abandoned?.body).toEqual({ ok: true });
      expect([answer.status, answer.body['key']]).toEqual([401, undefined]);
      expect(answer.text).toBe(await refusalText());
      expect(logouts()).toBe(1);
    });

    it('4. an abandon of another session of the same login, mid-call: the call’s own session answers its key and is not ended', async () => {
      const subject = `abandon-other-${randomUUID()}`;
      await memberIn('alpha', subject);
      const [mine, other] = [randomUUID(), randomUUID()];
      const otherToken = await tokenFor(subject, other);
      let abandoned: Posted | undefined;
      const answer = await post(
        'business',
        await tokenFor(subject, mine),
        {},
        OWN_PAGES,
        '',
        via({
          afterLookup: async () => {
            abandoned ??= await post('abandon', otherToken, {}, OWN_PAGES, '', plain());
          },
        }),
      );
      expect(abandoned?.body).toEqual({ ok: true });
      expect(answer.body).toEqual({ answer: 'business', key: 'alpha' });
      expect([await ended(mine), await ended(other)]).toEqual([false, true]);
    });
  },
);
