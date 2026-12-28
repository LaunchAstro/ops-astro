// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: the sign-in page asks for email and password only (#2719, #1999 proof 24): no business field, hint, list or chooser at any step, over the real sign-in routes
//
// #1999 proof 24 (#2719): the sign-in page shows email and password only, and
// the code step where one is set up. No business field, hint, list or chooser
// exists at any step, and the business the server finds is not on the page
// before the person lands. Over the real API (`sign-in-page-world.tsx`).
//
// Kept intents of retired tests: `sign-in-names-no-business` (no business on
// the page, here and in proof 26), `sign-in-code-after-enrolment` (a person who
// enrolled an authenticator through the real routes is asked for the code on
// the next sign-in, and lands after it) and `sign-in-second-factor` (a login
// with no factor opens at once; its wrong-code and Cancel ways are in the
// races file and proof 27).

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { memberIn, useSignInWorld, world } from '../api/sign-in-world.ts';
import { settle } from '../surfaces/mount.tsx';
import {
  browser,
  openPage,
  person,
  signInAs,
  stepShown,
  until,
  type Page,
} from './sign-in-page-world.tsx';
import { controls, factorMemberIn, giveTheCode, namesNoBusiness } from './sign-in-page-people.ts';

useSignInWorld('signinpage24');

const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

const businesses = (): readonly string[] => ['alpha', 'bravo', world.alpha, world.bravo];
const EMAIL_AND_PASSWORD = ['input#signin-email[](email)', 'input#signin-password[](password)'];

describe.skipIf(serverUrl === undefined)(
  'the sign-in page asks for email and password only',
  () => {
    it('24. asks for an email and a password, names no business at any step before landing, and lands in the one the server found', async () => {
      const ada = person();
      await memberIn('alpha', ada.subject);
      const using = browser([ada]);
      const page = await openPage(using);
      pages.push(page);
      expect(controls(page)).toEqual(EMAIL_AND_PASSWORD);
      namesNoBusiness(page, businesses());

      // Held at each step on its way in: the page still names nothing.
      const grant = using.hold((path) => path.startsWith('/token'), 'answer');
      const found = using.hold((path) => path === '/api/session/business', 'answer');
      const opening = using.hold((path) => path.endsWith('/session/person'), 'request');
      await signInAs(page, ada);
      for (const [hold, step] of [
        [grant, 'granting'],
        [found, 'checking'],
        [opening, 'opening'],
      ] as const) {
        await hold.reached; // eslint-disable-line no-await-in-loop -- one step at a time
        await settle(); // eslint-disable-line no-await-in-loop -- as above
        expect(stepShown(page), step).toBe('busy');
        namesNoBusiness(page, businesses());
        hold.release();
      }
      await until(() => page.landed.length === 1, 'the person lands');
      expect(page.landed[0]).toMatchObject({ businessKey: 'alpha', email: ada.email });
    });

    it('24. the code step asks for the six digits and nothing else, and names no business', async () => {
      const ben = person();
      await factorMemberIn('bravo', ben);
      const using = browser([ben]);
      const page = await openPage(using);
      pages.push(page);
      await signInAs(page, ben);
      await until(() => stepShown(page) === 'code', 'the code step');
      expect(controls(page)).toHaveLength(1);
      expect(controls(page)[0]).toMatch(/^input#.*\(text\)$/u);
      expect(page.view.find('input[data-step-up="code"]')).not.toBeNull();
      namesNoBusiness(page, businesses());
      await giveTheCode(page);
      await until(() => page.landed.length === 1, 'the person lands after the code');
      expect(page.landed[0]?.businessKey).toBe('bravo');
    });
  },
);
