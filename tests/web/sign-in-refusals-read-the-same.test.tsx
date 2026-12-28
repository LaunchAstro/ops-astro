// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: every sign-in refusal before landing reads the same (#2719, #1999 proof 26): one message, one browser path for the business step's refusal, no business in any answer or on the page
//
// #1999 proof 26 (#2719): every refusal before landing reads the same. A wrong
// password, an unknown email and a provider refusal in other words show the
// one message; a login in no business, a login in two and a login its one
// business no longer admits take one browser path (the grant, the business
// step's one 401, the cleanup after the message) and show the same message.
// No answer the page receives and nothing it draws names a business. The
// server's own timing class is PR 1's (#2752); this proves the page's path.

import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { memberIn, useSignInWorld, world } from '../api/sign-in-world.ts';
import { settle } from '../surfaces/mount.tsx';
import {
  browser,
  openPage,
  person,
  said,
  signInAs,
  stepShown,
  until,
  type Browser,
  type Page,
  type Person,
} from './sign-in-page-world.tsx';
import { namesNoBusiness } from './sign-in-page-people.ts';

useSignInWorld('signinpage26');

const ONE_MESSAGE = 'Invalid login credentials';
const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

const named = (): readonly string[] => ['alpha', 'bravo', world.alpha, world.bravo];

/** Sign in as `who` on a fresh page and wait for the refusal. */
async function refused(using: Browser, who: Pick<Person, 'email' | 'password'>): Promise<Page> {
  const page = await openPage(using);
  pages.push(page);
  await signInAs(page, who);
  await until(() => said(page) !== null, 'a refusal is shown');
  expect(stepShown(page)).toBe('credentials');
  expect(page.landed).toEqual([]);
  namesNoBusiness(page, named());
  return page;
}

/** A login in alpha whose membership has ended, with no share: its one business refuses it. */
async function endedIn(who: Person): Promise<void> {
  const { personId } = await memberIn('alpha', who.subject);
  await world.db.admin.execute(
    `update public.memberships set active = false, ended_at = now()
      where business_id = $1 and person_id = $2`,
    [world.alpha, personId],
  );
}

// eslint-disable-next-line max-lines-per-function -- the two cases share this file's world and helpers
describe.skipIf(serverUrl === undefined)('every refusal before landing reads the same', () => {
  it('26. a wrong password, an unknown email and a provider refusal in other words all show the one message', async () => {
    const mia = person();
    await memberIn('alpha', mia.subject);
    const using = browser([mia]);
    const wrong = await refused(using, { email: mia.email, password: 'not-the-password' });
    const unknown = await refused(using, {
      email: `nobody-${randomUUID()}@example.test`,
      password: 'x',
    });
    using.refusedWith = { error: 'invalid_grant', error_description: 'Email not confirmed' };
    const otherWords = await refused(using, { email: mia.email, password: 'still-wrong' });
    expect([said(wrong), said(unknown), said(otherWords)]).toEqual([
      ONE_MESSAGE,
      ONE_MESSAGE,
      ONE_MESSAGE,
    ]);
    // The provider refused first, so the API heard only that it did (#1452), and said the same to each.
    const told = { path: '/api/session/refused', status: 204, text: '' };
    await until(() => using.answered.length >= 3, 'each refusal is reported');
    expect(using.answered).toEqual([told, told, told]);
  });

  it('26. a login in no business, in two, and one its business no longer admits take one path to the one message, and no answer names a business', async () => {
    const nowhere = person();
    const twice = person();
    await memberIn('alpha', twice.subject);
    await memberIn('bravo', twice.subject);
    const ended = person();
    await endedIn(ended);
    const traces: string[][] = [];
    const bodies: string[] = [];
    for (const who of [nowhere, twice, ended]) {
      const using = browser([who]);
      const found = using.hold((path) => path === '/api/session/business', 'answer');
      const page = await openPage(using); // eslint-disable-line no-await-in-loop -- one person at a time
      pages.push(page);
      await signInAs(page, who); // eslint-disable-line no-await-in-loop -- as above
      await found.reached; // eslint-disable-line no-await-in-loop -- as above
      await settle(); // eslint-disable-line no-await-in-loop -- as above
      // The same step drawn while the business step is out, whoever it is.
      expect(stepShown(page), who.subject).toBe('busy');
      found.release();
      // eslint-disable-next-line no-await-in-loop -- as above
      await until(() => said(page) !== null, `${who.subject} is refused`);
      expect(said(page)).toBe(ONE_MESSAGE);
      namesNoBusiness(page, named());
      // eslint-disable-next-line no-await-in-loop -- the cleanup goes after the message
      await until(
        () => using.sent.some((one) => one.path === '/api/session/abandon'),
        'the cleanup is sent',
      );
      traces.push(using.sent.map((one) => one.path));
      const answer = using.answered.find((one) => one.path === '/api/session/business');
      expect(answer?.status).toBe(401);
      bodies.push(answer?.text ?? '');
      for (const one of using.answered) {
        for (const name of named())
          expect(one.text, `${one.path} names ${name}`).not.toContain(name);
      }
    }
    const [first, ...rest] = traces;
    expect(first).toEqual([
      '/token?grant_type=password',
      '/api/session/business',
      '/api/session/abandon',
    ]);
    for (const trace of rest) expect(trace).toEqual(first);
    expect(new Set(bodies).size, 'one refusal body for all three').toBe(1);
  });
});
