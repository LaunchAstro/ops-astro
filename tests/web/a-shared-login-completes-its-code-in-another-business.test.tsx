// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite invariant: a shared login completes its authenticator code in a business other than the one that recorded its factor
//
// #1999 proof 31 (#2719): this file once proved a login held in two
// businesses could finish its authenticator code in the one it typed. The page
// no longer takes a business, and the server names a login's one business or
// none (PR 1 proof 4): a login in two businesses, its code set up in one, is
// refused with the one message before any code step, opens nothing, and its
// provider session is ended. Over the real API (`sign-in-page-world.tsx`).

import { afterEach, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { ended, memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import { factorMemberIn } from './sign-in-page-people.ts';
import {
  browser,
  openPage,
  person,
  said,
  signInAs,
  stepShown,
  until,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('sharedlogincode');

let page: Page | undefined;
afterEach(async () => {
  await page?.view.unmount();
  page = undefined;
});

it.skipIf(serverUrl === undefined)(
  'a login in two businesses, its code set up in one, is refused with the one message before any code step',
  async () => {
    const mia = person();
    await factorMemberIn('alpha', mia);
    await memberIn('bravo', mia.subject);
    const using = browser([mia]);
    page = await openPage(using);
    await signInAs(page, mia);
    await until(() => said(page as Page) !== null, 'the refusal is shown');
    expect(said(page)).toBe('Invalid login credentials');
    expect(stepShown(page)).toBe('credentials');
    expect(page.landed).toEqual([]);
    expect(using.sent.some((one) => one.path === '/api/session/factor')).toBe(false);
    await until(
      async () => await ended(using.grants[0]?.sessionId ?? ''),
      'the provider session is ended',
    );
  },
);
