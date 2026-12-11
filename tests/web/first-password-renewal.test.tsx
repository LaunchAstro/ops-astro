// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { button, loginOf, opened, press, standIn, writesOf } from './client-login-world.tsx';
import { json } from './mp-2-1-support.tsx';

it('offers a fresh password link on an eligible accepted login and removes it after the request', async () => {
  const active = loginOf('active');
  const stand = standIn({
    logins: [
      () => json({ ...active, login: { ...active.login, canRenewPassword: true } }),
      () => json(active),
    ],
  });
  const page = await opened(stand);
  expect(button(page, '[data-login-resend]')?.textContent).toBe('Send password link');
  await press(page, '[data-login-resend]');
  expect(writesOf(stand).map((write) => write.act)).toEqual(['client_login.resend']);
  expect(button(page, '[data-login-resend]')).toBeNull();
});
