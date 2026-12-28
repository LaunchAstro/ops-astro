// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: the sign-in cleanup's cookie end waits for the account sign-out sent again, on Cancel as on a refusal, so a lost or refused-for-now sign-out still ends the session (#2719, #1999 D4)
//
// The account sign-out finds a half-made session by its cookie, so the cookie's
// end waits for it (`sign-in-cleanup.ts`), on Cancel as on a refusal: only a
// page going away sends all of an attempt's duties at once. Over the real API
// (`sign-in-page-world.tsx`), with the abandon lost too, so only the account
// sign-out sent again can end the session.

import { afterEach, describe, expect, it } from 'vitest';
import { CLEANUP_TIMING } from '../../apps/web/src/session/sign-in-cleanup.ts';
import { UNAVAILABLE } from '../../apps/web/src/session/sign-in-steps.ts';
import { serverUrl } from '../acceptance/world.ts';
import { ended, memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import {
  browser,
  depart,
  openPage,
  person,
  said,
  signInAs,
  until,
  type Browser,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('signinaccountcookie');

const pages: Page[] = [];
const PAUSES = CLEANUP_TIMING.retryAfterMs;
afterEach(async () => {
  CLEANUP_TIMING.retryAfterMs = PAUSES;
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

const SIGN_OUT = (path: string): boolean => path.endsWith('/account/sessions/sign-out');
const READ = (path: string): boolean => path.endsWith('/session/person');

const FIRST_SIGN_OUT = {
  'lost on the way': (using: Browser) => using.drop(SIGN_OUT),
  // Stand-ins answer these: the real API cannot be made to time out or rate-limit on cue.
  'answered 408': (using: Browser) =>
    using.instead(SIGN_OUT, async () => await Promise.resolve(new Response('{}', { status: 408 }))),
  'answered 429': (using: Browser) =>
    using.instead(SIGN_OUT, async () => await Promise.resolve(new Response('{}', { status: 429 }))),
  'answered 503': (using: Browser) =>
    using.instead(SIGN_OUT, async () => await Promise.resolve(new Response('{}', { status: 503 }))),
};

const ENDS = {
  'its first read is lost': async (page: Page, using: Browser, who: ReturnType<typeof person>) => {
    using.drop(READ);
    await signInAs(page, who);
    await until(() => said(page) === UNAVAILABLE, 'the attempt ends on the page');
  },
  'Cancel at its first read': async (
    page: Page,
    using: Browser,
    who: ReturnType<typeof person>,
  ) => {
    const read = using.hold(READ, 'request');
    await signInAs(page, who);
    await read.reached;
    await depart(page, 'cancel');
    read.release();
  },
};

const CASES = Object.keys(ENDS).flatMap((end) =>
  Object.keys(FIRST_SIGN_OUT).map((first) => [end, first] as const),
) as readonly (readonly [keyof typeof ENDS, keyof typeof FIRST_SIGN_OUT])[];

describe.skipIf(serverUrl === undefined)('the account sign-out before the cookie end', () => {
  it.each(CASES)(
    'when %s and the first account sign-out is %s, it is sent again before the cookie end, and ends the session',
    async (end, first) => {
      CLEANUP_TIMING.retryAfterMs = [50, 50, 50];
      const ann = person();
      await memberIn('alpha', ann.subject);
      const using = browser([ann]);
      const page = await openPage(using);
      pages.push(page);
      FIRST_SIGN_OUT[first](using);
      // Every abandon is lost, its retries too: only the account sign-out can end the session.
      for (const _ of CLEANUP_TIMING.retryAfterMs.concat(0)) {
        using.drop((path) => path === '/api/session/abandon');
      }
      await ENDS[end](page, using, ann);
      await until(
        () => using.sent.some((one) => one.path === '/api/session/end'),
        'the cookie end is sent',
      );
      await until(() => using.jar.size === 0, 'the cookie end lands');
      const order = using.sent
        .filter((one) => SIGN_OUT(one.path) || one.path === '/api/session/end')
        .map((one) => (SIGN_OUT(one.path) ? 'sign-out' : 'cookie end'));
      const why = 'the cookie end waits for the account sign-out sent again';
      expect(order.join(', '), why).toBe('sign-out, sign-out, cookie end');
      const signOuts = using.answered.filter((one) => SIGN_OUT(one.path));
      expect(signOuts.at(-1)?.status, 'the resend found its cookie still held').toBe(200);
      await until(async () => await ended(using.grants[0]?.sessionId ?? ''), 'the session ends');
      expect(page.landed).toEqual([]);
    },
  );
});

describe.skipIf(serverUrl === undefined)('a Cancel, then the page going away', () => {
  it('sends the cookie end still waiting on the account sign-out at once, keepalive, when the page goes', async () => {
    const bo = person();
    await memberIn('alpha', bo.subject);
    const using = browser([bo]);
    const page = await openPage(using);
    pages.push(page);
    for (const _ of CLEANUP_TIMING.retryAfterMs.concat(0)) {
      using.drop((path) => path === '/api/session/abandon');
    }
    const read = using.hold(READ, 'request');
    await signInAs(page, bo);
    await read.reached;
    const account = using.hold(SIGN_OUT, 'answer');
    await depart(page, 'cancel');
    read.release();
    await account.reached;
    expect(using.sent.filter((one) => one.path === '/api/session/end')).toEqual([]);
    // The page goes while the account sign-out is out: nothing is sent later.
    await depart(page, 'pagehide');
    const ends = using.sent.filter((one) => one.path === '/api/session/end');
    expect(ends.map((one) => one.keepalive)).toEqual([true]);
    account.release();
    await until(() => using.jar.size === 0, 'the cookie is ended');
    await until(async () => await ended(using.grants[0]?.sessionId ?? ''), 'the session ends');
  });
});
