// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: a teammate and a client login land in their one business with nothing to choose, and a held address there is restored (#2719, #1999 proof 25)
//
// #1999 proof 25 (#2719): a person lands straight in their business with
// nothing to choose. A teammate and a client login (made-up) each give an
// email and a password and land in the one business the server names, with
// that business's cookie admitting a real read there. An interruption's held
// address in that business is restored: App's own routing, over its stand-in
// API (`session-end-support.tsx`).

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import { unmountAll } from './perspective-support.tsx';
import { MIA, open, signIn, TITLES } from './session-end-support.tsx';
import { clientIn, controls } from './sign-in-page-people.ts';
import {
  browser,
  openPage,
  person,
  signInAs,
  until,
  type Browser,
  type Page,
  type Person,
} from './sign-in-page-world.tsx';

useSignInWorld('signinpage25');

const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
  await unmountAll();
  window.sessionStorage.clear();
});

/** Sign `who` in on a fresh page, touching nothing but the two fields and the button. */
async function landed(who: Person): Promise<{ readonly page: Page; readonly using: Browser }> {
  const using = browser([who]);
  const page = await openPage(using);
  pages.push(page);
  expect(controls(page)).toEqual([
    'input#signin-email[](email)',
    'input#signin-password[](password)',
  ]);
  await signInAs(page, who);
  await until(() => page.landed.length === 1, `${who.subject} lands`);
  return { page, using };
}

/** The cookie the browser now holds admits a read in `key`, named by the landed session. */
async function readsIn(
  using: Browser,
  key: string,
  sessionId: string | undefined,
): Promise<number> {
  expect(sessionId).toMatch(/^[0-9a-f]{32}$/u);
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

describe.skipIf(serverUrl === undefined)('a person lands straight in their business', () => {
  it('25. a teammate gives an email and a password and lands in the one business the server named', async () => {
    const tia = person();
    await memberIn('alpha', tia.subject);
    const { page, using } = await landed(tia);
    expect(page.landed).toEqual([
      expect.objectContaining({ businessKey: 'alpha', email: tia.email }),
    ]);
    expect(await readsIn(using, 'alpha', page.landed[0]?.sessionId)).toBe(200);
    // Nothing was chosen: the one business step, and no other business asked.
    expect(using.sent.filter((one) => one.path.startsWith('/api/b/bravo/'))).toEqual([]);
  });

  it('25. a client login with only a live read share lands in the business that shared with it', async () => {
    const cal = person();
    await clientIn('bravo', cal.subject);
    const { page, using } = await landed(cal);
    expect(page.landed).toEqual([
      expect.objectContaining({ businessKey: 'bravo', email: cal.email }),
    ]);
    expect(await readsIn(using, 'bravo', page.landed[0]?.sessionId)).toBe(200);
    expect(using.sent.filter((one) => one.path.startsWith('/api/b/alpha/'))).toEqual([]);
  });
});

describe('an interruption’s held address in the business is restored', () => {
  it('25. after an interruption on a task in alpha, signing in to alpha opens that task again', async () => {
    const held = {
      'ops-astro.return-to': JSON.stringify({
        address: '/task/TSK-1',
        businessKey: 'alpha',
        code: 'AUTH_SESSION_EXPIRED',
      }),
    };
    const { view, sessions } = await open('/sign-in', held);
    expect(view.find('[id="signin-business"]')).toBeNull();
    await signIn(view, MIA.email, 'alpha');
    expect(sessions.session?.businessKey).toBe('alpha');
    expect(view.text()).toContain(TITLES['alpha']);
    expect(view.text()).not.toContain(TITLES['bravo']);
  });
});
