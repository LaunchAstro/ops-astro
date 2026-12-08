// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
//
// A sign-out still in flight as the sign-in starts schedules the new session
// to be written again once it lands (`openSession`'s rewrite, which the page's
// trade keeps). When it lands while the person read is out and that read is
// refused, the rewrite races the attempt's own cookie end and could put the
// cookie back. Kept from the retired `sign-in-typed-key-race` (its second
// case, #2719): the cookie end waits for that id's rewrite, so no cookie is
// left. A stand-in API (`sign-in-stand-in.ts`), since the order is the page's.

import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { SignIn } from '../../apps/web/src/screens/SignIn.tsx';
import { CLEANUP_TIMING } from '../../apps/web/src/session/sign-in-cleanup.ts';
import { signOut, STEP_TIMING } from '../../apps/web/src/session/sign-in.ts';
import type { Session } from '../../apps/web/src/session/token.ts';
import { mount, settle } from '../surfaces/mount.tsx';
import { json } from './mp-2-1-support.tsx';
import { held, refusal } from './sign-in-again-support.tsx';
import { sessionIdFor, signInStandIn } from './sign-in-stand-in.ts';

const OLD = sessionIdFor('old');
const HALF = sessionIdFor('half');
// The page module keeps the ids its cleanups ended, so each case names its own.
const LATE = sessionIdFor('late');
const ANSWER_WITHIN = STEP_TIMING.answerWithinMs;
const PAUSES = CLEANUP_TIMING.retryAfterMs;

// eslint-disable-next-line max-lines-per-function -- one held sign-out, sign-in and rewrite, read as one case
it('a sign-out landing during the person read cannot put the refused attempt’s cookie back', async () => {
  const oldEnd = held();
  const rewrite = held();
  const probe = held();
  const jar = new Set<string>();
  let trades = 0;
  const own: typeof fetch = async (input, init) => {
    const url = String(input);
    const named = new Headers(init?.headers).get('x-ops-astro-session');
    if (url.startsWith('http://identity.invalid/token')) return json({ access_token: 'aal1' });
    if (url === '/api/session/end' && named === OLD) return await oldEnd.wait();
    if (url === '/api/session/end' && named === HALF) {
      jar.delete(HALF);
      return json({ ok: true });
    }
    if (url === '/api/session') {
      trades += 1;
      // The trade sets the cookie as its answer arrives; the second is the
      // rewrite `openSession` sends once the earlier sign-out has landed.
      const answer = trades === 1 ? json({ ok: true, session: HALF }) : await rewrite.wait();
      jar.add(HALF);
      return answer;
    }
    if (url.endsWith('/session/person')) return await probe.wait();
    return json({ ok: true });
  };
  const { fetch: fetcher } = signInStandIn(own, { 'mia@example.test': 'alpha' });

  // The tab's last sign-out is still on its way as the page offers sign-in again.
  const leaving = signOut({ apiOrigin: '', fetch: fetcher, sessionId: OLD });
  const opened: Session[] = [];
  const view = await mount(
    <SignIn
      gotrueUrl="http://identity.invalid"
      apiOrigin=""
      fetch={fetcher}
      ended={null}
      build={null}
      signedOut
      onSignedIn={(session) => opened.push(session)}
    />,
  );
  await view.type('[id="signin-email"]', 'mia@example.test');
  await view.type('[id="signin-password"]', 'test-password');
  await view.click('[data-screen="sign-in"] button[type="submit"]');
  await vi.waitFor(() => expect(jar.has(HALF)).toBe(true));

  await act(async () => {
    oldEnd.answer(json({ ok: true }));
    await leaving;
    await settle();
  });
  expect(trades, 'The earlier sign-out landed, so the session is written again.').toBe(2);

  // The refusal comes first, and the rewrite already sent is answered after it.
  await act(async () => {
    probe.answer(refusal('AUTH_NO_MEMBERSHIP', [], 403));
    await settle();
  });
  await act(async () => {
    rewrite.answer(json({ ok: true, session: HALF }));
    await settle();
  });
  await vi.waitFor(() =>
    expect(view.find('[id="signin-password-error"]')?.textContent).toBe(
      'Invalid login credentials',
    ),
  );
  await vi.waitFor(() =>
    expect([...jar], 'A refused sign-in leaves no cookie for the API to act on.').toEqual([]),
  );
  expect(opened).toEqual([]);
  await view.unmount();
});

// eslint-disable-next-line max-lines-per-function -- one held sign-out, sign-in, rewrite and Cancel, read as one case
it('a rewrite that never answers does not keep a cancelled attempt’s cookie end from going', async () => {
  // Long enough that the first read is still out when the rewrite is sent and the person cancels.
  STEP_TIMING.answerWithinMs = 1_500;
  CLEANUP_TIMING.retryAfterMs = [20, 20, 20];
  const oldEnd = held();
  const probe = held();
  const ended: string[] = [];
  let trades = 0;
  const own: typeof fetch = async (input, init) => {
    const url = String(input);
    const named = new Headers(init?.headers).get('x-ops-astro-session');
    if (url.startsWith('http://identity.invalid/token')) return json({ access_token: 'aal1' });
    if (url === '/api/session/end' && named === OLD) return await oldEnd.wait();
    if (url === '/api/session/end') ended.push(named ?? '');
    if (url === '/api/session') {
      trades += 1;
      if (trades === 1) return json({ ok: true, session: LATE });
      // The rewrite is never answered: only its own time limit ends it.
      return await new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('timed out')));
      });
    }
    if (url.endsWith('/session/person')) return await probe.wait();
    return json({ ok: true });
  };
  const { fetch: fetcher } = signInStandIn(own, { 'mia@example.test': 'alpha' });
  const leaving = signOut({ apiOrigin: '', fetch: fetcher, sessionId: OLD });
  const view = await mount(
    <SignIn
      gotrueUrl="http://identity.invalid"
      apiOrigin=""
      fetch={fetcher}
      ended={null}
      build={null}
      signedOut
      onSignedIn={() => {}}
    />,
  );
  await view.type('[id="signin-email"]', 'mia@example.test');
  await view.type('[id="signin-password"]', 'test-password');
  await view.click('[data-screen="sign-in"] button[type="submit"]');
  await vi.waitFor(() => expect(trades).toBe(1));
  await act(async () => {
    oldEnd.answer(json({ ok: true }));
    await leaving;
    await settle();
  });
  await vi.waitFor(() => expect(trades, 'the rewrite is sent').toBe(2));
  await view.click('[data-sign-in="cancel"]');
  await vi.waitFor(() => expect(ended, 'the cookie end goes').toContain(LATE), { timeout: 4_000 });
  probe.answer(json({ ok: true }));
  STEP_TIMING.answerWithinMs = ANSWER_WITHIN;
  CLEANUP_TIMING.retryAfterMs = PAUSES;
  await view.unmount();
});
