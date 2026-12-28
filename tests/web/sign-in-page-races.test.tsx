// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: the sign-in page's races over the real API: a second submit or Continue, an older attempt's late answer, and cleanup racing its own late cookie (#2719, #1999 D4)
//
// The sign-in page's races (#2719, #1999 D4), over the real API
// (`sign-in-page-world.tsx`): a second submit or Continue while one is out,
// an older attempt's answer after a newer attempt has moved on, and an
// attempt's cleanup racing its own late answers. Each case first shows it
// reached its point, then reads the ending from `ops.ended_provider_sessions`
// and a person's admission from a real read on the cookie the browser holds.
// The answers the page reads at each step are in `sign-in-page-races-answers`,
// standing ended between steps in `sign-in-page-races-endings`.

import { afterEach, describe, expect, it } from 'vitest';
import { CLEANUP_TIMING } from '../../apps/web/src/session/sign-in-cleanup.ts';
import { serverUrl } from '../acceptance/world.ts';
import { ended, memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import { settle } from '../surfaces/mount.tsx';
import { factorMemberIn, giveTheCode } from './sign-in-page-people.ts';
import {
  browser,
  depart,
  openPage,
  person,
  signInAs,
  stepShown,
  until,
  type Browser,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('signinpageraces');

const pages: Page[] = [];
const PAUSES = CLEANUP_TIMING.retryAfterMs;
afterEach(async () => {
  CLEANUP_TIMING.retryAfterMs = PAUSES;
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

const count = (using: Browser, path: string): number =>
  using.sent.filter((one) => one.path === path).length;
const SUBMIT = 'form.signin__form button[type="submit"]';

/** A read in `key` on the cookie the browser holds for `sessionId`: its status. */
async function readsIn(
  using: Browser,
  key: string,
  sessionId: string | undefined,
): Promise<number> {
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

async function openFor(using: Browser): Promise<Page> {
  const page = await openPage(using);
  pages.push(page);
  return page;
}

// eslint-disable-next-line max-lines-per-function -- the races share this file's world and helpers
describe.skipIf(serverUrl === undefined)('the sign-in page under races', () => {
  it('a second submit while the grant is out sends no second grant and lands once', async () => {
    const who = person();
    await memberIn('alpha', who.subject);
    const using = browser([who]);
    const page = await openFor(using);
    const grant = using.hold((path) => path.startsWith('/token'), 'answer');
    await signInAs(page, who);
    await grant.reached;
    await page.view.click(SUBMIT);
    page.view
      .find('form.signin__form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    grant.release();
    await until(() => page.landed.length === 1, 'the person lands');
    await settle();
    expect(count(using, '/token?grant_type=password')).toBe(1);
    expect(count(using, '/api/session/business')).toBe(1);
    expect(page.landed).toHaveLength(1);
  });

  it('an older attempt’s business answer after a newer one reached its code opens nothing and ends only its own session', async () => {
    const ann = person();
    await memberIn('alpha', ann.subject);
    const bob = person();
    await factorMemberIn('bravo', bob);
    const using = browser([ann, bob]);
    const page = await openFor(using);
    const found = using.hold((path) => path === '/api/session/business', 'answer');
    await signInAs(page, ann);
    await found.reached;
    await depart(page, 'cancel');
    await signInAs(page, bob);
    await until(() => stepShown(page) === 'code', 'the newer attempt reaches its code');
    found.release();
    const [annGrant, bobGrant] = using.grants;
    await until(async () => await ended(annGrant?.sessionId ?? ''), 'the older attempt is ended');
    await settle();
    expect(stepShown(page)).toBe('code');
    expect(page.landed).toEqual([]);
    await giveTheCode(page);
    await until(() => page.landed.length === 1, 'the newer attempt lands');
    expect(page.landed[0]).toMatchObject({ businessKey: 'bravo', email: bob.email });
    expect(await ended(bobGrant?.sessionId ?? '')).toBe(false);
    expect(await readsIn(using, 'bravo', page.landed[0]?.sessionId)).toBe(200);
  });

  it('a second Continue while the code’s recheck is out sends one code and lands once', async () => {
    const cy = person();
    await factorMemberIn('alpha', cy);
    const using = browser([cy]);
    const page = await openFor(using);
    await signInAs(page, cy);
    await until(() => stepShown(page) === 'code', 'the code step');
    const recheck = using.hold((path) => path === '/api/session/business', 'request');
    await giveTheCode(page);
    await recheck.reached;
    await giveTheCode(page);
    page.view
      .find('form.signin__form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    recheck.release();
    await until(() => page.landed.length === 1, 'the person lands');
    await settle();
    expect(count(using, '/api/session/factor')).toBe(1);
    expect(page.landed).toHaveLength(1);
  });

  it('an abandon still out when the late cookie arrives ends the session and the cookie, in either order', async () => {
    const di = person();
    await memberIn('alpha', di.subject);
    const using = browser([di]);
    const page = await openFor(using);
    const trade = using.hold((path) => path === '/api/session', 'answer');
    await signInAs(page, di);
    await trade.reached;
    const abandon = using.hold((path) => path === '/api/session/abandon', 'answer');
    await depart(page, 'cancel');
    await abandon.reached;
    // The cookie lands while the abandon is unanswered: its own duties go at once.
    trade.release();
    await until(() => count(using, '/api/session/end') === 1, 'the cookie end is sent');
    abandon.release();
    await until(
      async () => await ended(using.grants[0]?.sessionId ?? ''),
      'the provider session is ended',
    );
    await until(() => [...using.jar.keys()].length === 0, 'no cookie is left');
    expect(using.sent.some((one) => one.path.endsWith('/account/sessions/sign-out'))).toBe(true);
    expect(page.landed).toEqual([]);
  });

  it('a cookie end lost on the way is sent again and deletes only that cookie, while a newer sign-in stays admitted', async () => {
    CLEANUP_TIMING.retryAfterMs = [50, 50, 50];
    const ed = person();
    await memberIn('alpha', ed.subject);
    const flo = person();
    await memberIn('alpha', flo.subject);
    const using = browser([ed, flo]);
    const page = await openFor(using);
    const read = using.hold((path) => path.endsWith('/session/person'), 'request');
    await signInAs(page, ed);
    await read.reached;
    const edCookie = [...using.jar.keys()][0];
    expect(edCookie).toMatch(/^ops-astro-session-[0-9a-f]{32}$/u);
    using.drop((path) => path === '/api/session/end');
    await depart(page, 'cancel');
    read.release();
    await signInAs(page, flo);
    await until(() => page.landed.length === 1, 'the newer sign-in lands');
    await until(() => !using.jar.has(edCookie ?? ''), 'the older cookie is deleted');
    expect(count(using, '/api/session/end')).toBe(2);
    expect([...using.jar.keys()]).toHaveLength(1);
    expect(await readsIn(using, 'alpha', page.landed[0]?.sessionId)).toBe(200);
    expect(await ended(using.grants[0]?.sessionId ?? '')).toBe(true);
  });
});
