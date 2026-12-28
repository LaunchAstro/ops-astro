// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: race attack on the sign-in page: an older attempt's grant, business, code, trade or read answering after a newer attempt reached its code, is mid-trade or landed opens nothing and ends only its own (#2719, #1999 D4)
//
// Race attack 3 on the sign-in page (#2719, #1999 D4), over the real API
// (`sign-in-page-world.tsx`): an older attempt's answer (its grant, business
// step, code, cookie trade or first read) held until a newer attempt has
// reached its code, is mid-trade, or has landed, then let through. Expected:
// the late answer opens nothing, ends only its own provider session and
// cookie, never names the newer attempt's bearer or cookie, and never moves
// the newer attempt off its step; the newer one then lands and stays admitted.

import { afterEach, describe, expect, it } from 'vitest';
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

useSignInWorld('signinattacklate');

const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

type Answer = 'grant' | 'business step' | 'code' | 'cookie trade' | 'first read';
const HELD: Readonly<Record<Answer, readonly [(path: string) => boolean, 'request' | 'answer']>> = {
  grant: [(path) => path.startsWith('/token'), 'answer'],
  'business step': [(path) => path === '/api/session/business', 'answer'],
  code: [(path) => path === '/api/session/factor', 'answer'],
  'cookie trade': [(path) => path === '/api/session', 'answer'],
  'first read': [(path) => path.endsWith('/session/person'), 'answer'],
};
type Newer = 'at its code' | 'mid-trade' | 'landed';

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

const CASES = (Object.keys(HELD) as Answer[]).flatMap((answer) =>
  (['at its code', 'mid-trade', 'landed'] as const).map((newer) => [answer, newer] as const),
);

// eslint-disable-next-line max-lines-per-function -- the cases share this file's world and helpers
describe.skipIf(serverUrl === undefined)('attack 3: an older attempt’s late answer', () => {
  it.each(CASES)(
    'the older %s answering once the newer attempt is %s opens nothing, ends only its own, and leaves the newer where it is',
    // eslint-disable-next-line max-lines-per-function -- one case: the older held, the newer moved on, both read back
    async (answer: Answer, newer: Newer) => {
      const ann = person();
      if (answer === 'code') await factorMemberIn('alpha', ann);
      else await memberIn('alpha', ann.subject);
      const bob = person();
      if (newer === 'at its code') await factorMemberIn('bravo', bob);
      else await memberIn('bravo', bob.subject);
      const using = browser([ann, bob]);
      const page = await openPage(using);
      pages.push(page);

      const older = using.hold(...HELD[answer]);
      await signInAs(page, ann);
      if (answer === 'code') {
        await until(() => stepShown(page) === 'code', 'the older code step');
        await giveTheCode(page);
      }
      await older.reached;
      await depart(page, 'cancel');

      const trade =
        newer === 'mid-trade' ? using.hold((path) => path === '/api/session', 'answer') : undefined;
      await signInAs(page, bob);
      if (newer === 'at its code') await until(() => stepShown(page) === 'code', 'newer code');
      else if (newer === 'landed') await until(() => page.landed.length === 1, 'newer lands');
      else await trade?.reached;
      const before = stepShown(page);

      older.release();
      await until(
        async () => await ended(using.grants[0]?.sessionId ?? ''),
        'the older provider session is ended',
      );
      await settle();
      expect(stepShown(page), 'the newer attempt was moved off its step').toBe(before);
      expect(page.landed.every((one) => one.email === bob.email)).toBe(true);

      if (newer === 'at its code') await giveTheCode(page);
      trade?.release();
      await until(() => page.landed.length === 1, 'the newer attempt lands');
      const landed = page.landed[0];
      const bobCookie = `ops-astro-session-${landed?.sessionId ?? ''}`;
      await until(() => [...using.jar.keys()].join() === bobCookie, 'only the newer cookie');
      await settle();

      expect(page.landed).toHaveLength(1);
      expect(landed).toMatchObject({ businessKey: 'bravo', email: bob.email });
      const bobGrant = using.grants[1];
      expect(await ended(bobGrant?.sessionId ?? '')).toBe(false);
      for (const one of using.sent) {
        if (one.path === '/api/session/abandon') {
          expect(one.authorization).not.toBe(`Bearer ${bobGrant?.token ?? ''}`);
        }
        if (one.path === '/api/session/end' || one.path.endsWith('/account/sessions/sign-out')) {
          expect(one.session).not.toBe(landed?.sessionId);
        }
      }
      expect(await readsIn(using, 'bravo', landed?.sessionId)).toBe(200);
    },
  );
});
