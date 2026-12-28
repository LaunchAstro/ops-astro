// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: Cancel, unmount and pagehide at every sign-in step end the provider session and any issued cookie, a late answer opens nothing, and a landed sign-in keeps its session (#2719, #1999 proof 27)
//
// #1999 proof 27 (#2719): Cancel and leaving the page (unmounted, or the tab
// hidden away with `pagehide`) at every step after the password abandon the
// attempt: its provider session is ended (the `ops.ended_provider_sessions`
// row) and any cookie it was issued is ended and cleared. A late answer for an
// abandoned attempt opens nothing and is ended in turn. A sign-in that landed
// keeps its session when the page goes. A cleanup the API never received is
// sent again. Over the real API (`sign-in-page-world.tsx`).
//
// Kept intents of the retired departure tests: `sign-in-departed-adopts-no-late-answer`
// (a late trade answer after departure opens nothing), `sign-in-departure-ends-issued-session`
// and `sign-in-code-step-leaves-nothing-open` (the issued cookie ended; the code step
// leaves nothing open), `sign-in-leave-during-second-factor-probe` (leaving at the code
// step ends the attempt).

import { afterEach, describe, expect, it } from 'vitest';
import { CLEANUP_TIMING } from '../../apps/web/src/session/sign-in-cleanup.ts';
import { serverUrl } from '../acceptance/world.ts';
import { ended, memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import { settle } from '../surfaces/mount.tsx';
import { factorMemberIn } from './sign-in-page-people.ts';
import {
  browser,
  depart,
  DEPARTURES,
  openPage,
  pause,
  person,
  signInAs,
  stepShown,
  until,
  type Browser,
  type Departure,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('signinpage27');

const pages: Page[] = [];
const PAUSES = CLEANUP_TIMING.retryAfterMs;
afterEach(async () => {
  CLEANUP_TIMING.retryAfterMs = PAUSES;
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

const cookies = (using: Browser): readonly string[] =>
  [...using.jar.keys()].filter((name) => name.startsWith('ops-astro-session-'));
const sentTo = (using: Browser, path: string): number =>
  using.sent.filter((one) => one.path === path).length;

type Step =
  'granting' | 'checking' | 'code' | 'opening, cookie not yet issued' | 'opening, cookie issued';

/** Where each step is held for the person to leave it: the step's own answer, or the first read. */
const HELD: Readonly<
  Record<Exclude<Step, 'code'>, readonly [(path: string) => boolean, 'request' | 'answer']>
> = {
  granting: [(path) => path.startsWith('/token'), 'answer'],
  checking: [(path) => path === '/api/session/business', 'answer'],
  'opening, cookie not yet issued': [(path) => path === '/api/session', 'answer'],
  'opening, cookie issued': [(path) => path.endsWith('/session/person'), 'request'],
};

/** A person signed in up to `step` and held there; the hold's release, if any. */
async function heldAt(step: Step): Promise<{ page: Page; using: Browser; release: () => void }> {
  const who = person();
  if (step === 'code') await factorMemberIn('alpha', who);
  else await memberIn('alpha', who.subject);
  const using = browser([who]);
  const page = await openPage(using);
  pages.push(page);
  if (step === 'code') {
    await signInAs(page, who);
    await until(() => stepShown(page) === 'code', 'the code step');
    return { page, using, release: () => {} };
  }
  const [matches, at] = HELD[step];
  const hold = using.hold(matches, at);
  await signInAs(page, who);
  await hold.reached;
  await settle();
  expect(stepShown(page), step).toBe('busy');
  return { page, using, release: hold.release };
}

const CASES = DEPARTURES.flatMap((how) =>
  (
    [
      'granting',
      'checking',
      'code',
      'opening, cookie not yet issued',
      'opening, cookie issued',
    ] as const
  ).map((step) => [how, step] as const),
);

// eslint-disable-next-line max-lines-per-function -- the cases share this file's world and helpers
describe.skipIf(serverUrl === undefined)('a sign-in left half done is ended', () => {
  it.each(CASES)(
    '27. %s during %s ends the provider session and any cookie, and a late answer opens nothing',
    async (how: Departure, step: Step) => {
      const { page, using, release } = await heldAt(step);
      await depart(page, how);
      release();
      await until(() => using.grants.length === 1, 'the grant answered');
      const sessionId = using.grants[0]?.sessionId ?? '';
      await until(async () => await ended(sessionId), 'the provider session is ended');
      await until(() => cookies(using).length === 0, 'no session cookie is left');
      // Each step's cleanup reached the API, keepalive when the page went with it.
      expect(sentTo(using, '/api/session/abandon')).toBe(1);
      if (step === 'opening, cookie issued') {
        expect(using.sent.find((one) => one.path === '/api/session/abandon')?.keepalive).toBe(true);
        expect(using.sent.some((one) => one.path.endsWith('/account/sessions/sign-out'))).toBe(
          true,
        );
        expect(sentTo(using, '/api/session/end')).toBe(1);
      }
      if (step === 'granting') {
        // The token came after the person left: its cleanup is not the departure's.
        expect(using.sent.find((one) => one.path === '/api/session/abandon')?.keepalive).toBe(
          false,
        );
      }
      await settle();
      expect(page.landed).toEqual([]);
      expect(sentTo(using, '/api/session/business')).toBe(step === 'granting' ? 0 : 1);
      if (how !== 'unmount') expect(stepShown(page)).toBe('credentials');
    },
  );

  it('27. a sign-in that landed keeps its session when the page is unmounted', async () => {
    const who = person();
    await memberIn('alpha', who.subject);
    const using = browser([who]);
    const page = await openPage(using);
    await signInAs(page, who);
    await until(() => page.landed.length === 1, 'the person lands');
    await page.view.unmount();
    await pause(50);
    expect(sentTo(using, '/api/session/abandon')).toBe(0);
    expect(sentTo(using, '/api/session/end')).toBe(0);
    expect(await ended(using.grants[0]?.sessionId ?? '')).toBe(false);
    expect(cookies(using)).toHaveLength(1);
  });

  it('27. an abandon lost on the way is sent again and the provider session ends', async () => {
    CLEANUP_TIMING.retryAfterMs = [20, 20, 20];
    const { page, using, release } = await heldAt('checking');
    using.drop((path) => path === '/api/session/abandon');
    await depart(page, 'cancel');
    release();
    await until(
      async () => await ended(using.grants[0]?.sessionId ?? ''),
      'the provider session is ended',
    );
    expect(sentTo(using, '/api/session/abandon')).toBe(2);
  });
});
