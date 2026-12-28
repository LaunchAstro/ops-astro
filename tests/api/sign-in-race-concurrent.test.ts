// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance isolation: sign-ins at once (#2717): two calls on one session end it once, sign out once and report a two-business login once, and an ending that fails is retried rather than lost
//
// #2717 race attack 2: sign-ins at once (attack 4, a login's businesses
// changing under a sign-in, is sign-in-race-two-businesses). The API runs over pools of its own (four
// connections each), so two requests really are in the database together:
// where a case needs them to meet, each waits at the ending's lock until all
// have arrived, inside their own open transactions. Every interleaving is
// forced by a stop in the real path; nothing is timed by a sleep.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import {
  ended,
  memberIn,
  OWN_PAGES,
  post,
  seen,
  tokenFor,
  useSignInWorld,
  world,
} from './sign-in-world.ts';
import {
  barrier,
  LOGOUT,
  logouts,
  noServerError,
  refusalText,
  twoSignals,
  useRacePools,
  via,
} from './sign-in-race-pools.ts';

useSignInWorld('signinrace2');
useRacePools();

describe.skipIf(serverUrl === undefined)('sign-in race: sign-ins at once', () => {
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
});

describe.skipIf(serverUrl === undefined)('sign-in race: sign-ins at once', () => {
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
});

describe.skipIf(serverUrl === undefined)('sign-in race: sign-ins at once', () => {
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
});

describe.skipIf(serverUrl === undefined)('sign-in race: sign-ins at once', () => {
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
