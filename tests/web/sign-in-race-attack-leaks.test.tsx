// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: race attack on the sign-in page: a wrong code reads the same for a member and a client login, and an older attempt's late business answer names no business on the page (#2719, #1999 D4)
//
// Race attack on what the sign-in page could leak (#2719, #1999 D4), over the
// real API (`sign-in-page-world.tsx`): the code step's own refusal words for a
// member and for a client login, and an older attempt's late business answer
// (which names its business key) arriving while a newer attempt for another
// business waits at its code. Expected: the page names no business at any
// point, and a refused code reads the same for both kinds of login.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { answerWith, ended, json, memberIn, useSignInWorld, world } from '../api/sign-in-world.ts';
import { settle } from '../surfaces/mount.tsx';
import {
  clientIn,
  factorFor,
  factorMemberIn,
  giveTheCode,
  namesNoBusiness,
} from './sign-in-page-people.ts';
import {
  browser,
  depart,
  openPage,
  person,
  signInAs,
  stepShown,
  until,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('signinattackleaks');

const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

const named = (): readonly string[] => ['alpha', 'bravo', world.alpha, world.bravo];
const codeSaid = (page: Page): string | null =>
  page.view.find('form.signin__form [role="alert"]')?.textContent ?? null;

// eslint-disable-next-line max-lines-per-function -- the cases share this file's world and helpers
describe.skipIf(serverUrl === undefined)('attack: what the sign-in page could leak', () => {
  it('a wrong code reads the same for a member and a client login, and names no business', async () => {
    const said: (string | null)[] = [];
    for (const kind of ['member', 'client login'] as const) {
      const who = person();
      answerWith({});
      if (kind === 'member') {
        await factorMemberIn('alpha', who); // eslint-disable-line no-await-in-loop -- one login at a time
      } else {
        await clientIn('alpha', who.subject); // eslint-disable-line no-await-in-loop -- as above
        await factorFor('alpha', who); // eslint-disable-line no-await-in-loop -- as above
      }
      const page = await openPage(browser([who])); // eslint-disable-line no-await-in-loop -- as above
      pages.push(page);
      await signInAs(page, who); // eslint-disable-line no-await-in-loop -- as above
      // eslint-disable-next-line no-await-in-loop -- as above
      await until(() => stepShown(page) === 'code', `${kind} code step`);
      answerWith({
        'POST /factors/factor-one/verify': json(422, { code: 'mfa_verification_failed' }),
      });
      await giveTheCode(page, '000000'); // eslint-disable-line no-await-in-loop -- as above
      // eslint-disable-next-line no-await-in-loop -- as above
      await until(() => codeSaid(page) !== null, `${kind} wrong code said`);
      namesNoBusiness(page, named());
      said.push(codeSaid(page));
    }
    expect(said[0]).toBe(said[1]);
  });

  it('an older attempt’s late business answer, naming its business, shows nothing while a newer attempt waits at its code', async () => {
    const ann = person();
    await memberIn('alpha', ann.subject);
    const bob = person();
    await factorMemberIn('bravo', bob);
    const using = browser([ann, bob]);
    const page = await openPage(using);
    pages.push(page);
    const found = using.hold((path) => path === '/api/session/business', 'answer');
    await signInAs(page, ann);
    await found.reached;
    namesNoBusiness(page, named());
    await depart(page, 'cancel');
    await signInAs(page, bob);
    await until(() => stepShown(page) === 'code', 'the newer code step');
    found.release();
    await until(async () => await ended(using.grants[0]?.sessionId ?? ''), 'the older is ended');
    await settle();
    expect(using.answered.some((one) => one.text.includes('"key":"alpha"'))).toBe(true);
    namesNoBusiness(page, named());
    expect(stepShown(page)).toBe('code');
  });
});
