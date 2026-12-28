// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: race attack on the sign-in page: Cancel, unmount or pagehide at every step, then a newer sign-in; cleanup names only the older attempt and the newer stays signed in (#2719, #1999 D4)
//
// Race attack 2 on the sign-in page (#2719, #1999 D4), over the real API
// (`sign-in-page-world.tsx`): Cancel, unmount and `pagehide` at every step,
// each step held where the person leaves it, then a newer attempt signs in and
// lands before the held answer comes back. Expected: every abandon carries the
// older attempt's own bearer (its grant's token, or the token its code
// upgraded), never the newer one's; every cookie duty names the older cookie,
// never the newer; the older provider session and cookie end; the newer stays
// signed in and admitted. A departure that finds a token in hand sends its
// abandon keepalive. The same person signing in again is a newer attempt too.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { ended, memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import { settle } from '../surfaces/mount.tsx';
import { factorMemberIn, giveTheCode } from './sign-in-page-people.ts';
import {
  browser,
  depart,
  DEPARTURES,
  openPage,
  person,
  signInAs,
  stepShown,
  until,
  type Browser,
  type Departure,
  type Page,
  type Person,
} from './sign-in-page-world.tsx';

useSignInWorld('signinattackdepartures');

const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

type Step =
  | 'granting'
  | 'checking'
  | 'code'
  | 'code being checked'
  | 'recheck after the code'
  | 'cookie trade'
  | 'first read';
const FACTOR_STEPS: ReadonlySet<Step> = new Set([
  'code',
  'code being checked',
  'recheck after the code',
]);

const HELD: Readonly<
  Record<Exclude<Step, 'code'>, readonly [(path: string) => boolean, 'request' | 'answer']>
> = {
  granting: [(path) => path.startsWith('/token'), 'answer'],
  checking: [(path) => path === '/api/session/business', 'answer'],
  'code being checked': [(path) => path === '/api/session/factor', 'answer'],
  'recheck after the code': [(path) => path === '/api/session/business', 'answer'],
  'cookie trade': [(path) => path === '/api/session', 'answer'],
  'first read': [(path) => path.endsWith('/session/person'), 'request'],
};

async function openFor(using: Browser): Promise<Page> {
  const page = await openPage(using);
  pages.push(page);
  return page;
}

/** `who` signed in on `page` up to `step`, held there; the hold's release. */
async function heldAt(page: Page, using: Browser, who: Person, step: Step): Promise<() => void> {
  if (!FACTOR_STEPS.has(step) || step === 'code') {
    const hold = step === 'code' ? undefined : using.hold(...HELD[step]);
    await signInAs(page, who);
    if (step === 'code') {
      await until(() => stepShown(page) === 'code', 'the code step');
      return () => {};
    }
    await hold?.reached;
    await settle();
    expect(stepShown(page), step).toBe('busy');
    return () => hold?.release();
  }
  await signInAs(page, who);
  await until(() => stepShown(page) === 'code', 'the code step');
  const hold = using.hold(...HELD[step]);
  await giveTheCode(page);
  await hold.reached;
  return () => hold.release();
}

/** Every token the older attempt was given: its grant's, and the one its code upgraded. */
function tokensOf(using: Browser, grant: number): readonly string[] {
  const upgraded = using.answered
    .filter((one) => one.path === '/api/session/factor' && one.status === 200)
    .map((one) => (JSON.parse(one.text) as { accessToken?: string }).accessToken ?? '');
  return [using.grants[grant]?.token ?? '', ...upgraded];
}

/** A read in `key` on the cookie the browser holds for `sessionId`: its status. */
async function readsIn(using: Browser, key: string, sessionId: string | undefined) {
  const response = await using.fetch(`/api/b/${key}/session/person`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-ops-astro-session': sessionId ?? '',
      'x-ops-astro-csrf': '1',
    },
    body: '{}',
  });
  return response.status;
}

type Newer = 'another person' | 'the same person';
const STEPS: readonly Step[] = [
  'granting',
  'checking',
  'code',
  'code being checked',
  'recheck after the code',
  'cookie trade',
  'first read',
];
const CASES = DEPARTURES.flatMap((how) =>
  STEPS.map((step) => [how, step, 'another person' as Newer] as const).concat(
    STEPS.filter((step) => !FACTOR_STEPS.has(step)).map(
      (step) => [how, step, 'the same person' as Newer] as const,
    ),
  ),
);

// eslint-disable-next-line max-lines-per-function -- the cases share this file's world and helpers
describe.skipIf(serverUrl === undefined)('attack 2: leaving mid-step, then a newer sign-in', () => {
  it.each(CASES)(
    '%s during %s, then %s signs in: cleanup names only the older attempt, and the newer stays signed in',
    async (how: Departure, step: Step, newer: Newer) => {
      const ann = person();
      if (FACTOR_STEPS.has(step)) await factorMemberIn('alpha', ann);
      else await memberIn('alpha', ann.subject);
      const bob = newer === 'the same person' ? ann : person();
      if (bob !== ann) await memberIn('bravo', bob.subject);
      const key = bob === ann ? 'alpha' : 'bravo';
      const using = browser(bob === ann ? [ann] : [ann, bob]);
      const first = await openFor(using);
      const release = await heldAt(first, using, ann, step);
      const tokenInHand = step !== 'granting';
      await depart(first, how);
      const page = how === 'unmount' ? await openFor(using) : first;
      await signInAs(page, bob);
      await until(() => page.landed.length === 1, 'the newer sign-in lands');
      release();
      await until(() => using.grants.length === 2, 'the older grant answered');
      const [older, newest] = using.grants;
      await until(async () => await ended(older?.sessionId ?? ''), 'the older session is ended');
      const landed = page.landed[0];
      const bobCookie = `ops-astro-session-${landed?.sessionId ?? ''}`;
      await until(
        () => [...using.jar.keys()].join() === bobCookie,
        'only the newer cookie is left',
      );
      await settle();

      const abandons = using.sent.filter((one) => one.path === '/api/session/abandon');
      expect(abandons.length).toBeGreaterThan(0);
      const own = tokensOf(using, 0).map((token) => `Bearer ${token}`);
      for (const one of abandons) {
        expect(own, 'an abandon carried a bearer not the older attempt’s').toContain(
          one.authorization,
        );
        expect(one.authorization).not.toBe(`Bearer ${newest?.token ?? ''}`);
      }
      if (tokenInHand) expect(abandons[0]?.keepalive, 'the departure’s abandon').toBe(true);
      const duties = using.sent.filter(
        (one) => one.path === '/api/session/end' || one.path.endsWith('/account/sessions/sign-out'),
      );
      for (const one of duties) expect(one.session).not.toBe(landed?.sessionId);

      expect(page.landed).toHaveLength(1);
      expect(landed).toMatchObject({ businessKey: key, email: bob.email });
      expect(first === page || first.landed.length === 0).toBe(true);
      expect(await ended(newest?.sessionId ?? '')).toBe(false);
      expect(await readsIn(using, key, landed?.sessionId)).toBe(200);
    },
  );
});
