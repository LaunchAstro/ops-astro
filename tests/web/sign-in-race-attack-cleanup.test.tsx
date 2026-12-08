// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// Race attack on the sign-in page's cleanup and its edges (#2719, #1999 D4), over the
// real API (`sign-in-page-world.tsx`): retries, keepalive, pagehide, what is owed, the
// cookie rewrite, and the first read's outage.

import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { CLEANUP_TIMING, cleanupsOwed } from '../../apps/web/src/session/sign-in-cleanup.ts';
import { signOut, STEP_TIMING } from '../../apps/web/src/session/sign-in.ts';
import { UNAVAILABLE } from '../../apps/web/src/session/sign-in-steps.ts';
import { serverUrl } from '../acceptance/world.ts';
import { ended, memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import { settle } from '../surfaces/mount.tsx';
import { factorMemberIn, giveTheCode } from './sign-in-page-people.ts';
import {
  browser,
  depart,
  openPage,
  pause,
  person,
  said,
  signInAs,
  stepShown,
  until,
  type Browser,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('signinattackcleanup');

const pages: Page[] = [];
const PAUSES = CLEANUP_TIMING.retryAfterMs;
const ANSWER_WITHIN = STEP_TIMING.answerWithinMs;
afterEach(async () => {
  CLEANUP_TIMING.retryAfterMs = PAUSES;
  STEP_TIMING.answerWithinMs = ANSWER_WITHIN;
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

async function openFor(using: Browser): Promise<Page> {
  const page = await openPage(using);
  pages.push(page);
  return page;
}

const count = (using: Browser, path: string): number =>
  using.sent.filter((one) => one.path === path).length;
const SIGN_OUT = (path: string): boolean => path.endsWith('/account/sessions/sign-out');
const sessionCookies = (using: Browser): readonly string[] =>
  [...using.jar.keys()].filter((name) => name.startsWith('ops-astro-session-'));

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

/** `who` signed in up to the first read, held there with a cookie issued. */
async function atFirstRead(page: Page, using: Browser, who: { email: string; password: string }) {
  const read = using.hold((path) => path.endsWith('/session/person'), 'request');
  await signInAs(page, who);
  await read.reached;
  return read;
}

// eslint-disable-next-line max-lines-per-function -- the cases share this file's world and helpers
describe.skipIf(serverUrl === undefined)('attack: the cleanup and its edges', () => {
  it('an abandon lost on the way is sent again while a newer sign-in lands, naming only the older attempt', async () => {
    CLEANUP_TIMING.retryAfterMs = [50, 50, 50];
    const ann = person();
    await memberIn('alpha', ann.subject);
    const bob = person();
    await memberIn('alpha', bob.subject);
    const using = browser([ann, bob]);
    const page = await openFor(using);
    const read = await atFirstRead(page, using, ann);
    using.drop((path) => path === '/api/session/abandon');
    await depart(page, 'cancel');
    read.release();
    await signInAs(page, bob);
    await until(() => page.landed.length === 1, 'the newer sign-in lands');
    const [older, newer] = using.grants;
    await until(async () => await ended(older?.sessionId ?? ''), 'the older session is ended');
    await until(() => count(using, '/api/session/abandon') === 2, 'the abandon is sent again');
    const landed = page.landed[0];
    for (const one of using.sent) {
      if (one.path === '/api/session/abandon') {
        expect(one.authorization).toBe(`Bearer ${older?.token ?? ''}`);
      }
      if (SIGN_OUT(one.path) || one.path === '/api/session/end') {
        expect(one.session).not.toBe(landed?.sessionId);
      }
    }
    expect(await ended(newer?.sessionId ?? '')).toBe(false);
    expect(await readsIn(using, 'alpha', landed?.sessionId)).toBe(200);
  });

  const FIRST_SIGN_OUT = {
    'lost on the way': (using: Browser) => using.drop(SIGN_OUT),
    // A stand-in answers the 429: the real API cannot be made to rate-limit on cue.
    'answered too many requests': (using: Browser) =>
      using.instead(
        SIGN_OUT,
        async () => await Promise.resolve(new Response('{}', { status: 429 })),
      ),
  };
  it.each(Object.keys(FIRST_SIGN_OUT) as (keyof typeof FIRST_SIGN_OUT)[])(
    'an account sign-out %s, its abandon lost too, is sent again before its cookie is ended, and answered',
    async (how) => {
      CLEANUP_TIMING.retryAfterMs = [50, 50, 50];
      const ann = person();
      await memberIn('alpha', ann.subject);
      const using = browser([ann]);
      const page = await openFor(using);
      // The first read is lost too: the attempt ends on the page, which stays.
      using.drop((path) => path.endsWith('/session/person'));
      FIRST_SIGN_OUT[how](using);
      using.drop((path) => path === '/api/session/abandon');
      await signInAs(page, ann);
      await until(() => said(page) === UNAVAILABLE, 'the attempt ends on the page');
      await until(() => count(using, '/api/session/end') === 1, 'the cookie end is sent');
      await until(() => sessionCookies(using).length === 0, 'the cookie end lands');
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

  it('a cleanup already finished sends nothing again when its attempt’s late answer arrives', async () => {
    const bo = person();
    await memberIn('alpha', bo.subject);
    const using = browser([bo]);
    const page = await openFor(using);
    const read = await atFirstRead(page, using, bo);
    await depart(page, 'cancel');
    await until(() => sessionCookies(using).length === 0, 'the cookie end lands');
    await until(() => cleanupsOwed() === 0, 'the cleanup finishes');
    const before = using.sent.length;
    read.release();
    await settle();
    await pause(100);
    // The read was sent before the Cancel; its answer brings nothing more to end.
    expect(using.sent.slice(before).map((one) => one.path)).toEqual([]);
    expect(count(using, '/api/session/abandon')).toBe(1);
  });

  it('pagehide with a cookie issued sends all three duties keepalive', async () => {
    const cy = person();
    await memberIn('alpha', cy.subject);
    const using = browser([cy]);
    const page = await openFor(using);
    const read = await atFirstRead(page, using, cy);
    await depart(page, 'pagehide');
    await until(() => count(using, '/api/session/end') === 1, 'the cookie end is sent');
    read.release();
    const duties = using.sent.filter(
      (one) =>
        one.path === '/api/session/abandon' ||
        one.path === '/api/session/end' ||
        SIGN_OUT(one.path),
    );
    expect(
      duties.map((one) => [one.path.replace(/\/api\/b\/[^/]+/u, '/api/b/…'), one.keepalive]),
    ).toEqual(
      expect.arrayContaining([
        ['/api/session/abandon', true],
        ['/api/b/…/account/sessions/sign-out', true],
        ['/api/session/end', true],
      ]),
    );
    await until(async () => await ended(using.grants[0]?.sessionId ?? ''), 'the session is ended');
    await until(() => sessionCookies(using).length === 0, 'no cookie is left');
  });

  it('a page shown again after pagehide at the code step signs the same person in afresh, and the older attempt stays ended', async () => {
    const di = person();
    await factorMemberIn('alpha', di);
    const using = browser([di]);
    const page = await openFor(using);
    await signInAs(page, di);
    await until(() => stepShown(page) === 'code', 'the code step');
    await depart(page, 'pagehide');
    expect(stepShown(page)).toBe('credentials');
    // The page comes back from the back-forward cache: nothing more is sent for the older attempt.
    await act(async () => {
      globalThis.dispatchEvent(new Event('pageshow'));
      await Promise.resolve();
    });
    await until(async () => await ended(using.grants[0]?.sessionId ?? ''), 'the older is ended');
    await signInAs(page, di);
    await until(() => stepShown(page) === 'code', 'the code step again');
    await giveTheCode(page);
    await until(() => page.landed.length === 1, 'the person lands');
    expect(await ended(using.grants[1]?.sessionId ?? '')).toBe(false);
    expect(await readsIn(using, 'alpha', page.landed[0]?.sessionId)).toBe(200);
    expect(count(using, '/api/session/abandon')).toBe(1);
  });

  it('attempts that left nothing to end (a wrong password, Cancel before a refused grant) leave no cleanup owed', async () => {
    const ed = person();
    await memberIn('alpha', ed.subject);
    const using = browser([ed]);
    const page = await openFor(using);
    await pause(200);
    const before = cleanupsOwed();
    for (let tries = 0; tries < 5; tries += 1) {
      // eslint-disable-next-line no-await-in-loop -- one submit at a time, as a person makes them
      await signInAs(page, { email: ed.email, password: 'not-the-password' });
      // eslint-disable-next-line no-await-in-loop -- as above
      await until(() => said(page) !== null, 'the refusal');
    }
    const grant = using.hold((path) => path.startsWith('/token'), 'answer');
    await signInAs(page, { email: ed.email, password: 'still-wrong' });
    await grant.reached;
    await depart(page, 'cancel');
    grant.release();
    await pause(50);
    await settle();
    expect(using.answered).toEqual([]);
    expect(cleanupsOwed() - before, 'attempts with no duty kept in the tab’s cleanup map').toBe(0);
  });

  it('a sign-out still on its way when an attempt is cancelled after its trade does not write that attempt’s cookie back', async () => {
    const flo = person();
    await memberIn('alpha', flo.subject);
    const using = browser([flo]);
    const page = await openFor(using);
    // The tab's previous session ending, its cookie end not yet sent.
    const out = using.hold((path) => path === '/api/session/end', 'request');
    const signingOut = signOut({ apiOrigin: '', fetch: using.fetch });
    await out.reached;
    const read = await atFirstRead(page, using, flo);
    const [floCookie] = sessionCookies(using);
    expect(floCookie).toMatch(/^ops-astro-session-[0-9a-f]{32}$/u);
    await depart(page, 'cancel');
    read.release();
    await until(async () => await ended(using.grants[0]?.sessionId ?? ''), 'the session is ended');
    await until(() => !using.jar.has(floCookie ?? ''), 'the cleanup clears the cookie');
    out.release();
    await signingOut;
    await pause(100);
    await settle();
    const sessionId = floCookie?.slice('ops-astro-session-'.length);
    const admitted = await readsIn(using, 'alpha', sessionId);
    expect(
      { cookie: using.jar.has(floCookie ?? ''), trades: count(using, '/api/session'), admitted },
      'the cancelled attempt’s cookie came back after its cleanup',
    ).toEqual({ cookie: false, trades: 1, admitted: 401 });
  });

  it('a first read the API cannot answer ends the attempt with the page’s unavailable words', async () => {
    const gus = person();
    await memberIn('alpha', gus.subject);
    const using = browser([gus]);
    const page = await openFor(using);
    using.drop((path) => path.endsWith('/session/person'));
    await signInAs(page, gus);
    await until(() => said(page) !== null, 'the attempt ends');
    await until(async () => await ended(using.grants[0]?.sessionId ?? ''), 'the session is ended');
    expect(page.landed).toEqual([]);
    expect(said(page)).toBe(UNAVAILABLE);
  });

  it('a first read that never answers ends the attempt within the sign-in steps’ answer time', async () => {
    STEP_TIMING.answerWithinMs = 200;
    const hal = person();
    await memberIn('alpha', hal.subject);
    const using = browser([hal]);
    const page = await openFor(using);
    const read = await atFirstRead(page, using, hal);
    await pause(1_000);
    await settle();
    expect(stepShown(page), 'the page no longer waits on the first read').toBe('credentials');
    expect(said(page)).toBe(UNAVAILABLE);
    // The read answered late is the ended attempt's: it opens nothing.
    read.release();
    await until(async () => await ended(using.grants[0]?.sessionId ?? ''), 'the session is ended');
    await until(() => sessionCookies(using).length === 0, 'its cookie is ended');
    await settle();
    expect(page.landed).toEqual([]);
  });
});
