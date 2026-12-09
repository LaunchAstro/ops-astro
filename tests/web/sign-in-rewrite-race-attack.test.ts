// SPDX-License-Identifier: AGPL-3.0-only
//
// Race attack on the rewrite after a slow sign-out (`rewriteOnceSignedOut`).
// Once a sign-out still in flight lands, the sign-in after it writes its
// session again, as main does. The stand-in answers as the API's `/end` route
// does: a named end deletes that session's cookie, and an end that names none
// deletes nothing. So the hazard is a rewrite landing after its own session's
// named end. Each case holds the stand-in's answers in one order and checks one
// promise: a person who signed out stays out, a cookie the cleanup ended is not
// written back, the last sign-in keeps its cookie, a sign-out waits for its own
// session's rewrite only, and nothing is written for a failed trade, after a
// newer say or after the page has let the attempt go. The page's steps are
// called as it calls them (`adoptToken`, then `cleanUp`), unmounted, against
// the stand-in in `sign-in-rewrite-stand-in.ts`.

import { afterEach, expect, it } from 'vitest';
import { cleanUp } from '../../apps/web/src/session/sign-in-cleanup.ts';
import { adoptToken, signOut, STEP_TIMING } from '../../apps/web/src/session/sign-in.ts';
import {
  departDuringWait,
  idOf,
  land,
  settle,
  signInAs,
  tokenFor,
  world,
} from './sign-in-rewrite-stand-in.ts';

const ANSWER_WITHIN = STEP_TIMING.answerWithinMs;
afterEach(() => {
  STEP_TIMING.answerWithinMs = ANSWER_WITHIN;
});

it.each(['issued', 'no-id'] as const)(
  'the last sign-in keeps its cookie after two slow sign-outs land (trade %s)',
  async (mode) => {
    const b = tokenFor('b');
    const api = world({ [b]: mode });
    const ends = [api.hold('end none'), api.hold('end none')];
    const leaving = [signOut(api.route), signOut(api.route)];
    expect((await signInAs(api, b)).ok).toBe(true);
    ends[0]?.open();
    await leaving[0];
    await settle();
    expect(api.sent(`rewrite ${b}`), 'it waits for both sign-outs').toBe(0);
    ends[1]?.open();
    await Promise.all(leaving);
    await settle();
    expect([...api.jar]).toEqual([idOf(b)]);
    expect(api.sent(`rewrite ${b}`)).toBe(1);
  },
);

it('a newer sign-in during the wait is the only one written again', async () => {
  const [a, b] = [tokenFor('a'), tokenFor('b')];
  const api = world();
  const old = api.hold('end none');
  const leaving = signOut(api.route);
  await adoptToken(api.route, a);
  await adoptToken(api.route, b);
  await land(old, leaving);
  expect(api.sent(`rewrite ${a}`)).toBe(0);
  expect(api.sent(`rewrite ${b}`)).toBe(1);
  expect(api.jar.has(idOf(b))).toBe(true);
});

it('a sign-out of the session waits for its own rewrite in flight and for no other session’s', async () => {
  const b = tokenFor('b');
  const other = idOf(tokenFor('other'));
  const api = world();
  const old = api.hold('end none');
  const rewrite = api.hold(`rewrite ${b}`);
  const leaving = signOut(api.route);
  await adoptToken(api.route, b);
  await land(old, leaving);
  expect(api.sent(`rewrite ${b}`)).toBe(1);
  await signOut({ ...api.route, sessionId: other });
  expect(api.sent(`end ${other}`), 'another session’s end goes at once').toBe(1);
  const out = signOut({ ...api.route, sessionId: idOf(b) });
  await settle();
  expect(api.sent(`end ${idOf(b)}`), 'its own end waits for the rewrite').toBe(0);
  rewrite.open();
  await out;
  expect(api.jar.has(idOf(b)), 'the person who signed out stays out').toBe(false);
});

it('a rewrite that never answers holds its own sign-out only until its time limit', async () => {
  STEP_TIMING.answerWithinMs = 200;
  const b = tokenFor('b');
  const api = world();
  const old = api.hold('end none');
  api.hold(`rewrite ${b}`);
  const leaving = signOut(api.route);
  await adoptToken(api.route, b);
  await land(old, leaving);
  expect(api.sent(`rewrite ${b}`)).toBe(1);
  const started = Date.now();
  await signOut({ ...api.route, sessionId: idOf(b) });
  expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  expect(api.log.at(-1)).toBe(`end ${idOf(b)}`);
  expect(api.jar.has(idOf(b))).toBe(false);
});

it('a trade whose id arrives after Cancel is ended, and no rewrite sets it again', async () => {
  const b = tokenFor('b');
  const api = world();
  const old = api.hold('end none');
  const trade = api.hold(`trade ${b}`);
  const attempt = {};
  const leaving = signOut(api.route);
  const adopting = adoptToken(api.route, b);
  await settle();
  cleanUp(api.route, attempt, { token: b, key: 'alpha' }, 'cancels');
  trade.open();
  const traded = await adopting;
  expect(traded).toEqual({ answer: 'issued', sessionId: idOf(b) });
  cleanUp(api.route, attempt, { sessionId: idOf(b) }, 'stays');
  await settle();
  await land(old, leaving);
  expect(api.sent(`rewrite ${b}`)).toBe(0);
  expect(api.jar.has(idOf(b))).toBe(false);
});

it.each([
  { mode: 'fails', how: 'fails' },
  { mode: 'no-id', how: 'names no id' },
] as const)(
  'a trade that $how is not written again once the attempt is retired and the slow sign-out lands',
  async ({ mode }) => {
    const b = tokenFor('b');
    const api = world({ [b]: mode });
    const old = api.hold('end none');
    const leaving = signOut(api.route);
    expect((await adoptToken(api.route, b)).answer).toBe('unavailable');
    // The page retires the attempt with its token: the cleanup abandons it.
    cleanUp(api.route, {}, { token: b, key: 'alpha' }, 'stays');
    await settle();
    expect(api.sent(`abandon ${b}`)).toBe(1);
    await land(old, leaving);
    expect(api.sent(`rewrite ${b}`), 'nothing written for an attempt let go').toBe(0);
    // A failed trade set no cookie; one that named no id set the cookie the API named for it.
    expect([...api.jar]).toEqual(mode === 'fails' ? [] : [idOf(b)]);
  },
);

it.each(['cancels', 'leaves'] as const)(
  'the attempt’s cookie is ended when the person %s during the wait',
  async (how) => {
    const { api, b } = await departDuringWait(how);
    expect(api.jar.has(idOf(b))).toBe(false);
    expect(api.log.lastIndexOf(`end ${idOf(b)}`)).toBeGreaterThan(
      api.log.lastIndexOf(`rewrite ${b}`),
    );
  },
);

it('a page that goes away during the wait sends no rewrite', async () => {
  const { api, b } = await departDuringWait('leaves');
  expect(api.sent(`rewrite ${b}`)).toBe(0);
});

it('a Cancel during the wait sends no rewrite', async () => {
  const { api, b } = await departDuringWait('cancels');
  expect(api.sent(`rewrite ${b}`)).toBe(0);
});
