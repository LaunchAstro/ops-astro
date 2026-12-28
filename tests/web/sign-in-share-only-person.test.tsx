// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: a person whose only standing is a live read share lands in the sharing business with no role key; revoked, expired, write-only and comment-only shares are refused and ended (#2719, #1999 proof 29)
//
// #1999 proof 29 (#2719): an external person whose only standing is a live
// read share opens the sharing business with no role key and nothing typed
// but an email and a password. A revoked, an expired, a write-only and a
// comment-only share are each refused with the one message, open nothing,
// and the attempt's provider session is ended. Over the real API.

import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { ended, useSignInWorld } from '../api/sign-in-world.ts';
import { clientIn, type Share } from './sign-in-page-people.ts';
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

useSignInWorld('signinpage29');

const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

async function signedIn(share: Share) {
  const who = person();
  await clientIn('bravo', who.subject, share);
  const using = browser([who]);
  const page = await openPage(using);
  pages.push(page);
  await signInAs(page, who);
  await until(() => page.landed.length === 1 || said(page) !== null, 'the sign-in ends');
  return { page, using };
}

const REFUSED: readonly (readonly [string, Share])[] = [
  ['a revoked read share', { revoked: true }],
  ['an expired read share', { lapsesIn: -60 }],
  ['a write-only share', { action: 'write' }],
  ['a comment-only share', { action: 'comment' }],
];

describe.skipIf(serverUrl === undefined)('a person whose only standing is a share', () => {
  it('29. a live read share opens the sharing business, with no role key and nothing chosen', async () => {
    const { page, using } = await signedIn({});
    expect(said(page)).toBeNull();
    expect(page.landed[0]).toMatchObject({ businessKey: 'bravo' });
    // The person read in bravo answered with the person, under no role.
    const read = using.answered.find((one) => one.path.endsWith('/session/person'));
    expect(read?.status).toBe(200);
    expect(await ended(using.grants[0]?.sessionId ?? '')).toBe(false);
  });

  it.each(REFUSED)(
    '29. %s is refused with the one message and its session is ended',
    async (_, share) => {
      const { page, using } = await signedIn(share);
      expect(said(page)).toBe('Invalid login credentials');
      expect(stepShown(page)).toBe('credentials');
      expect(page.landed).toEqual([]);
      expect(using.answered.find((one) => one.path === '/api/session/business')?.status).toBe(401);
      await until(
        async () => await ended(using.grants[0]?.sessionId ?? ''),
        'the provider session is ended',
      );
      expect(using.sent.some((one) => one.path.startsWith('/api/b/'))).toBe(false);
    },
  );
});
