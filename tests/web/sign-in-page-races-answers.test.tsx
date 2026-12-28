// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: what the sign-in page does with each answer of the code step, the recheck and the cookie trade, over the real API (#2719, #1999 D4)
//
// What the sign-in page does with each answer the code step, the recheck
// after it and the cookie trade can give (#2719, #1999 D4), over the real API
// (`sign-in-page-world.tsx`). A wrong code and a factor outage keep the code
// step; an expired token, a recheck outage or an unreadable recheck, and a
// refused or unusable trade each end the attempt with their own words, open
// nothing and send its cleanup. The token's hour passes by moving the clock.
// Kept intent of the retired `sign-in-second-factor`: a wrong code says so and
// asks again, and only a good code opens.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXPIRED, UNAVAILABLE } from '../../apps/web/src/session/sign-in-steps.ts';
import { serverUrl } from '../acceptance/world.ts';
import {
  answerWith,
  build,
  ended,
  json,
  memberIn,
  UPGRADING,
  useSignInWorld,
} from '../api/sign-in-world.ts';
import { factorMemberIn, giveTheCode } from './sign-in-page-people.ts';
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
} from './sign-in-page-world.tsx';

useSignInWorld('signinpageanswers');

const pages: Page[] = [];
afterEach(async () => {
  vi.useRealTimers();
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

const ONE_MESSAGE = 'Invalid login credentials';
/** What the code step says under the code, or nothing. */
const codeSaid = (page: Page): string | null =>
  page.view.find('form.signin__form [role="alert"]')?.textContent ?? null;

/** A member of alpha with an authenticator app, on the code step. */
async function atCode(): Promise<{ page: Page; using: Browser }> {
  const who = person();
  await factorMemberIn('alpha', who);
  const using = browser([who]);
  const page = await openPage(using);
  pages.push(page);
  await signInAs(page, who);
  await until(() => stepShown(page) === 'code', 'the code step');
  return { page, using };
}

/** The token's hour, and the verifier's minute of skew, gone by. */
function anHourLater(): void {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
  vi.setSystemTime(Date.now() + 62 * 60_000);
}

/** Retired with `words`: the credentials again, nothing opened, the cleanup sent. */
async function retiredWith(page: Page, using: Browser, words: string): Promise<void> {
  await until(() => said(page) !== null, `${words} is shown`);
  expect(said(page)).toBe(words);
  expect(stepShown(page)).toBe('credentials');
  expect(page.landed).toEqual([]);
  await until(
    () => using.sent.some((one) => one.path === '/api/session/abandon'),
    'the cleanup is sent',
  );
}

describe.skipIf(serverUrl === undefined)('the code step’s answers', () => {
  it('a wrong code says so and asks again, and the right one then lands', async () => {
    const { page } = await atCode();
    expect(page.view.find('[data-sign-in="code"]')?.textContent).toContain(
      'Lost your phone? Ask your administrator for help.',
    );
    answerWith({
      'POST /factors/factor-one/verify': json(422, { code: 'mfa_verification_failed' }),
    });
    await giveTheCode(page, '000000');
    await until(() => codeSaid(page) !== null, 'the code is refused');
    expect(stepShown(page)).toBe('code');
    expect(codeSaid(page)).not.toBe(ONE_MESSAGE);
    expect(page.landed).toEqual([]);
    answerWith({ 'POST /factors/factor-one/verify': UPGRADING });
    await giveTheCode(page);
    await until(() => page.landed.length === 1, 'the person lands');
  });

  it('a factor the provider cannot check keeps the code step and says it is not available', async () => {
    const { page, using } = await atCode();
    answerWith({ 'POST /factors/factor-one/verify': json(503, {}) });
    await giveTheCode(page);
    await until(() => codeSaid(page) === UNAVAILABLE, 'the outage is said');
    expect(stepShown(page)).toBe('code');
    expect(using.sent.some((one) => one.path === '/api/session/abandon')).toBe(false);
  });

  it('a code given after the token’s hour ends the attempt with the expired words', async () => {
    const { page, using } = await atCode();
    anHourLater();
    await giveTheCode(page);
    await retiredWith(page, using, EXPIRED);
  });
});

describe.skipIf(serverUrl === undefined)('the recheck after the code', () => {
  it('a recheck the API cannot answer ends the attempt with the unavailable words and its session', async () => {
    const { page, using } = await atCode();
    const withoutLookup = build();
    using.instead(
      (path) => path === '/api/session/business',
      async (request) => await withoutLookup.fetch(request),
    );
    await giveTheCode(page);
    await retiredWith(page, using, UNAVAILABLE);
    await until(
      async () => await ended(using.grants[0]?.sessionId ?? ''),
      'the provider session is ended',
    );
  });

  it('a recheck answer the page cannot read ends the attempt with the unavailable words and its session', async () => {
    const { page, using } = await atCode();
    // A stand-in for one answer the real API never gives: a business with no key.
    using.instead(
      (path) => path === '/api/session/business',
      async () => await Promise.resolve(Response.json({ answer: 'business' })),
    );
    await giveTheCode(page);
    await retiredWith(page, using, UNAVAILABLE);
    await until(
      async () => await ended(using.grants[0]?.sessionId ?? ''),
      'the provider session is ended',
    );
  });

  it('a recheck sent after the token’s hour ends the attempt with the expired words', async () => {
    const { page, using } = await atCode();
    const recheck = using.hold((path) => path === '/api/session/business', 'request');
    await giveTheCode(page);
    await recheck.reached;
    anHourLater();
    recheck.release();
    await retiredWith(page, using, EXPIRED);
  });
});

describe.skipIf(serverUrl === undefined)('the cookie trade', () => {
  async function tradedWith(answer: () => Response): Promise<{ page: Page; using: Browser }> {
    const who = person();
    await memberIn('alpha', who.subject);
    const using = browser([who]);
    const page = await openPage(using);
    pages.push(page);
    // Stand-ins for answers the real trade gives only on a fault: each is one answer, on cue.
    using.instead(
      (path) => path === '/api/session',
      async () => await Promise.resolve(answer()),
    );
    await signInAs(page, who);
    return { page, using };
  }

  it('a refused trade ends the attempt with the one message and its session', async () => {
    const { page, using } = await tradedWith(() =>
      Response.json(
        { refused: true, code: 'AUTH_UNKNOWN_LOGIN', names: [], fixes: [] },
        { status: 401 },
      ),
    );
    await retiredWith(page, using, ONE_MESSAGE);
    await until(
      async () => await ended(using.grants[0]?.sessionId ?? ''),
      'the provider session is ended',
    );
  });

  it('a trade that names no usable cookie id ends the attempt and its session', async () => {
    const { page, using } = await tradedWith(() =>
      Response.json({ ok: true, session: 'not-an-id' }),
    );
    await retiredWith(page, using, UNAVAILABLE);
    await until(
      async () => await ended(using.grants[0]?.sessionId ?? ''),
      'the provider session is ended',
    );
    expect(using.sent.some((one) => one.path.endsWith('/session/person'))).toBe(false);
  });
});
