// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// A contact's card says in one sentence that their earlier login is still being ended, from
// `client_login.get`, so it is there after a reload, and says nothing of it once that is done. While
// the card still has that login's address, Give login gives way to a sentence that says to wait. A
// server stand-in answers; every name and address is made up.

import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { settle, type Mounted } from '../surfaces/mount.tsx';
import {
  LEE,
  RUTH,
  button,
  card,
  loginOf,
  loginReads,
  opened,
  press,
  refused,
  standIn,
  writesOf,
} from './client-login-world.tsx';
import { json } from './mp-2-1-support.tsx';

const SENTENCE = 'This contact’s earlier login is still being ended.';
const WAIT = 'A new login at this address has to wait until that is done.';

/** The read's answer while Ruth's earlier login is still being ended. */
const endingOf = (state: 'none' | 'pending' | 'active', sameAddress: boolean) => {
  const answer = loginOf(state);
  return { ...answer, login: { ...answer.login, ending: [{ personId: RUTH, sameAddress }] } };
};
const said = (page: Mounted): string | undefined =>
  page.find('[data-login-ending]')?.textContent ?? undefined;

describe('a login still being ended, on its contact’s card', () => {
  it('End login leaves the sentence on the card, and a reload shows it again', async () => {
    const stand = standIn({
      logins: [() => json(loginOf('active')), () => json(endingOf('none', true))],
    });
    const page = await opened(stand);
    expect(said(page)).toBeUndefined();
    await press(page, '[data-login-end]');
    await press(page, '[data-login-confirm]');
    expect(said(page)).toBe(`${SENTENCE} ${WAIT}`);
    // The page opened anew has nothing but the read to go by.
    const again = await opened(standIn({ logins: [() => json(endingOf('none', true))] }));
    expect(said(again)).toBe(`${SENTENCE} ${WAIT}`);
  });

  it('once it is done the next read takes the sentence away', async () => {
    const stand = standIn({
      logins: [() => json(endingOf('pending', false)), () => json(loginOf('pending'))],
    });
    const page = await opened(stand);
    expect(said(page)).toBe(SENTENCE);
    expect(card(page)?.textContent).toContain('Ruth Park has been invited.');
    await press(page, '[data-login-resend]');
    expect(said(page)).toBeUndefined();
    expect(card(page)?.textContent).toContain('Ruth Park has been invited.');
  });

  it('at the same address Give login is not offered and the card says to wait; at another it is', async () => {
    const same = await opened(standIn({ logins: [() => json(endingOf('none', true))] }));
    expect(said(same)).toBe(`${SENTENCE} ${WAIT}`);
    expect(button(same, '[data-login-give]')).toBeNull();

    const stand = standIn({ logins: [() => json(endingOf('none', false))] });
    const moved = await opened(stand);
    expect(said(moved)).toBe(SENTENCE);
    await press(moved, '[data-login-give]');
    expect(writesOf(stand).map((write) => write.act)).toEqual(['client_login.invite']);
  });

  it('a Give login refused meanwhile leaves the wait on the card, not advice to change the address', async () => {
    const advice = 'Put another address on this contact’s card.';
    const stand = standIn({
      logins: [() => json(loginOf('none')), () => json(endingOf('none', true))],
      writes: [() => refused('LOGIN_HELD_ELSEWHERE', ['contactRecordId'], [advice])],
    });
    const page = await opened(stand);
    await press(page, '[data-login-give]');
    expect(said(page)).toBe(`${SENTENCE} ${WAIT}`);
    expect(card(page)?.textContent).not.toContain(advice);
  });

  it('the refused Give login’s advice does not come back once the wait is over', async () => {
    const advice = 'Put another address on this contact’s card.';
    const stand = standIn({
      logins: [
        () => json(loginOf('none')),
        () => json(endingOf('none', true)),
        () => json(loginOf('none')),
      ],
      writes: [() => refused('LOGIN_HELD_ELSEWHERE', ['contactRecordId'], [advice])],
    });
    const page = await opened(stand);
    await press(page, '[data-login-give]');
    expect(said(page)).toBe(`${SENTENCE} ${WAIT}`);
    // The page reads again by itself: every 30 seconds, and at once when back online.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    await settle();
    expect(loginReads(stand)).toBeGreaterThan(2);
    expect(said(page)).toBeUndefined();
    expect(button(page, '[data-login-give]')).not.toBeNull();
    expect(card(page)?.textContent).not.toContain(advice);
  });

  it('another contact’s card says nothing of it', async () => {
    const page = await opened(standIn({ logins: [() => json(endingOf('none', true))] }), LEE);
    expect(card(page)).not.toBeNull();
    expect(said(page)).toBeUndefined();
  });
});
