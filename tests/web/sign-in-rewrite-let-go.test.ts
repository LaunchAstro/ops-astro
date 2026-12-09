// SPDX-License-Identifier: AGPL-3.0-only
//
// An attempt the page lets go while a sign-out is still in flight (Cancel, a
// refusal) sends no rewrite once that sign-out lands, in every order: before
// its trade answers, while its cookie end waits for its account end, and after
// the rewrite was sent (the cookie end then waits for it). A sign-in after the
// Cancel is still written again, and a sign-out racing the Cancel leaves no
// cookie. Against the stand-in in `sign-in-rewrite-stand-in.ts`.

import { expect, it } from 'vitest';
import { cleanUp } from '../../apps/web/src/session/sign-in-cleanup.ts';
import { adoptToken, signOut } from '../../apps/web/src/session/sign-in.ts';
import {
  departDuringWait,
  idOf,
  land,
  settle,
  tokenFor,
  world,
} from './sign-in-rewrite-stand-in.ts';

it('a refusal during the wait sends no rewrite, and the cookie is ended', async () => {
  const { api, b } = await departDuringWait('stays');
  expect(api.sent(`rewrite ${b}`)).toBe(0);
  expect(api.jar.has(idOf(b))).toBe(false);
});

it('a Cancel after the rewrite was sent ends the cookie only once that rewrite answers', async () => {
  const b = tokenFor('b');
  const api = world();
  const old = api.hold('end none');
  const rewrite = api.hold(`rewrite ${b}`);
  const leaving = signOut(api.route);
  await adoptToken(api.route, b);
  await land(old, leaving);
  expect(api.sent(`rewrite ${b}`)).toBe(1);
  cleanUp(api.route, {}, { token: b, key: 'alpha', sessionId: idOf(b) }, 'cancels');
  await settle();
  expect(api.sent(`end ${idOf(b)}`), 'the cookie end waits for the rewrite in flight').toBe(0);
  rewrite.open();
  await settle();
  expect(api.sent(`rewrite ${b}`)).toBe(1);
  expect(api.log.lastIndexOf(`end ${idOf(b)}`)).toBeGreaterThan(
    api.log.lastIndexOf(`rewrite ${b}`),
  );
  expect(api.jar.has(idOf(b))).toBe(false);
});

it('a sign-in after a Cancel during the wait is written again, and the cancelled one is not', async () => {
  const [b, c] = [tokenFor('b'), tokenFor('c')];
  const api = world();
  const old = api.hold('end none');
  const account = api.hold(`account ${idOf(b)}`);
  const leaving = signOut(api.route);
  await adoptToken(api.route, b);
  cleanUp(api.route, {}, { token: b, key: 'alpha', sessionId: idOf(b) }, 'cancels');
  await settle();
  expect((await adoptToken(api.route, c)).answer).toBe('issued');
  await land(old, leaving);
  account.open();
  await settle();
  expect(api.sent(`rewrite ${b}`)).toBe(0);
  expect(api.sent(`rewrite ${c}`)).toBe(1);
  expect([...api.jar]).toEqual([idOf(c)]);
});

it('a sign-out of the session racing a Cancel during the wait leaves no cookie and sends no rewrite', async () => {
  const b = tokenFor('b');
  const api = world();
  const old = api.hold('end none');
  const account = api.hold(`account ${idOf(b)}`);
  const leaving = signOut(api.route);
  await adoptToken(api.route, b);
  cleanUp(api.route, {}, { token: b, key: 'alpha', sessionId: idOf(b) }, 'cancels');
  const out = signOut({ ...api.route, sessionId: idOf(b) });
  await land(old, leaving);
  await out;
  account.open();
  await settle();
  expect(api.sent(`rewrite ${b}`)).toBe(0);
  expect(api.jar.has(idOf(b))).toBe(false);
});

it('an attempt cancelled before its trade answers sends no rewrite when the sign-out lands first', async () => {
  const b = tokenFor('b');
  const api = world();
  const old = api.hold('end none');
  const trade = api.hold(`trade ${b}`);
  const attempt = {};
  const leaving = signOut(api.route);
  const adopting = adoptToken(api.route, b);
  await settle();
  cleanUp(api.route, attempt, { token: b, key: 'alpha' }, 'cancels');
  await land(old, leaving);
  trade.open();
  expect(await adopting).toEqual({ answer: 'issued', sessionId: idOf(b) });
  // As the page does once the late answer finds its attempt let go (`still`).
  cleanUp(api.route, attempt, { token: b, key: 'alpha', sessionId: idOf(b) }, 'stays');
  await settle();
  expect(api.sent(`rewrite ${b}`)).toBe(0);
  expect(api.jar.has(idOf(b))).toBe(false);
});
