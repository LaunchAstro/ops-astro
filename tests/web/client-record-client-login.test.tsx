// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
/* eslint-disable max-lines-per-function -- one suite on one stand-in, its cases in order */
//
// A client's login is given, resent and ended from the card of the contact it is for, from
// `client_login.get`: with none, Give login in the card of a contact with an email address, and
// a sentence in the card of one without; an invitation waiting names its contact and when the
// link lapses, with Send again and End login; a login in use names its contact, with End login.
// End login sends nothing until it is confirmed. An archived client is given no new login and no
// new link, and its login can still be ended. A reader refused the read sees no login line at
// all. A refusal shows in the server's words, and a write whose answer was lost keeps its
// operation id when it is sent again. A server stand-in answers; every name and address is made
// up.

import { describe, expect, it } from 'vitest';
import {
  CLIENT,
  DAY,
  LAPSES,
  LEE,
  RUTH,
  RUTH_EMAIL,
  applied,
  button,
  card,
  loginOf,
  loginReads,
  opened,
  press,
  refused,
  standIn,
  stateOf,
  writesOf,
} from './client-login-world.tsx';
import { json } from './mp-2-1-support.tsx';

describe("a client's login on the client record", () => {
  it('with no login, Give login in a contact’s card with an email address invites that contact', async () => {
    const stand = standIn({
      logins: [() => json(loginOf('none')), () => json(loginOf('pending'))],
    });
    const page = await opened(stand);
    expect(page.find('section[aria-label="Client login"]')).toBeNull();
    expect(stateOf(page)).toBe('none');
    expect(page.find(`[data-contact="${RUTH}"] [data-login-give]`)).not.toBeNull();
    await press(page, '[data-login-give]');
    expect(writesOf(stand)).toEqual([
      {
        act: 'client_login.invite',
        body: {
          clientId: CLIENT.clientId,
          contactRecordId: RUTH,
          operationId: expect.any(String) as string,
        },
      },
    ]);
    // Read again once applied: the card now shows the invitation waiting.
    expect(loginReads(stand)).toBe(2);
    expect(stateOf(page)).toBe('pending');
  });

  it('with no contact holding an email address, it says to add one and offers no Give login', async () => {
    const page = await opened(
      standIn({ logins: [() => json(loginOf('none'))], emails: false }),
      LEE,
    );
    expect(card(page)?.textContent).toContain('Add an email address to this contact');
    expect(button(page, '[data-login-give]')).toBeNull();
  });

  it('an invitation waiting names its contact, never the address, says when the link lapses, and Send again resends it', async () => {
    const stand = standIn({ logins: [() => json(loginOf('pending'))] });
    const page = await opened(stand);
    const text = card(page)?.textContent ?? '';
    expect(text).toContain('Ruth Park');
    expect(text).toContain(DAY.format(new Date(LAPSES)));
    expect(text).not.toContain(RUTH_EMAIL);
    expect(button(page, '[data-login-give]')).toBeNull();
    await press(page, '[data-login-resend]');
    expect(writesOf(stand)).toEqual([
      {
        act: 'client_login.resend',
        body: { clientId: CLIENT.clientId, operationId: expect.any(String) as string },
      },
    ]);
    expect(loginReads(stand)).toBe(2);
  });

  it('a login holder the contacts list leaves out gets a chip of their own, whose card holds the login', async () => {
    const stand = standIn({ logins: [() => json(loginOf('pending'))], emails: false });
    const page = await opened(stand, LEE);
    expect(card(page)).toBeNull();
    expect(page.find('[data-login-holder]')?.textContent).toBe('Ruth Park');
    await press(page, '[data-login-holder]');
    expect(stateOf(page)).toBe('pending');
    await press(page, '[data-login-resend]');
    expect(writesOf(stand).map((write) => write.act)).toEqual(['client_login.resend']);
  });

  it('a login in use names its contact and offers End login alone', async () => {
    const page = await opened(standIn({ logins: [() => json(loginOf('active'))] }));
    expect(stateOf(page)).toBe('active');
    expect(card(page)?.textContent).toContain('Ruth Park');
    expect(card(page)?.textContent).not.toContain(RUTH_EMAIL);
    expect(button(page, '[data-login-end]')).not.toBeNull();
    expect(button(page, '[data-login-resend]')).toBeNull();
    expect(button(page, '[data-login-give]')).toBeNull();
  });

  it.each(['pending', 'active'] as const)(
    'End login (%s) sends nothing until confirmed, Keep it sends nothing, and the confirmation ends it',
    async (state) => {
      const stand = standIn({ logins: [() => json(loginOf(state)), () => json(loginOf('none'))] });
      const page = await opened(stand);
      await press(page, '[data-login-end]');
      expect(writesOf(stand)).toEqual([]);
      if (state === 'active') {
        expect(card(page)?.textContent).toContain('Anyone signed in with it is signed out');
      }
      await press(page, '[data-login-keep]');
      expect(button(page, '[data-login-confirm]')).toBeNull();
      expect(writesOf(stand)).toEqual([]);
      await press(page, '[data-login-end]');
      await press(page, '[data-login-confirm]');
      expect(writesOf(stand)).toEqual([
        {
          act: 'client_login.revoke',
          body: { clientId: CLIENT.clientId, operationId: expect.any(String) as string },
        },
      ]);
      expect(stateOf(page)).toBe('none');
    },
  );

  it('an archived client is given no login and no new link, and its login can still be ended', async () => {
    const none = await opened(standIn({ logins: [() => json(loginOf('none'))], archived: true }));
    expect(card(none)).not.toBeNull();
    expect(button(none, '[data-login-give]')).toBeNull();
    expect(none.find('[data-login-give]')).toBeNull();
    const stand = standIn({ logins: [() => json(loginOf('pending'))], archived: true });
    const pending = await opened(stand);
    expect(button(pending, '[data-login-resend]')).toBeNull();
    await press(pending, '[data-login-end]');
    await press(pending, '[data-login-confirm]');
    expect(writesOf(stand).map((write) => write.act)).toEqual(['client_login.revoke']);
  });

  it.each([
    ['SCOPE_NOT_GRANTED', 403, []],
    ['NOT_FOUND', 404, ['clientId']],
  ])(
    'a reader refused the read (%s) sees no login line, while the rest of the record draws',
    async (code, status, names) => {
      const page = await opened(standIn({ logins: [() => refused(code, names, [], status)] }));
      expect(page.find('[data-client-record] h2')?.textContent).toBe(CLIENT.name);
      expect(card(page)).toBeNull();
      expect(page.text()).not.toContain('Client login');
    },
  );

  it("a refused write shows the server's words", async () => {
    const fix =
      'This address already has an Ops Astro login or invitation. Give the login to a contact with a different address.';
    const stand = standIn({
      logins: [() => json(loginOf('none'))],
      writes: [() => refused('LOGIN_HELD_ELSEWHERE', ['contactRecordId'], [fix])],
    });
    const page = await opened(stand);
    await press(page, '[data-login-give]');
    const alert = page.find('[data-client-login] [role="alert"]');
    expect(alert?.textContent).toBe(`LOGIN_HELD_ELSEWHERE (contactRecordId). ${fix}`);
  });

  it('a write whose answer was lost is sent again with the same operation id; an answered one is not', async () => {
    const stand = standIn({
      logins: [() => json(loginOf('pending'))],
      writes: ['lost', () => refused('CLIENT_ARCHIVED', ['clientId'], []), applied],
    });
    const page = await opened(stand);
    await press(page, '[data-login-resend]');
    expect(page.find('[data-client-login] [role="alert"]')).not.toBeNull();
    await press(page, '[data-login-resend]');
    await press(page, '[data-login-resend]');
    const ids = writesOf(stand).map((write) => write.body['operationId']);
    expect(ids).toHaveLength(3);
    // The lost answer's retry carries its id; after an answer, the next press is a new intent.
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
  });

  // Said before the server looks at the act, so the lost one may have sent its email (#4098).
  it.each([
    'QUOTA_EXCEEDED',
    'AUTH_UNKNOWN_LOGIN',
    'AUTH_NO_MEMBERSHIP',
    'AUTH_ACCESS_ENDED',
    'ACTOR_INACTIVE',
    'AUTH_SESSION_EXPIRED',
    'AUTH_SESSION_IDLE',
    'AUTH_SECOND_FACTOR_REQUIRED',
    'AUTH_CROSS_SITE',
    'AUTH_SESSION_MISMATCH',
    'STEP_UP_REQUIRED',
  ])(
    'Send again, lost and then %s, is the same act when pressed again, and is a new one once answered',
    async (code) => {
      const stand = standIn({
        logins: [() => json(loginOf('pending'))],
        writes: ['lost', () => refused(code, [], []), applied, applied],
      });
      const page = await opened(stand);
      await press(page, '[data-login-resend]');
      await press(page, '[data-login-resend]');
      expect(page.find('[data-client-login] [role="alert"]')?.textContent).toContain(code);
      // Read again as after any refusal.
      expect(loginReads(stand)).toBe(2);
      await press(page, '[data-login-resend]');
      await press(page, '[data-login-resend]');
      const ids = writesOf(stand).map((write) => write.body['operationId']);
      expect(ids).toHaveLength(4);
      expect(ids[1]).toBe(ids[0]);
      expect(ids[2]).toBe(ids[0]);
      expect(ids[3]).not.toBe(ids[0]);
    },
  );

  it('the hourly limit on emails is the server’s kept answer, so the next Send again is a new act', async () => {
    const stand = standIn({
      logins: [() => json(loginOf('pending'))],
      writes: [() => refused('RATE_LIMITED', ['email'], [], 429), applied],
    });
    const page = await opened(stand);
    await press(page, '[data-login-resend]');
    await press(page, '[data-login-resend]');
    const ids = writesOf(stand).map((write) => write.body['operationId']);
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
  });

  it('once any write is answered, an End login whose answer was lost earlier is sent with a new operation id', async () => {
    const stand = standIn({
      logins: [() => json(loginOf('pending'))],
      writes: ['lost', () => refused('TRANSITION_NOT_PERMITTED', ['clientId'], []), applied],
    });
    const page = await opened(stand);
    await press(page, '[data-login-end]');
    await press(page, '[data-login-confirm]');
    await press(page, '[data-login-keep]');
    await press(page, '[data-login-resend]');
    await press(page, '[data-login-end]');
    await press(page, '[data-login-confirm]');
    const sent = writesOf(stand);
    expect(sent.map((write) => write.act)).toEqual([
      'client_login.revoke',
      'client_login.resend',
      'client_login.revoke',
    ]);
    // The login may have moved since the lost one: a replay of its answer would end nothing now.
    expect(sent[2]?.body['operationId']).not.toBe(sent[0]?.body['operationId']);
  });

  it('a write whose answer was lost keeps its operation id across a failed read again of the record', async () => {
    const stand = standIn({
      logins: [() => json(loginOf('pending'))],
      writes: ['lost', applied],
      records: ['ok', 'down', 'ok'],
    });
    const page = await opened(stand);
    await press(page, '[data-login-resend]');
    // The pencil then Cancel reads the record again; that read fails and the record, card and all, goes.
    await press(page, `[aria-label="Edit ${CLIENT.name}'s facts"]`);
    await press(page, '[data-client-edit] .clcard__acts .btn--text');
    expect(card(page)).toBeNull();
    await press(page, '[data-client-record] [data-outcome="unavailable"] button');
    // The contact that was open is open again, with no press (#4197).
    expect(card(page)).not.toBeNull();
    await press(page, '[data-login-resend]');
    const ids = writesOf(stand).map((write) => write.body['operationId']);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  });

  it('asks for the opened client alone, and draws no email address anywhere in the card', async () => {
    const stand = standIn({ logins: [() => json(loginOf('none'))] });
    const page = await opened(stand);
    const asked = stand.sent.filter((each) => each.path.endsWith('/client_login/get'));
    expect(asked.map((each) => each.body)).toEqual([{ clientId: CLIENT.clientId }]);
    expect(card(page)?.textContent).not.toContain(RUTH_EMAIL);
  });
});
