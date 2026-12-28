// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// @database-suite conformance isolation: race attack on the sign-in page: a second submit by every route a person has, while the first is out at each step, starts nothing and lands once (#2719, #1999 D4)
//
// Race attack 1 on the sign-in page (#2719, #1999 D4), over the real API
// (`sign-in-page-world.tsx`): a second submit while the first is out, by every
// route a person has. The button, Enter (the form's own `requestSubmit`, what
// pressing Enter in a field does), a bare submit event, and new credentials
// typed into the fields before submitting, each while the first attempt is held
// at its grant, its business step, its cookie trade or its first read; and all
// of them in one tick, before the page has drawn its busy step. Expected each
// time: one grant, one of every step, no cleanup, one landing, as the first
// email.

import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { ended, memberIn, useSignInWorld } from '../api/sign-in-world.ts';
import { settle } from '../surfaces/mount.tsx';
import {
  browser,
  byId,
  openPage,
  person,
  signInAs,
  stepShown,
  until,
  type Browser,
  type Page,
} from './sign-in-page-world.tsx';

useSignInWorld('signinattacksubmits');

const pages: Page[] = [];
afterEach(async () => {
  // eslint-disable-next-line no-await-in-loop -- one at a time: React's act() calls must not overlap
  for (const page of pages.splice(0)) await page.view.unmount();
});

const SUBMIT = 'form.signin__form button[type="submit"]';
const count = (using: Browser, path: string): number =>
  using.sent.filter((one) => one.path === path).length;

type Route = 'button' | 'Enter' | 'submit event' | 'new credentials, then Enter';
const ROUTES: readonly Route[] = ['button', 'Enter', 'submit event', 'new credentials, then Enter'];

type Point = 'grant' | 'business step' | 'cookie trade' | 'first read';
const HELD: Readonly<Record<Point, readonly [(path: string) => boolean, 'request' | 'answer']>> = {
  grant: [(path) => path.startsWith('/token'), 'answer'],
  'business step': [(path) => path === '/api/session/business', 'answer'],
  'cookie trade': [(path) => path === '/api/session', 'answer'],
  'first read': [(path) => path.endsWith('/session/person'), 'request'],
};

const form = (page: Page): HTMLFormElement | null =>
  page.view.find('form.signin__form') as HTMLFormElement | null;

/** A second submit by `route`, as a person makes it. */
async function again(page: Page, route: Route, other: { email: string; password: string }) {
  if (route === 'button') {
    await page.view.click(SUBMIT);
  } else if (route === 'submit event') {
    await act(async () => {
      form(page)?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
  } else {
    if (route === 'new credentials, then Enter') {
      await page.view.type(byId('signin-email'), other.email);
      await page.view.type(byId('signin-password'), other.password);
    }
    await act(async () => {
      form(page)?.requestSubmit();
      await Promise.resolve();
    });
  }
  await settle();
}

const CASES = Object.keys(HELD).flatMap((point) =>
  ROUTES.map((route) => [route, point as Point] as const),
);

// eslint-disable-next-line max-lines-per-function -- the cases share this file's world and helpers
describe.skipIf(serverUrl === undefined)('attack 1: a second submit while one is out', () => {
  it.each(CASES)(
    'a second submit by %s while the %s is out sends nothing more and lands once, as the first email',
    async (route, point) => {
      const ann = person();
      await memberIn('alpha', ann.subject);
      const bob = person();
      await memberIn('bravo', bob.subject);
      const using = browser([ann, bob]);
      const page = await openPage(using);
      pages.push(page);
      const [matches, at] = HELD[point];
      const hold = using.hold(matches, at);
      await signInAs(page, ann);
      await hold.reached;
      await settle();
      expect(stepShown(page)).toBe('busy');
      await again(page, route, bob);
      hold.release();
      await until(() => page.landed.length === 1, 'the first attempt lands');
      await settle();
      expect(page.landed).toHaveLength(1);
      expect(page.landed[0]).toMatchObject({ businessKey: 'alpha', email: ann.email });
      expect(using.grants.map((one) => one.email)).toEqual([ann.email]);
      expect(count(using, '/token?grant_type=password')).toBe(1);
      expect(count(using, '/api/session/business')).toBe(1);
      expect(count(using, '/api/session')).toBe(1);
      expect(count(using, '/api/session/abandon')).toBe(0);
      expect(await ended(using.grants[0]?.sessionId ?? '')).toBe(false);
    },
  );

  it.each(['Enter', 'submit event'] as const)(
    'control: %s alone at the credentials step does start a sign-in, so the routes above are live',
    async (route) => {
      const dee = person();
      await memberIn('alpha', dee.subject);
      const using = browser([dee]);
      const page = await openPage(using);
      pages.push(page);
      await page.view.type(byId('signin-email'), dee.email);
      await page.view.type(byId('signin-password'), dee.password);
      await again(page, route, dee);
      await until(() => page.landed.length === 1, 'the person lands');
      expect(count(using, '/token?grant_type=password')).toBe(1);
    },
  );

  it('the button pressed twice, Enter and a submit event in one tick, before the busy step is drawn, start one attempt', async () => {
    const cy = person();
    await memberIn('alpha', cy.subject);
    const using = browser([cy]);
    const page = await openPage(using);
    pages.push(page);
    await page.view.type(byId('signin-email'), cy.email);
    await page.view.type(byId('signin-password'), cy.password);
    const button = page.view.find(SUBMIT) as HTMLButtonElement;
    await act(async () => {
      button.click();
      button.click();
      form(page)?.requestSubmit();
      form(page)?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await until(() => page.landed.length === 1, 'the person lands');
    await settle();
    expect(page.landed).toHaveLength(1);
    expect(count(using, '/token?grant_type=password')).toBe(1);
    expect(count(using, '/api/session/business')).toBe(1);
    expect(count(using, '/api/session')).toBe(1);
    expect(count(using, '/api/session/abandon')).toBe(0);
  });
});
