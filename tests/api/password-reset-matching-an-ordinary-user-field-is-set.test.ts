// SPDX-License-Identifier: AGPL-3.0-only
// @database-suite conformance: Reset answers (#1037): a password that spells an honest user object's ordinary field (its role, its address) is set; the same words anywhere else in the provider's answer are still a fault that audits nothing.
//
// A reset's password and the login provider's answer (#1037). An honest user
// object carries ordinary values: `aud` and `role` are `authenticated`, and the
// address is the person's own. A password may spell one of them, or a part of
// one, and that reset is set. The same words anywhere else in the answer are
// still a fault (and see `c40-password-set-answer.test.ts`).

import { expect, it } from 'vitest';
import { serverUrl } from '../acceptance/world.ts';
import { json } from './c58-sessions-world.ts';
import {
  answerWith,
  auditOf,
  freshMember,
  mintToken,
  setPassword,
  usePasswordWorld,
  world,
} from './c40-password-set-world.ts';

usePasswordWorld();
const EMAIL = 'reset-person@example.test';

/** The provider's honest user object for `id`. */
const userObject = (id: string): Record<string, unknown> => ({
  id,
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  app_metadata: { provider: 'email', providers: ['email'] },
  identities: [{ provider: 'email', identity_data: { email: EMAIL, sub: id } }],
});

/** A fresh member's reset to `password`, answered with their user object and `extra`. */
async function resetTo(password: string, extra: Readonly<Record<string, unknown>> = {}) {
  const member = await freshMember('ordinary-value');
  const id = member.presented.subject;
  answerWith(json(200, { ...userObject(id), ...extra }));
  const set = await setPassword(await mintToken(id), password);
  const audits = (await auditOf(world.alpha, 'account.password_changed')).filter(
    (row) => row.actor_id === member.actorId,
  );
  return { status: set.status, body: set.body, audits: audits.length };
}

it.skipIf(serverUrl === undefined).each([
  { how: 'is the user object’s role', password: 'authenticated' },
  { how: 'is part of its role', password: 'uthenticated' },
  { how: 'is the person’s own address', password: EMAIL },
])('a reset to a password that $how is set', async ({ password }) => {
  expect(Buffer.byteLength(password)).toBeGreaterThanOrEqual(12);
  expect(await resetTo(password)).toEqual({ status: 200, body: { passwordSet: true }, audits: 1 });
});

it.skipIf(serverUrl === undefined).each([
  { where: 'under another name', extra: { note: 'authenticated' } },
  { where: 'as a name', extra: { authenticated: true } },
  { where: 'as a list under an ordinary name', extra: { aud: ['authenticated'] } },
  { where: 'nested under an ordinary name', extra: { user_metadata: { email: 'authenticated' } } },
  { where: 'in a name that ends as an ordinary one does', extra: { 'x"role': 'authenticated' } },
])('the same words $where are still a fault', async ({ extra }) => {
  expect(await resetTo('authenticated', extra)).toEqual({
    status: 503,
    body: { code: 'RESET_UNAVAILABLE' },
    audits: 0,
  });
});
